import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { recoverAdministrator } from '../../src/cli/recover-admin.ts';
import { buildTestApp, createUser, get, login } from '../helpers/app.ts';

void test('recover-admin gives an administrator a new temporary password', async (t) => {
  const testApp = await buildTestApp();
  t.after(() => testApp.close());
  const admin = await createUser(testApp.pool, { username: 'ada.admin', role: 'administrator' });
  const educator = await createUser(testApp.pool, { username: 'egon.educator', role: 'educator' });
  const old = await login(testApp.app, admin.username, admin.password);

  assert.deepEqual(await recoverAdministrator(testApp.pool, educator.username), { ok: false, reason: 'not_an_administrator' });
  assert.deepEqual(await recoverAdministrator(testApp.pool, 'niemand.hier'), { ok: false, reason: 'not_an_administrator' });
  const result = await recoverAdministrator(testApp.pool, admin.username);
  assert.ok(result.ok);

  assert.equal((await get(testApp.app, '/', old.cookies)).headers.location, '/login');
  await assert.rejects(login(testApp.app, admin.username, admin.password));
  assert.equal((await login(testApp.app, admin.username, result.temporaryPassword)).location, '/password');

  const entries = await testApp.pool.query(
    `SELECT actor_user_id, actor_label, target_user_id, details FROM audit_log WHERE action = 'password.reset'`
  );
  assert.deepEqual(entries.rows, [{
    actor_user_id: null, actor_label: 'cli:recover-admin', target_user_id: admin.id, details: { targetRole: 'administrator' }
  }]);
});

void test('recover-admin refuses a deactivated administrator and changes nothing', async (t) => {
  const testApp = await buildTestApp();
  t.after(() => testApp.close());
  const { pool } = testApp;
  const admin = await createUser(pool, { username: 'ada.admin', role: 'administrator' });
  await pool.query('UPDATE users SET deactivated_at = now() WHERE id = $1', [admin.id]);
  const read = async () => (await pool.query<Record<string, unknown>>('SELECT * FROM users')).rows;
  const before = await read();

  assert.deepEqual(await recoverAdministrator(pool, admin.username), { ok: false, reason: 'deactivated' });
  assert.deepEqual(await read(), before);
  assert.equal((await pool.query("SELECT 1 FROM audit_log WHERE action = 'password.reset'")).rowCount, 0);
});

void test('recover-admin refuses piped output', () => {
  const command = fileURLToPath(new URL('../../src/cli/recover-admin.ts', import.meta.url));
  const result = spawnSync(process.execPath, [command, 'ada.admin'], {
    encoding: 'utf8', env: { ...process.env, DATABASE_URL: 'postgres://invalid.invalid/unused' }
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /interaktiven Terminal/);
  assert.equal(result.stdout, '');
});
