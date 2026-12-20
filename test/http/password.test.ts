import assert from 'node:assert/strict';
import test from 'node:test';
import { createAccount } from '../../src/accounts/repository.ts';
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
  return postLogin(testApp.app, start.cookies, { username, password, _csrf: start.csrfToken });
}

async function lastAudit(testApp: TestApp) {
  const result = await testApp.pool.query<{
    action: string;
    actor_user_id: string | null;
    target_user_id: string | null;
    details: Record<string, unknown>;
  }>('SELECT action, actor_user_id, target_user_id, details FROM audit_log ORDER BY id DESC LIMIT 1');
  return result.rows[0];
}

async function passwordHash(testApp: TestApp, id: string): Promise<string> {
  const result = await testApp.pool.query<{ password_hash: string }>(
    'SELECT password_hash FROM users WHERE id = $1',
    [id]
  );
  return result.rows[0]?.password_hash ?? '';
}

void test('temporary passwords and the forced change', async (t) => {
  let testRouteRuns = 0;
  const testApp = await buildTestApp({
    registerRoutes: (app) => {
      app.get('/test/resident', { config: { access: ['resident'] } }, () => {
        testRouteRuns += 1;
        return 'ok';
      });
      app.post('/test/resident', { config: { access: ['resident'] } }, () => {
        testRouteRuns += 1;
        return 'ok';
      });
    }
  });
  t.after(() => testApp.close());
  const { app, pool } = testApp;

  await t.test('an expired temporary password fails with the generic message', async () => {
    const { account, temporaryPassword } = await createAccount(pool, {
      username: 'ben.abgelaufen',
      role: 'resident'
    });
    await pool.query(
      `UPDATE users SET temp_password_expires_at = now() - interval '1 second' WHERE id = $1`,
      [account.id]
    );
    const response = await attempt(testApp, account.username, temporaryPassword);
    assert.equal(response.statusCode, 401);
    assert.ok(response.body.includes(GENERIC_FAILURE));
    assert.equal(response.cookies.find((entry) => entry.name === 'session'), undefined);
    const audit = await lastAudit(testApp);
    assert.equal(audit?.action, 'login.failed');
    assert.equal(audit?.target_user_id, account.id);
    assert.deepEqual(audit?.details, { reason: 'temporary_password_invalid' });
  });

  await t.test('a temporary password works once only', async () => {
    const { account, temporaryPassword } = await createAccount(pool, {
      username: 'ida.einmal',
      role: 'resident'
    });
    const first = await login(app, account.username, temporaryPassword);
    assert.equal(first.location, '/password');
    assert.deepEqual((await lastAudit(testApp))?.details, { temporary: true });

    await postForm(app, '/logout', first.cookies, { _csrf: first.csrfToken });
    const second = await attempt(testApp, account.username, temporaryPassword);
    assert.equal(second.statusCode, 401);
    assert.ok(second.body.includes(GENERIC_FAILURE));
    assert.deepEqual((await lastAudit(testApp))?.details, { reason: 'temporary_password_invalid' });
  });

  await t.test('during a forced change every other route is blocked', async () => {
    const { account, temporaryPassword } = await createAccount(pool, {
      username: 'noah.neu',
      role: 'resident'
    });
    const session = await login(app, account.username, temporaryPassword);
    testRouteRuns = 0;

    for (const url of ['/', '/test/resident', '/login', '/unbekannt']) {
      const response = await get(app, url, session.cookies);
      assert.equal(response.statusCode, 303, url);
      assert.equal(response.headers.location, '/password', url);
    }
    for (const url of ['/test/resident', '/login']) {
      const response = await postForm(app, url, session.cookies, {
        _csrf: session.csrfToken,
        username: account.username,
        password: temporaryPassword
      });
      assert.equal(response.statusCode, 403, url);
    }
    assert.equal(testRouteRuns, 0);

    const form = await get(app, '/password', session.cookies);
    assert.equal(form.statusCode, 200);
    assert.match(form.body, /temporären Passwort angemeldet/);
    assert.doesNotMatch(form.body, /name="current_password"/);
    assert.equal((await get(app, '/static/app.css', session.cookies)).statusCode, 200);

    const logout = await postForm(app, '/logout', session.cookies, { _csrf: session.csrfToken });
    assert.equal(logout.statusCode, 303);
    assert.equal(logout.headers.location, '/login');
  });

  await t.test('the forced-change session ends after 15 minutes', async () => {
    const { account, temporaryPassword } = await createAccount(pool, {
      username: 'emil.eilig',
      role: 'resident'
    });
    const session = await login(app, account.username, temporaryPassword);
    const idHash = hashSessionToken(session.sessionToken);
    const lifetime = await pool.query<{ seconds: number }>(
      'SELECT extract(epoch FROM expires_at - created_at)::int AS seconds FROM sessions WHERE id_hash = $1',
      [idHash]
    );
    assert.equal(lifetime.rows[0]?.seconds, 15 * 60);

    await pool.query(
      `UPDATE sessions SET created_at = created_at - interval '15 minutes',
         expires_at = expires_at - interval '15 minutes' WHERE id_hash = $1`,
      [idHash]
    );
    const response = await get(app, '/password', session.cookies);
    assert.equal(response.statusCode, 303);
    assert.equal(response.headers.location, '/login');
  });

  await t.test('setting a new password ends the forced change', async () => {
    const { account, temporaryPassword } = await createAccount(pool, {
      username: 'clara.wechsel',
      role: 'resident'
    });
    const session = await login(app, account.username, temporaryPassword);
    const newPassword = 'Sonnenblume-am-Fenster-7';

    const response = await postForm(app, '/password', session.cookies, {
      _csrf: session.csrfToken,
      new_password: newPassword
    });
    assert.equal(response.statusCode, 200);
    assert.match(response.body, /Passwort geändert/);
    const newToken = responseCookies(response).session;
    assert.ok(newToken);
    assert.notEqual(newToken, session.sessionToken);

    assert.equal((await get(app, '/test/resident', { session: newToken })).statusCode, 200);
    assert.equal((await get(app, '/password', session.cookies)).headers.location, '/login');

    const row = await pool.query<{
      must_change_password: boolean;
      temp_password_expires_at: Date | null;
      temp_password_used_at: Date | null;
    }>(
      `SELECT must_change_password, temp_password_expires_at, temp_password_used_at
       FROM users WHERE id = $1`,
      [account.id]
    );
    assert.deepEqual(row.rows[0], {
      must_change_password: false,
      temp_password_expires_at: null,
      temp_password_used_at: null
    });

    assert.equal((await attempt(testApp, account.username, temporaryPassword)).statusCode, 401);
    const withNew = await login(app, account.username, newPassword);
    assert.equal(withNew.location, '/');
  });
});

