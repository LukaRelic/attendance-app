import assert from 'node:assert/strict';
import test from 'node:test';
import { hashSessionToken } from '../../src/auth/sessions.ts';
import {
  buildTestApp,
  createUser,
  get,
  login,
  postForm,
  postLogin,
  responseCookies,
  startLogin
} from '../helpers/app.ts';
import type { TestApp } from '../helpers/app.ts';

const GENERIC_FAILURE = 'Anmeldung fehlgeschlagen. Bitte prüfen Sie Benutzername und Passwort. '
  + 'Ein temporäres Passwort gilt nur einmal und nur 24 Stunden.';

async function attempt(testApp: TestApp, username: string, password: string) {
  const start = await startLogin(testApp.app);
  const response = await postLogin(testApp.app, start.cookies, {
    username,
    password,
    _csrf: start.csrfToken
  });
  return { start, response };
}

interface AuditRow {
  action: string;
  actor_user_id: string | null;
  target_user_id: string | null;
  details: Record<string, unknown>;
}

async function audit(testApp: TestApp): Promise<AuditRow[]> {
  const result = await testApp.pool.query<AuditRow>(
    'SELECT action, actor_user_id, target_user_id, details FROM audit_log ORDER BY id'
  );
  return result.rows;
}

void test('login, logout and session lifetime', async (t) => {
  const testApp = await buildTestApp();
  t.after(() => testApp.close());
  const { app, pool } = testApp;
  const resident = await createUser(pool, { username: 'jonas.probe', role: 'resident' });

  await t.test('GET /login shows the form and sets the pre-login CSRF cookie', async () => {
    const page = await get(app, '/login');
    assert.equal(page.statusCode, 200);
    assert.match(page.body, /<form method="post" action="\/login">/);
    assert.match(page.headers['content-security-policy'] ?? '', /form-action 'self'/);
    const cookie = page.cookies.find((entry) => entry.name === 'csrf');
    assert.ok(cookie);
    assert.equal(cookie.httpOnly, true);
    assert.equal(cookie.sameSite, 'Strict');
    assert.equal(cookie.path, '/');
    assert.equal(cookie.maxAge, undefined);
    assert.equal(cookie.expires, undefined);
  });

  await t.test('a correct login starts a session and redirects to the start page', async () => {
    const { response } = await attempt(testApp, 'Jonas.Probe', resident.password);
    assert.equal(response.statusCode, 303);
    assert.equal(response.headers.location, '/');

    const cookie = response.cookies.find((entry) => entry.name === 'session');
    assert.ok(cookie);
    assert.match(cookie.value, /^[A-Za-z0-9_-]{43}$/);
    assert.equal(cookie.httpOnly, true);
    assert.equal(cookie.sameSite, 'Strict');
    assert.equal(cookie.path, '/');
    assert.equal(cookie.secure, undefined, 'not Secure in tests');
    assert.equal(cookie.maxAge, undefined);
    assert.equal(cookie.expires, undefined);

    // Only the hash is stored.
    const stored = await pool.query<{ id_hash: Buffer; lifetime: number }>(
      `SELECT id_hash, extract(epoch FROM expires_at - created_at)::int AS lifetime
       FROM sessions WHERE user_id = $1`,
      [resident.id]
    );
    const row = stored.rows.find((entry) => entry.id_hash.equals(hashSessionToken(cookie.value)));
    assert.ok(row);
    assert.equal(row.lifetime, 12 * 60 * 60);

    const entries = await audit(testApp);
    const last = entries.at(-1);
    assert.equal(last?.action, 'login.succeeded');
    assert.equal(last?.actor_user_id, resident.id);
    assert.deepEqual(last?.details, { temporary: false });
  });

  await t.test('a logged-in user who opens /login is sent to /', async () => {
    const session = await login(app, resident.username, resident.password);
    const page = await get(app, '/login', session.cookies);
    assert.equal(page.statusCode, 303);
    assert.equal(page.headers.location, '/');
  });

  await t.test('unknown username and wrong password get the identical response', async () => {
    const unknown = await attempt(testApp, 'niemand.hier', 'irgendein-Passwort');
    const wrong = await postLogin(app, unknown.start.cookies, {
      username: resident.username,
      password: 'falsches-Passwort',
      _csrf: unknown.start.csrfToken
    });
    assert.equal(unknown.response.statusCode, 401);
    assert.equal(wrong.statusCode, 401);
    assert.equal(unknown.response.body, wrong.body);
    assert.ok(unknown.response.body.includes(GENERIC_FAILURE));
    assert.equal(unknown.response.cookies.find((entry) => entry.name === 'session'), undefined);
    assert.equal(wrong.cookies.find((entry) => entry.name === 'session'), undefined);
  });

  await t.test('a failed login with an unknown username is audited without the username', async () => {
    await attempt(testApp, 'unbekannt.person', 'irgendein-Passwort');
    const entries = await audit(testApp);
    const last = entries.at(-1);
    assert.equal(last?.action, 'login.failed');
    assert.equal(last?.actor_user_id, null);
    assert.equal(last?.target_user_id, null);
    assert.deepEqual(last?.details, { reason: 'credentials' });
    const raw = await pool.query<{ row: string }>('SELECT row_to_json(a)::text AS row FROM audit_log a');
    for (const { row } of raw.rows) {
      assert.doesNotMatch(row, /unbekannt|niemand|irgendein|falsches/);
    }

    await attempt(testApp, resident.username, 'falsches-Passwort');
    const known = (await audit(testApp)).at(-1);
    assert.equal(known?.target_user_id, resident.id);
    assert.deepEqual(known?.details, { reason: 'credentials' });
    await pool.query('DELETE FROM login_failures');
  });

  await t.test('oversized or missing input gets 400 before any password check', async () => {
    const auditBefore = (await audit(testApp)).length;
    const start = await startLogin(app);
    const cases: Record<string, string>[] = [
      { username: 'a'.repeat(65), password: resident.password },
      { username: resident.username, password: 'p'.repeat(129) },
      { username: '', password: resident.password },
      { username: resident.username }
    ];
    for (const fields of cases) {
      const response = await postLogin(app, start.cookies, { ...fields, _csrf: start.csrfToken });
      assert.equal(response.statusCode, 400);
      assert.match(response.body, /<html lang="de">/);
      assert.match(response.body, /fehlt oder ist zu lang/);
    }
    assert.equal((await audit(testApp)).length, auditBefore);
    const failures = await pool.query<{ count: number }>('SELECT count(*)::int AS count FROM login_failures');
    assert.equal(failures.rows[0]?.count, 0);
  });

  await t.test('session fixation: a planted cookie is unusable after login', async () => {
    // A cookie the attacker invented.
    const invented = 'P'.repeat(43);
    const start = await startLogin(app, { session: invented });
    const first = await postLogin(app, start.cookies, {
      username: resident.username,
      password: resident.password,
      _csrf: start.csrfToken
    });
    assert.equal(first.statusCode, 303);
    const firstToken = responseCookies(first).session;
    assert.ok(firstToken);
    assert.notEqual(firstToken, invented);

    // A real session identifier planted in the browser (for example the attacker's own).
    const planted = await login(app, resident.username, resident.password);
    const secondStart = await startLogin(app);
    const second = await postLogin(
      app,
      { ...secondStart.cookies, session: planted.sessionToken },
      { username: resident.username, password: resident.password, _csrf: secondStart.csrfToken }
    );
    assert.equal(second.statusCode, 303);
    const newToken = responseCookies(second).session;
    assert.ok(newToken);
    assert.notEqual(newToken, planted.sessionToken);

    const old = await get(app, '/password', { session: planted.sessionToken });
    assert.equal(old.statusCode, 303);
    assert.equal(old.headers.location, '/login');
    assert.equal((await get(app, '/password', { session: newToken })).statusCode, 200);
  });

  await t.test('a session ends after 30 idle minutes', async () => {
    const session = await login(app, resident.username, resident.password);
    const idHash = hashSessionToken(session.sessionToken);
    await pool.query(
      `UPDATE sessions SET last_seen_at = now() - interval '29 minutes' WHERE id_hash = $1`,
      [idHash]
    );
    assert.equal((await get(app, '/password', session.cookies)).statusCode, 200);

    await pool.query(
      `UPDATE sessions SET last_seen_at = now() - interval '31 minutes' WHERE id_hash = $1`,
      [idHash]
    );
    const expired = await get(app, '/password', session.cookies);
    assert.equal(expired.statusCode, 303);
    assert.equal(expired.headers.location, '/login');
  });

  await t.test('a session ends 12 hours after login even with regular requests', async () => {
    const session = await login(app, resident.username, resident.password);
    const idHash = hashSessionToken(session.sessionToken);
    await pool.query(
      `UPDATE sessions SET created_at = created_at - interval '11 hours 59 minutes',
         expires_at = expires_at - interval '11 hours 59 minutes' WHERE id_hash = $1`,
      [idHash]
    );
    assert.equal((await get(app, '/password', session.cookies)).statusCode, 200);

    await pool.query(
      `UPDATE sessions SET created_at = created_at - interval '2 minutes',
         expires_at = expires_at - interval '2 minutes' WHERE id_hash = $1`,
      [idHash]
    );
    const expired = await get(app, '/password', session.cookies);
    assert.equal(expired.statusCode, 303);
    assert.equal(expired.headers.location, '/login');
  });

  await t.test('logout ends the session, clears the cookie and is audited', async () => {
    const session = await login(app, resident.username, resident.password);
    const response = await postForm(app, '/logout', session.cookies, { _csrf: session.csrfToken });
    assert.equal(response.statusCode, 303);
    assert.equal(response.headers.location, '/login');
    const cleared = response.cookies.find((entry) => entry.name === 'session');
    assert.ok(cleared);
    assert.equal(cleared.value, '');

    const again = await get(app, '/password', session.cookies);
    assert.equal(again.statusCode, 303);
    assert.equal(again.headers.location, '/login');

    const last = (await audit(testApp)).at(-1);
    assert.equal(last?.action, 'logout');
    assert.equal(last?.actor_user_id, resident.id);
  });

  await t.test('secure cookies use the __Host- prefix and the Secure attribute', async (sub) => {
    const secureApp = await buildTestApp({ env: { COOKIE_SECURE: 'true' } });
    sub.after(() => secureApp.close());
    const user = await createUser(secureApp.pool, { username: 'mara.sicher', role: 'educator' });

    const page = await get(secureApp.app, '/login');
    const csrfCookie = page.cookies.find((entry) => entry.name === '__Host-csrf');
    assert.ok(csrfCookie);
    assert.equal(csrfCookie.secure, true);

    const csrfToken = /name="_csrf" value="([^"]*)"/.exec(page.body)?.[1] ?? '';
    const response = await postLogin(secureApp.app, { '__Host-csrf': csrfCookie.value }, {
      username: user.username,
      password: user.password,
      _csrf: csrfToken
    });
    assert.equal(response.statusCode, 303);
    const cookie = response.cookies.find((entry) => entry.name === '__Host-session');
    assert.ok(cookie);
    assert.equal(cookie.secure, true);
    assert.equal(cookie.httpOnly, true);
    assert.equal(cookie.sameSite, 'Strict');
    assert.equal(cookie.path, '/');
    assert.equal(cookie.domain, undefined);
  });

  await t.test('the login helper works with secure cookies', async (sub) => {
    const secureApp = await buildTestApp({ env: { COOKIE_SECURE: 'true' } });
    sub.after(() => secureApp.close());
    const user = await createUser(secureApp.pool, { username: 'jona.sicher', role: 'resident' });

    const session = await login(secureApp.app, user.username, user.password);
    assert.equal(session.location, '/');
    assert.equal(session.cookies['__Host-session'], session.sessionToken);
    assert.equal(session.cookies.session, undefined);
    assert.ok(session.csrfToken);
  });
});

