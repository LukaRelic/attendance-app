import assert from 'node:assert/strict';
import test from 'node:test';
import { USERNAME_FAILURE_LIMIT } from '../../src/auth/rate-limit.ts';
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
import type { LoggedIn, TestApp } from '../helpers/app.ts';
import { createTestResident, createTestRoom } from '../helpers/facility.ts';

const NOW = new Date('2026-03-10T11:00:00.000Z');
const UNKNOWN_ID = '00000000-0000-4000-8000-000000000999';

async function userRow(testApp: TestApp, id: string) {
  const result = await testApp.pool.query<{
    role: string;
    password_hash: string;
    deactivated_at: Date | null;
    must_change_password: boolean;
  }>('SELECT role, password_hash, deactivated_at, must_change_password FROM users WHERE id = $1', [id]);
  const row = result.rows[0];
  assert.ok(row);
  return row;
}

async function sessionCount(testApp: TestApp, userId: string): Promise<number> {
  const result = await testApp.pool.query<{ count: string }>(
    'SELECT count(*) FROM sessions WHERE user_id = $1',
    [userId]
  );
  return Number(result.rows[0]?.count);
}

async function auditCount(testApp: TestApp, action: string): Promise<number> {
  const result = await testApp.pool.query<{ count: string }>(
    'SELECT count(*) FROM audit_log WHERE action = $1',
    [action]
  );
  return Number(result.rows[0]?.count);
}

async function accountAuditCount(testApp: TestApp): Promise<number> {
  const result = await testApp.pool.query<{ count: string }>(
    "SELECT count(*) FROM audit_log WHERE action IN ('account.deactivated', 'account.reactivated', 'account.role_changed', 'password.reset')"
  );
  return Number(result.rows[0]?.count);
}

function deactivate(testApp: TestApp, session: LoggedIn, id: string, extra: Record<string, string> = {}) {
  return postForm(testApp.app, `/accounts/${id}/deactivate`, session.cookies, { _csrf: session.csrfToken, ...extra });
}

function reactivate(testApp: TestApp, session: LoggedIn, id: string) {
  return postForm(testApp.app, `/accounts/${id}/reactivate`, session.cookies, { _csrf: session.csrfToken });
}

function setRole(testApp: TestApp, session: LoggedIn, id: string, fields: Record<string, string>) {
  return postForm(testApp.app, `/accounts/${id}/role`, session.cookies, { _csrf: session.csrfToken, ...fields });
}

/** The table row of the account list that shows `username`. */
function rowOf(html: string, username: string): string {
  const row = html.split('<tr>').find((part) => part.includes(`<td>${username}</td>`));
  assert.ok(row, `row for ${username}`);
  return row.split('</tr>')[0] ?? '';
}

