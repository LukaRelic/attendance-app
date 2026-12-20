import assert from 'node:assert/strict';
import test from 'node:test';
import { createAccount } from '../../src/accounts/repository.ts';
import { hashSessionToken } from '../../src/auth/sessions.ts';
import { buildTestApp, createUser, get, login, postForm } from '../helpers/app.ts';
import type { TestApp } from '../helpers/app.ts';

interface AccountState {
  password_hash: string;
  must_change_password: boolean;
  temp_password_expires_at: Date | null;
  temp_password_used_at: Date | null;
  updated_at: Date;
}

async function accountState(testApp: TestApp, id: string): Promise<AccountState | undefined> {
  const result = await testApp.pool.query<AccountState>(
    `SELECT password_hash, must_change_password, temp_password_expires_at,
       temp_password_used_at, updated_at
     FROM users WHERE id = $1`,
    [id]
  );
  return result.rows[0];
}

async function sessionHashes(testApp: TestApp, userId: string): Promise<string[]> {
  const result = await testApp.pool.query<{ id_hash: Buffer }>(
    'SELECT id_hash FROM sessions WHERE user_id = $1 ORDER BY id_hash',
    [userId]
  );
  return result.rows.map((row) => row.id_hash.toString('hex'));
}

async function auditCount(testApp: TestApp, action: string): Promise<number> {
  const result = await testApp.pool.query<{ count: string }>(
    'SELECT count(*) FROM audit_log WHERE action = $1',
    [action]
  );
  return Number(result.rows[0]?.count);
}

async function lastDenied(testApp: TestApp) {
  const result = await testApp.pool.query<{
    actor_user_id: string | null;
    target_user_id: string | null;
    details: Record<string, unknown>;
  }>(
    `SELECT actor_user_id, target_user_id, details FROM audit_log
     WHERE action = 'access.denied' ORDER BY id DESC LIMIT 1`
  );
  return result.rows[0];
}

async function userCount(testApp: TestApp): Promise<number> {
  const result = await testApp.pool.query<{ count: string }>('SELECT count(*) FROM users');
  return Number(result.rows[0]?.count);
}