void test('rate limits on failed logins', async (t) => {
  const testApp = await buildTestApp();
  t.after(() => testApp.close());
  const { pool } = testApp;
  const educator = await createUser(pool, { username: 'paula.grenze', role: 'educator' });

  await t.test('the 11th attempt gets 429 even with the right password', async () => {
    for (let index = 0; index < 10; index += 1) {
      const { response } = await attempt(testApp, educator.username, `falsch-${index}`);
      assert.equal(response.statusCode, 401);
    }
    const { response } = await attempt(testApp, educator.username, educator.password);
    assert.equal(response.statusCode, 429);
    assert.match(response.body, /Zu viele fehlgeschlagene Anmeldeversuche/);
    assert.equal(response.cookies.find((entry) => entry.name === 'session'), undefined);

    const last = (await audit(testApp)).at(-1);
    assert.equal(last?.action, 'login.rate_limited');
    assert.equal(last?.target_user_id, educator.id);
    assert.deepEqual(last?.details, { scope: 'username' });

    const sessions = await pool.query('SELECT 1 FROM sessions WHERE user_id = $1', [educator.id]);
    assert.equal(sessions.rowCount, 0);
  });

  await t.test('the limit stops 15 minutes after the failures', async () => {
    await pool.query(`UPDATE login_failures SET failed_at = now() - interval '16 minutes'`);
    const { response } = await attempt(testApp, educator.username, educator.password);
    assert.equal(response.statusCode, 303);
    // Old rows are removed at the next login attempt.
    const remaining = await pool.query<{ count: number }>('SELECT count(*)::int AS count FROM login_failures');
    assert.equal(remaining.rows[0]?.count, 0);
  });

  await t.test('100 failures from one address block every username from it', async () => {
    await pool.query(
      `INSERT INTO login_failures (key_hash)
       SELECT sha256(convert_to('ip:127.0.0.1', 'UTF8')) FROM generate_series(1, 100)`
    );
    const { response } = await attempt(testApp, educator.username, educator.password);
    assert.equal(response.statusCode, 429);
    const last = (await audit(testApp)).at(-1);
    assert.deepEqual(last?.details, { scope: 'ip' });
    await pool.query('DELETE FROM login_failures');
  });

  await t.test('failure counters store hashes, never the username or address', async () => {
    await attempt(testApp, educator.username, 'falsch');
    const rows = await pool.query<{ key: string }>(
      `SELECT encode(key_hash, 'escape') AS key FROM login_failures`
    );
    assert.equal(rows.rowCount, 2);
    for (const { key } of rows.rows) {
      assert.doesNotMatch(key, /paula|127\.0\.0\.1/);
    }
  });
});