void test('deactivating, reactivating and changing roles', async (t) => {
  const testApp = await buildTestApp({ now: () => NOW });
  t.after(() => testApp.close());
  const { app, pool } = testApp;

  const anna = await createUser(pool, { username: 'anna.verwaltung', role: 'administrator' });
  const erik = await createUser(pool, { username: 'erik.betreuer', role: 'educator' });
  const room = await createTestRoom(pool, 1, 'Ahorn');
  const lina = await createTestResident(pool, { roomId: room.id, username: 'lina.beispiel' });
  const admin = await login(app, anna.username, anna.password);

  await t.test('an educator logged in on two devices is sent to the login page on both', async () => {
    const phone = await login(app, erik.username, erik.password);
    const tablet = await login(app, erik.username, erik.password);
    assert.equal(await sessionCount(testApp, erik.id), 2);

    const response = await deactivate(testApp, admin, erik.id, { deactivatedAt: '2020-01-01', role: 'administrator' });
    assert.equal(response.statusCode, 303);
    assert.equal(response.headers.location, '/accounts');

    const row = await userRow(testApp, erik.id);
    assert.equal(row.deactivated_at?.toISOString(), NOW.toISOString());
    assert.equal(row.role, 'educator');
    assert.equal(await sessionCount(testApp, erik.id), 0);
    for (const device of [phone, tablet]) {
      const page = await get(app, '/', device.cookies);
      assert.equal(page.statusCode, 303);
      assert.equal(page.headers.location, '/login');
    }
  });

  await t.test('deactivating again changes nothing and writes no entry', async () => {
    const before = await accountAuditCount(testApp);
    const response = await deactivate(testApp, admin, erik.id);
    assert.equal(response.statusCode, 303);
    assert.equal(await accountAuditCount(testApp), before);
  });

  await t.test('a deactivated account gets 409 for a role change and a password reset', async () => {
    const before = await userRow(testApp, erik.id);
    const auditBefore = await accountAuditCount(testApp);

    const role = await setRole(testApp, admin, erik.id, { role: 'administrator' });
    assert.equal(role.statusCode, 409);
    assert.match(role.body, /deaktiviert/);

    const reset = await postForm(app, `/accounts/${erik.id}/password-reset`, admin.cookies, { _csrf: admin.csrfToken });
    assert.equal(reset.statusCode, 409);
    assert.doesNotMatch(reset.body, /temporary-password/);

    assert.deepEqual(await userRow(testApp, erik.id), before);
    assert.equal(await accountAuditCount(testApp), auditBefore);
  });

  await t.test('after reactivation the educator logs in with the old password', async () => {
    const response = await reactivate(testApp, admin, erik.id);
    assert.equal(response.statusCode, 303);
    assert.equal(response.headers.location, '/accounts');
    assert.equal((await userRow(testApp, erik.id)).deactivated_at, null);
    const session = await login(app, erik.username, erik.password);
    assert.equal(session.location, '/');
  });

  await t.test('an educator changed to administrator and back', async () => {
    const before = await login(app, erik.username, erik.password);
    const promote = await setRole(testApp, admin, erik.id, { role: 'administrator' });
    assert.equal(promote.statusCode, 303);
    assert.equal(promote.headers.location, '/accounts');
    assert.equal((await userRow(testApp, erik.id)).role, 'administrator');
    const stale = await get(app, '/accounts', before.cookies);
    assert.equal(stale.statusCode, 303);
    assert.equal(stale.headers.location, '/login');

    const asAdmin = await login(app, erik.username, erik.password);
    assert.equal((await get(app, '/accounts', asAdmin.cookies)).statusCode, 200);

    const demote = await setRole(testApp, admin, erik.id, { role: 'educator' });
    assert.equal(demote.statusCode, 303);
    assert.equal((await userRow(testApp, erik.id)).role, 'educator');
    assert.equal((await get(app, '/accounts', asAdmin.cookies)).statusCode, 303);

    const asEducator = await login(app, erik.username, erik.password);
    assert.equal((await get(app, '/accounts', asEducator.cookies)).statusCode, 403);
    const entries = await pool.query<{ details: Record<string, string> }>(
      "SELECT details FROM audit_log WHERE action = 'account.role_changed' ORDER BY id"
    );
    assert.deepEqual(entries.rows.map((row) => row.details), [
      { from: 'educator', to: 'administrator' },
      { from: 'administrator', to: 'educator' }
    ]);
  });

  await t.test('the same role changes nothing and keeps the sessions', async () => {
    await login(app, erik.username, erik.password);
    const sessions = await sessionCount(testApp, erik.id);
    const before = await accountAuditCount(testApp);
    const response = await setRole(testApp, admin, erik.id, { role: 'educator' });
    assert.equal(response.statusCode, 303);
    assert.equal(await sessionCount(testApp, erik.id), sessions);
    assert.equal(await accountAuditCount(testApp), before);
  });

  await t.test('the own account gets 403 on every route, with access.denied recorded', async () => {
    const routes = [
      { route: '/accounts/:id/deactivate', send: () => deactivate(testApp, admin, anna.id) },
      { route: '/accounts/:id/reactivate', send: () => reactivate(testApp, admin, anna.id) },
      { route: '/accounts/:id/role', send: () => setRole(testApp, admin, anna.id, { role: 'educator' }) }
    ];
    for (const { route, send } of routes) {
      const before = await userRow(testApp, anna.id);
      const response = await send();
      assert.equal(response.statusCode, 403, route);
      assert.match(response.body, /Zugriff verweigert/);
      assert.deepEqual(await userRow(testApp, anna.id), before);
      const denied = await pool.query(
        `SELECT 1 FROM audit_log WHERE action = 'access.denied'
           AND actor_user_id = $1 AND target_user_id = $1 AND details = $2::jsonb`,
        [anna.id, { method: 'POST', route }]
      );
      assert.equal(denied.rowCount, 1, route);
    }
  });

  await t.test('a resident account, the role resident and a forged targetRole get 400', async () => {
    const cases: { id: string; fields: Record<string, string> }[] = [
      { id: lina.userId, fields: { role: 'educator' } },
      { id: lina.userId, fields: { role: 'administrator', targetRole: 'educator' } },
      { id: erik.id, fields: { role: 'resident' } },
      { id: erik.id, fields: { role: 'resident', targetRole: 'educator' } },
      { id: erik.id, fields: { targetRole: 'administrator' } },
      { id: erik.id, fields: { role: 'x'.repeat(33) } }
    ];
    for (const { id, fields } of cases) {
      const before = await userRow(testApp, id);
      const auditBefore = await accountAuditCount(testApp);
      const response = await setRole(testApp, admin, id, fields);
      assert.equal(response.statusCode, 400, JSON.stringify(fields));
      assert.deepEqual(await userRow(testApp, id), before);
      assert.equal(await accountAuditCount(testApp), auditBefore);
    }
  });

  await t.test('an unknown or malformed ID gets 404 on every route', async () => {
    for (const id of [UNKNOWN_ID, 'nicht-eine-id', '1']) {
      for (const response of [
        await deactivate(testApp, admin, id),
        await reactivate(testApp, admin, id),
        await setRole(testApp, admin, id, { role: 'educator' })
      ]) {
        assert.equal(response.statusCode, 404, id);
        assert.match(response.body, /Dieses Konto gibt es nicht/);
      }
    }
  });
});