void test('changing one\'s own password', async (t) => {
  const testApp = await buildTestApp();
  t.after(() => testApp.close());
  const { app, pool } = testApp;
  const user = await createUser(pool, { username: 'sofia.wandel', role: 'educator' });

  await t.test('the form asks for the current password', async () => {
    const session = await login(app, user.username, user.password);
    const form = await get(app, '/password', session.cookies);
    assert.equal(form.statusCode, 200);
    assert.match(form.body, /name="current_password"/);
  });

  await t.test('wrong current password, 11 characters and the username are refused in German', async () => {
    const session = await login(app, user.username, user.password);
    const hash = await passwordHash(testApp, user.id);
    const cases: [Record<string, string>, RegExp][] = [
      [{ current_password: 'nicht-das-richtige', new_password: 'ein-gutes-neues-Passwort' },
        /Das aktuelle Passwort ist falsch/],
      [{ new_password: 'ein-gutes-neues-Passwort' }, /Das aktuelle Passwort ist falsch/],
      [{ current_password: user.password, new_password: 'elf-Zeichen' }, /mindestens 12 Zeichen/],
      [{ current_password: user.password, new_password: 'Sofia.Wandel' }, /nicht dem Benutzernamen/],
      [{ current_password: user.password, new_password: 'x'.repeat(129) }, /höchstens 128 Zeichen/],
      [{ current_password: user.password, new_password: user.password }, /vom bisherigen Passwort/]
    ];
    assert.equal('elf-Zeichen'.length, 11);
    for (const [fields, message] of cases) {
      const response = await postForm(app, '/password', session.cookies, {
        _csrf: session.csrfToken,
        ...fields
      });
      assert.equal(response.statusCode, 400);
      assert.match(response.body, message);
      assert.match(response.body, /<html lang="de">/);
      assert.equal(response.cookies.find((entry) => entry.name === 'session'), undefined);
    }
    assert.equal(await passwordHash(testApp, user.id), hash);
    assert.equal((await get(app, '/password', session.cookies)).statusCode, 200);
  });

  await t.test('a successful change rotates the session, ends other sessions and is audited', async () => {
    const device = await login(app, user.username, user.password);
    const otherDevice = await login(app, user.username, user.password);
    const newPassword = 'Wolken-ueber-dem-Hof-42';

    const response = await postForm(app, '/password', device.cookies, {
      _csrf: device.csrfToken,
      current_password: user.password,
      new_password: newPassword
    });
    assert.equal(response.statusCode, 200);
    const newToken = responseCookies(response).session;
    assert.ok(newToken);
    assert.notEqual(newToken, device.sessionToken);

    // The changing device stays logged in with the new identifier only.
    assert.equal((await get(app, '/password', { session: newToken })).statusCode, 200);
    assert.equal((await get(app, '/password', device.cookies)).statusCode, 303);
    assert.equal((await get(app, '/password', otherDevice.cookies)).statusCode, 303);
    const sessions = await pool.query('SELECT 1 FROM sessions WHERE user_id = $1', [user.id]);
    assert.equal(sessions.rowCount, 1);

    // The page after the change carries the new session's CSRF token.
    const csrf = /name="_csrf" value="([^"]*)"/.exec(response.body)?.[1];
    const stored = await pool.query<{ csrf_token: string }>(
      'SELECT csrf_token FROM sessions WHERE id_hash = $1',
      [hashSessionToken(newToken)]
    );
    assert.equal(csrf, stored.rows[0]?.csrf_token);

    const audit = await lastAudit(testApp);
    assert.equal(audit?.action, 'password.changed');
    assert.equal(audit?.actor_user_id, user.id);
    assert.equal(audit?.target_user_id, user.id);
    assert.deepEqual(audit?.details, {});

    assert.equal((await attempt(testApp, user.username, user.password)).statusCode, 401);
    assert.equal((await login(app, user.username, newPassword)).location, '/');
  });
});
