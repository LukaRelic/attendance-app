import assert from 'node:assert/strict';
import test from 'node:test';
import type { LightMyRequestResponse } from 'fastify';
import { hashSessionToken } from '../../src/auth/sessions.ts';
import {
  buildTestApp,
  createUser,
  get,
  login,
  postForm,
  postLogin,
  startLogin
} from '../helpers/app.ts';
import type { TestApp, TestUser } from '../helpers/app.ts';

interface AuditRow {
  action: string;
  actor_user_id: string | null;
  target_user_id: string | null;
  details: Record<string, unknown>;
}

async function auditRows(testApp: TestApp, action: string): Promise<AuditRow[]> {
  const result = await testApp.pool.query<AuditRow>(
    `SELECT action, actor_user_id, target_user_id, details FROM audit_log
     WHERE action = $1 ORDER BY id`,
    [action]
  );
  return result.rows;
}

async function userCount(testApp: TestApp): Promise<number> {
  const result = await testApp.pool.query<{ count: string }>('SELECT count(*) FROM users');
  return Number(result.rows[0]?.count);
}

function temporaryPasswordFrom(response: LightMyRequestResponse): string {
  const match = /<strong class="temporary-password">([^<]+)<\/strong>/.exec(response.body);
  if (!match?.[1]) throw new Error('No temporary password on the page');
  return match[1];
}

function occurrences(haystack: string, needle: string): number {
  return haystack.split(needle).length - 1;
}

async function loginAttempt(testApp: TestApp, username: string, password: string) {
  const start = await startLogin(testApp.app);
  return postLogin(testApp.app, start.cookies, { username, password, _csrf: start.csrfToken });
}