void test('the account list shows status and the allowed actions', async (t) => {
  const testApp = await buildTestApp({ now: () => NOW });
  t.after(() => testApp.close());
  const { app, pool } = testApp;

  const anna = await createUser(pool, { username: 'anna.verwaltung', role: 'administrator' });
  await createUser(pool, { username: 'bert.verwaltung', role: 'administrator' });
  const erik = await createUser(pool, { username: 'erik.betreuer', role: 'educator' });
  const dora = await createUser(pool, { username: 'dora.betreuerin', role: 'educator' });
  const room = await createTestRoom(pool, 1, 'Birke');
  const lina = await createTestResident(pool, { roomId: room.id, username: 'lina.beispiel' });
  const admin = await login(app, anna.username, anna.password);
  assert.equal((await deactivate(testApp, admin, dora.id)).statusCode, 303);

  const page = await get(app, '/accounts', admin.cookies);
  assert.equal(page.statusCode, 200);

  await t.test('active and deactivated accounts are labelled', () => {
    assert.match(rowOf(page.body, 'erik.betreuer'), /<td>aktiv<\/td>/);
    assert.match(rowOf(page.body, 'dora.betreuerin'), /<td>deaktiviert<\/td>/);
  });

  await t.test('an active educator has reset, deactivate and role buttons', () => {
    const row = rowOf(page.body, 'erik.betreuer');
    assert.ok(row.includes(`action="/accounts/${erik.id}/password-reset"`));
    assert.ok(row.includes(`action="/accounts/${erik.id}/deactivate"`));
    assert.ok(row.includes(`action="/accounts/${erik.id}/role"`));
    assert.match(row, /<option value="educator" selected>/);
    assert.match(row, /<option value="administrator">/);
    assert.doesNotMatch(row, /<option value="resident"/);
    assert.doesNotMatch(row, /reactivate/);
  });

  await t.test('an active administrator gets the role form with administrator selected', () => {
    assert.match(rowOf(page.body, 'bert.verwaltung'), /<option value="administrator" selected>/);
  });

  // Stage 4b (user-accounts spec): a deactivated account also gets the export
  // button and the erasure link, and nothing else.
  await t.test('a deactivated account has only "Reaktivieren", the export and the erasure link', () => {
    const row = rowOf(page.body, 'dora.betreuerin');
    assert.equal(row.match(/<form /g)?.length, 2);
    assert.ok(row.includes(`action="/accounts/${dora.id}/reactivate"`));
    assert.ok(row.includes(`action="/accounts/${dora.id}/export"`));
    assert.ok(row.includes(`href="/accounts/${dora.id}/erase"`));
    assert.match(row, /Reaktivieren/);
  });

  await t.test('a resident has no role form', () => {
    const row = rowOf(page.body, 'lina.beispiel');
    assert.ok(row.includes(`action="/accounts/${lina.userId}/password-reset"`));
    assert.ok(row.includes(`action="/accounts/${lina.userId}/deactivate"`));
    assert.doesNotMatch(row, /\/role"/);
    assert.doesNotMatch(row, /<select/);
  });

  // Stage 4b (user-accounts spec): the own account has only the export button.
  await t.test('the own account has only the export button', () => {
    const row = rowOf(page.body, 'anna.verwaltung');
    assert.match(row, /Eigenes Konto/);
    assert.equal(row.match(/<form /g)?.length, 1);
    assert.ok(row.includes(`action="/accounts/${anna.id}/export"`));
    assert.doesNotMatch(row, /\/erase"/);
  });
});

void test('deactivated accounts can not log in or keep a session', async (t) => {
  const testApp = await buildTestApp({ now: () => NOW });
  t.after(() => testApp.close());
  const { app, pool } = testApp;

  const anna = await createUser(pool, { username: 'anna.verwaltung', role: 'administrator' });
  const erik = await createUser(pool, { username: 'erik.betreuer', role: 'educator' });
  const dora = await createUser(pool, { username: 'dora.betreuerin', role: 'educator' });
  const admin = await login(app, anna.username, anna.password);

  async function attempt(username: string, password: string) {
    const start = await startLogin(app);
    return postLogin(app, start.cookies, { username, password, _csrf: start.csrfToken });
  }

  await t.test('the correct password gets the same answer as a wrong one and starts no session', async () => {
    assert.equal((await deactivate(testApp, admin, erik.id)).statusCode, 303);
    const failedBefore = await auditCount(testApp, 'login.failed');

    const wrong = await attempt(erik.username, 'ganz-falsches-Passwort-1');
    const correct = await attempt(erik.username, erik.password);
    assert.equal(correct.statusCode, 401);
    assert.equal(correct.statusCode, wrong.statusCode);
    const withoutToken = (body: string) => body.replace(/name="_csrf" value="[^"]*"/, '');
    assert.equal(withoutToken(correct.body), withoutToken(wrong.body));
    assert.match(correct.body, /Anmeldung fehlgeschlagen/);
    const cookies = responseCookies(correct);
    assert.equal(cookies.session, undefined);
    assert.equal(cookies.device, undefined);
    assert.equal(await sessionCount(testApp, erik.id), 0);

    const entries = await pool.query<{ target_user_id: string; details: Record<string, string> }>(
      "SELECT target_user_id, details FROM audit_log WHERE action = 'login.failed' ORDER BY id"
    );
    assert.equal(entries.rows.length, failedBefore + 2);
    assert.deepEqual(entries.rows.at(-1), { target_user_id: erik.id, details: { reason: 'deactivated' } });
    const succeeded = await pool.query(
      "SELECT 1 FROM audit_log WHERE action = 'login.succeeded' AND target_user_id = $1",
      [erik.id]
    );
    assert.equal(succeeded.rowCount, 0);
  });

  await t.test('attempts with the correct password count towards the username limit', async () => {
    // Two failures from the previous test; fill up to the limit with the correct password.
    for (let index = 2; index < USERNAME_FAILURE_LIMIT; index += 1) {
      assert.equal((await attempt(erik.username, erik.password)).statusCode, 401);
    }
    assert.equal((await reactivate(testApp, admin, erik.id)).statusCode, 303);
    const limited = await attempt(erik.username, erik.password);
    assert.equal(limited.statusCode, 429);
    assert.equal(await sessionCount(testApp, erik.id), 0);
  });

  await t.test('a session row left for a deactivated account no longer works', async () => {
    const session = await login(app, dora.username, dora.password);
    await pool.query('UPDATE users SET deactivated_at = $2 WHERE id = $1', [dora.id, NOW]);
    assert.equal(await sessionCount(testApp, dora.id), 1);

    for (const url of ['/', '/password', '/check']) {
      const page = await get(app, url, session.cookies);
      assert.equal(page.statusCode, 303, url);
      assert.equal(page.headers.location, '/login');
    }
    for (const url of ['/logout', '/password']) {
      const response = await postForm(app, url, session.cookies, { _csrf: session.csrfToken, new_password: 'Ein-neues-Passwort-2026' });
      assert.equal(response.statusCode, 401, url);
    }
    assert.equal(await auditCount(testApp, 'password.changed'), 0);
  });
});