void test('refused account operations', async (t) => {
  const testApp = await buildTestApp();
  t.after(() => testApp.close());
  const { app, pool } = testApp;

  const admin = await createUser(pool, { username: 'admin.otto', role: 'administrator' });
  const educator = await createUser(pool, { username: 'erz.paula', role: 'educator' });
  const otherEducator = await createUser(pool, { username: 'erz.quentin', role: 'educator' });
  const resident = await createUser(pool, { username: 'bew.romy', role: 'resident' });
  const otherResident = await createUser(pool, { username: 'bew.sami', role: 'resident' });

  // Targets with live sessions, and one with an unused temporary password,
  // so that every column the reset would touch has a value to compare.
  await login(app, otherEducator.username, otherEducator.password);
  await login(app, admin.username, admin.password);
  await login(app, otherResident.username, otherResident.password);
  const pending = await createAccount(pool, { username: 'admin.wartend', role: 'administrator' });

  const educatorSession = await login(app, educator.username, educator.password);
  const residentSession = await login(app, resident.username, resident.password);

  async function assertResetRefused(
    session: Awaited<ReturnType<typeof login>>,
    actorId: string,
    targetId: string,
    extraFields: Record<string, string> = {}
  ): Promise<void> {
    const stateBefore = await accountState(testApp, targetId);
    const sessionsBefore = await sessionHashes(testApp, targetId);
    const resetsBefore = await auditCount(testApp, 'password.reset');

    const response = await postForm(app, `/accounts/${targetId}/password-reset`, session.cookies, {
      _csrf: session.csrfToken,
      ...extraFields
    });
    assert.equal(response.statusCode, 403);
    assert.match(response.body, /Zugriff verweigert/);
    assert.doesNotMatch(response.body, /temporary-password/);

    assert.deepEqual(await accountState(testApp, targetId), stateBefore);
    assert.deepEqual(await sessionHashes(testApp, targetId), sessionsBefore);
    assert.equal(await auditCount(testApp, 'password.reset'), resetsBefore);
    // Recorded once, however often it is tried. Residents are refused before the target is known.
    const denied = await testApp.pool.query(
      `SELECT 1 FROM audit_log WHERE action = 'access.denied' AND actor_user_id = $1
         AND (target_user_id = $2 OR target_user_id IS NULL)
         AND details @> '{"method": "POST", "route": "/accounts/:id/password-reset"}'`,
      [actorId, targetId]
    );
    assert.equal(denied.rowCount, 1);
  }

  await t.test('an educator resetting an educator gets 403 and changes nothing', async () => {
    await assertResetRefused(educatorSession, educator.id, otherEducator.id);
    assert.equal((await lastDenied(testApp))?.target_user_id, null);
  });

  await t.test('an educator resetting a resident gets 403 and changes nothing', async () => {
    await assertResetRefused(educatorSession, educator.id, otherResident.id);
    assert.equal((await lastDenied(testApp))?.target_user_id, null);
  });

  await t.test('an educator resetting an administrator gets 403 and changes nothing', async () => {
    await assertResetRefused(educatorSession, educator.id, admin.id);
    assert.equal((await lastDenied(testApp))?.target_user_id, null);
    await assertResetRefused(educatorSession, educator.id, pending.account.id);
    assert.equal((await lastDenied(testApp))?.target_user_id, null);
  });

  await t.test('a forged role field does not help', async () => {
    const forgedFields: Record<string, string>[] = [
      { role: 'resident' },
      { targetRole: 'resident', target_role: 'resident', id: otherResident.id }
    ];
    for (const fields of forgedFields) {
      await assertResetRefused(educatorSession, educator.id, admin.id, fields);
      await assertResetRefused(educatorSession, educator.id, otherEducator.id, fields);
    }
  });

  await t.test('a resident resetting another resident gets 403 and changes nothing', async () => {
    await assertResetRefused(residentSession, resident.id, otherResident.id);
  });

  await t.test('a resident gets 403 for the account list and the creation form', async () => {
    for (const url of ['/accounts', '/accounts/new']) {
      const deniedBefore = await auditCount(testApp, 'access.denied');
      const response = await get(app, url, residentSession.cookies);
      assert.equal(response.statusCode, 403, url);
      assert.match(response.body, /Zugriff verweigert/);
      for (const name of ['admin.otto', 'erz.paula', 'bew.sami']) {
        assert.ok(!response.body.includes(name), name);
      }
      assert.equal(await auditCount(testApp, 'access.denied'), deniedBefore + 1);
      const denied = await lastDenied(testApp);
      assert.equal(denied?.actor_user_id, resident.id);
      assert.deepEqual(denied?.details, { method: 'GET', route: url });
    }
  });

  await t.test('an educator gets 403 for the account list without account data', async () => {
    const deniedBefore = await auditCount(testApp, 'access.denied');
    const response = await get(app, '/accounts', educatorSession.cookies);
    assert.equal(response.statusCode, 403);
    assert.match(response.body, /Zugriff verweigert/);
    for (const name of ['admin.otto', 'erz.paula', 'erz.quentin', 'bew.romy', 'bew.sami', 'admin.wartend']) {
      assert.ok(!response.body.includes(name), name);
    }
    assert.equal(await auditCount(testApp, 'access.denied'), deniedBefore + 1);
    assert.deepEqual((await lastDenied(testApp))?.details, { method: 'GET', route: '/accounts' });
  });

  await t.test('educators and residents get 403 for creating accounts', async () => {
    for (const session of [educatorSession, residentSession]) {
      const form = await get(app, '/accounts/new', session.cookies);
      assert.equal(form.statusCode, 403);

      const usersBefore = await userCount(testApp);
      const createdBefore = await auditCount(testApp, 'account.created');
      const deniedBefore = await auditCount(testApp, 'access.denied');
      const response = await postForm(app, '/accounts', session.cookies, {
        username: 'neu.verboten',
        role: 'administrator',
        _csrf: session.csrfToken
      });
      assert.equal(response.statusCode, 403);
      assert.equal(await userCount(testApp), usersBefore);
      assert.equal(await auditCount(testApp, 'account.created'), createdBefore);
      assert.equal(await auditCount(testApp, 'access.denied'), deniedBefore + 1);
      assert.deepEqual((await lastDenied(testApp))?.details, { method: 'POST', route: '/accounts' });
    }
  });

  await t.test('requests without a session get 303 or 401 and change nothing', async () => {
    for (const url of ['/', '/accounts', '/accounts/new']) {
      const response = await get(app, url);
      assert.equal(response.statusCode, 303, url);
      assert.equal(response.headers.location, '/login');
      assert.doesNotMatch(response.body, /admin\.otto|bew\.sami/);
    }

    const usersBefore = await userCount(testApp);
    const create = await postForm(app, '/accounts', {}, { username: 'neu.anonym', role: 'administrator' });
    assert.equal(create.statusCode, 401);
    assert.equal(await userCount(testApp), usersBefore);

    const stateBefore = await accountState(testApp, otherResident.id);
    const sessionsBefore = await sessionHashes(testApp, otherResident.id);
    const reset = await postForm(app, `/accounts/${otherResident.id}/password-reset`, {}, {});
    assert.equal(reset.statusCode, 401);
    assert.deepEqual(await accountState(testApp, otherResident.id), stateBefore);
    assert.deepEqual(await sessionHashes(testApp, otherResident.id), sessionsBefore);

    // An ended session counts as no session.
    const ended = await login(app, otherResident.username, otherResident.password);
    await pool.query('DELETE FROM sessions WHERE id_hash = $1', [hashSessionToken(ended.sessionToken)]);
    const stale = await postForm(app, `/accounts/${resident.id}/password-reset`, ended.cookies, {
      _csrf: ended.csrfToken
    });
    assert.equal(stale.statusCode, 401);
  });
});