void test('account pages', async (t) => {
  const testApp = await buildTestApp();
  t.after(() => testApp.close());
  const { app, pool } = testApp;

  const admin = await createUser(pool, { username: 'admin.anna', role: 'administrator' });
  const educator = await createUser(pool, { username: 'erz.emil', role: 'educator' });
  const resident = await createUser(pool, { username: 'bew.berta', role: 'resident' });
  const adminSession = await login(app, admin.username, admin.password);
  const educatorSession = await login(app, educator.username, educator.password);
  const residentSession = await login(app, resident.username, resident.password);

  await t.test('the start page shows username, role and the links allowed for the role', async () => {
    const adminHome = await get(app, '/', adminSession.cookies);
    assert.equal(adminHome.statusCode, 200);
    assert.match(adminHome.body, /Willkommen, admin\.anna/);
    assert.match(adminHome.body, /Ihre Rolle: Administrator\/in/);
    assert.match(adminHome.body, /href="\/accounts"/);
    assert.match(adminHome.body, /href="\/accounts\/new"/);

    const educatorHome = await get(app, '/', educatorSession.cookies);
    assert.equal(educatorHome.statusCode, 200);
    assert.match(educatorHome.body, /Ihre Rolle: Erzieher\/in/);
    assert.match(educatorHome.body, /href="\/accounts"/);
    assert.doesNotMatch(educatorHome.body, /href="\/accounts\/new"/);

    const residentHome = await get(app, '/', residentSession.cookies);
    assert.equal(residentHome.statusCode, 200);
    assert.match(residentHome.body, /Ihre Rolle: Bewohner\/in/);
    assert.doesNotMatch(residentHome.body, /href="\/accounts/);
  });

  await t.test('an administrator opens the creation form', async () => {
    const page = await get(app, '/accounts/new', adminSession.cookies);
    assert.equal(page.statusCode, 200);
    assert.match(page.body, /<form method="post" action="\/accounts">/);
    assert.match(page.body, /name="username"/);
    assert.doesNotMatch(page.body, /<option value="resident"/);
    assert.match(page.body, /href="\/residents\/new"/);
  });

  await t.test('an administrator creates a staff account and sees its temporary password once', async () => {
    for (const role of ['administrator', 'educator'] as const) {
      const username = `neu.${role}`;
      const response = await postForm(app, '/accounts', adminSession.cookies, {
        username: username.toUpperCase(),
        role,
        _csrf: adminSession.csrfToken
      });
      assert.equal(response.statusCode, 200, role);
      assert.equal(response.headers['cache-control'], 'no-store');
      const temporaryPassword = temporaryPasswordFrom(response);
      assert.match(temporaryPassword, /^[a-z2-9]{6}-[a-z2-9]{6}-[a-z2-9]{6}$/);
      assert.equal(occurrences(response.body, temporaryPassword), 1);

      const stored = await pool.query<{
        id: string;
        role: string;
        password_hash: string;
        must_change_password: boolean;
      }>('SELECT id, role, password_hash, must_change_password FROM users WHERE username = $1', [username]);
      const row = stored.rows[0];
      assert.ok(row, role);
      assert.equal(row.role, role);
      assert.equal(row.must_change_password, true);
      assert.match(row.password_hash, /^\$argon2id\$/);
      assert.ok(!row.password_hash.includes(temporaryPassword));

      const entries = (await auditRows(testApp, 'account.created'))
        .filter((entry) => entry.target_user_id === row.id);
      assert.deepEqual(entries, [{
        action: 'account.created',
        actor_user_id: admin.id,
        target_user_id: row.id,
        details: { role }
      }]);

      // The password is not shown again anywhere.
      const list = await get(app, '/accounts', adminSession.cookies);
      assert.ok(!list.body.includes(temporaryPassword));

      // The temporary password works and forces a change.
      const first = await loginAttempt(testApp, username, temporaryPassword);
      assert.equal(first.statusCode, 303);
      assert.equal(first.headers.location, '/password');
    }
  });

  await t.test('a resident account is refused, so every resident has a room', async () => {
    const usersBefore = await userCount(testApp);
    const response = await postForm(app, '/accounts', adminSession.cookies, {
      username: 'neu.bewohner',
      role: 'resident',
      _csrf: adminSession.csrfToken
    });
    assert.equal(response.statusCode, 400);
    assert.match(response.body, /Bewohnerkonto anlegen/);
    assert.doesNotMatch(response.body, /temporary-password/);
    assert.equal(await userCount(testApp), usersBefore);
  });

  await t.test('invalid, taken and unknown-role input gets 400 and creates nothing', async () => {
    await createUser(pool, { username: 'mia.muster', role: 'resident' });
    const cases: Record<string, string>[] = [
      { username: 'a b', role: 'educator' },
      { username: 'x'.repeat(33), role: 'educator' },
      { username: 'ab', role: 'educator' },
      { username: "o'neil; drop table users", role: 'educator' },
      { username: 'Mia.Muster', role: 'educator' },
      { username: 'neu.unbekannt', role: 'superuser' },
      { username: 'neu.ohnerolle', role: '' },
      { username: 'neu.ohnefeld' },
      { role: 'educator' },
      { username: 'x'.repeat(65), role: 'educator' }
    ];
    for (const fields of cases) {
      const usersBefore = await userCount(testApp);
      const auditsBefore = (await auditRows(testApp, 'account.created')).length;
      const response = await postForm(app, '/accounts', adminSession.cookies, {
        ...fields,
        _csrf: adminSession.csrfToken
      });
      assert.equal(response.statusCode, 400, JSON.stringify(fields));
      assert.match(response.body, /<form method="post" action="\/accounts">/);
      assert.match(response.body, /class="error"/);
      assert.doesNotMatch(response.body, /temporary-password/);
      assert.equal(await userCount(testApp), usersBefore);
      assert.equal((await auditRows(testApp, 'account.created')).length, auditsBefore);
    }
  });

  await t.test('administrators see every account, educators only residents', async () => {
    const adminList = await get(app, '/accounts', adminSession.cookies);
    assert.equal(adminList.statusCode, 200);
    for (const name of ['admin.anna', 'erz.emil', 'bew.berta', 'neu.administrator', 'neu.educator']) {
      assert.ok(adminList.body.includes(`<td>${name}</td>`), name);
    }
    // No reset form for the own row.
    assert.ok(!adminList.body.includes(`/accounts/${admin.id}/password-reset`));
    assert.ok(adminList.body.includes(`/accounts/${educator.id}/password-reset`));

    const educatorList = await get(app, '/accounts', educatorSession.cookies);
    assert.equal(educatorList.statusCode, 200);
    assert.ok(educatorList.body.includes('<td>bew.berta</td>'));
    assert.ok(educatorList.body.includes(`/accounts/${resident.id}/password-reset`));
    for (const name of ['admin.anna', 'erz.emil', 'neu.administrator', 'neu.educator']) {
      assert.ok(!educatorList.body.includes(name), name);
    }
    assert.doesNotMatch(educatorList.body, /Administrator\/in|Erzieher\/in/);
  });
});

void test('password reset', async (t) => {
  const testApp = await buildTestApp();
  t.after(() => testApp.close());
  const { app, pool } = testApp;

  const admin = await createUser(pool, { username: 'admin.rita', role: 'administrator' });
  const educator = await createUser(pool, { username: 'erz.rolf', role: 'educator' });
  const adminSession = await login(app, admin.username, admin.password);
  const educatorSession = await login(app, educator.username, educator.password);

  async function resetAndCheck(
    actor: TestUser,
    actorSession: Awaited<ReturnType<typeof login>>,
    target: TestUser
  ): Promise<string> {
    const response = await postForm(app, `/accounts/${target.id}/password-reset`, actorSession.cookies, {
      _csrf: actorSession.csrfToken
    });
    assert.equal(response.statusCode, 200);
    assert.equal(response.headers['cache-control'], 'no-store');
    const temporaryPassword = temporaryPasswordFrom(response);
    assert.equal(occurrences(response.body, temporaryPassword), 1);

    const entries = (await auditRows(testApp, 'password.reset'))
      .filter((entry) => entry.target_user_id === target.id);
    assert.deepEqual(entries.at(-1), {
      action: 'password.reset',
      actor_user_id: actor.id,
      target_user_id: target.id,
      details: { targetRole: target.role }
    });

    // The old password stops working, the temporary one works once.
    const old = await loginAttempt(testApp, target.username, target.password);
    assert.equal(old.statusCode, 401);
    const fresh = await loginAttempt(testApp, target.username, temporaryPassword);
    assert.equal(fresh.statusCode, 303);
    assert.equal(fresh.headers.location, '/password');
    return temporaryPassword;
  }

  await t.test('an administrator resets an educator', async () => {
    const target = await createUser(pool, { username: 'erz.ziel', role: 'educator' });
    await resetAndCheck(admin, adminSession, target);
  });

  await t.test('an administrator resets another administrator', async () => {
    const target = await createUser(pool, { username: 'admin.ziel', role: 'administrator' });
    await resetAndCheck(admin, adminSession, target);
  });

  await t.test('an educator resets a resident, and all sessions of the resident end', async () => {
    const target = await createUser(pool, { username: 'bew.ziel', role: 'resident' });
    const deviceOne = await login(app, target.username, target.password);
    const deviceTwo = await login(app, target.username, target.password);
    assert.equal((await get(app, '/', deviceOne.cookies)).statusCode, 200);
    assert.equal((await get(app, '/', deviceTwo.cookies)).statusCode, 200);

    await resetAndCheck(educator, educatorSession, target);

    for (const device of [deviceOne, deviceTwo]) {
      const response = await get(app, '/', device.cookies);
      assert.equal(response.statusCode, 303);
      assert.equal(response.headers.location, '/login');
    }
    const sessions = await pool.query(
      'SELECT 1 FROM sessions WHERE id_hash = ANY($1::bytea[])',
      [[hashSessionToken(deviceOne.sessionToken), hashSessionToken(deviceTwo.sessionToken)]]
    );
    assert.equal(sessions.rowCount, 0);
  });

  await t.test('an unknown or malformed account ID gets 404', async () => {
    for (const id of ['00000000-0000-4000-8000-000000000000', 'not-a-uuid', '1']) {
      const response = await postForm(app, `/accounts/${id}/password-reset`, adminSession.cookies, {
        _csrf: adminSession.csrfToken
      });
      assert.equal(response.statusCode, 404, id);
      assert.match(response.body, /Dieses Konto gibt es nicht\./);
    }
  });

  await t.test('resetting the own account gets 403', async () => {
    const before = await pool.query('SELECT password_hash FROM users WHERE id = $1', [admin.id]);
    const response = await postForm(app, `/accounts/${admin.id}/password-reset`, adminSession.cookies, {
      _csrf: adminSession.csrfToken
    });
    assert.equal(response.statusCode, 403);
    const after = await pool.query('SELECT password_hash FROM users WHERE id = $1', [admin.id]);
    assert.deepEqual(after.rows, before.rows);
    assert.equal((await get(app, '/', adminSession.cookies)).statusCode, 200);
  });
});
