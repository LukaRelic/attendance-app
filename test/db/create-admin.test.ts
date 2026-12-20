import assert from 'node:assert/strict';
import test from 'node:test';
import { createAccount } from '../../src/accounts/repository.ts';
import { verifyPassword } from '../../src/auth/passwords.ts';
import { bootstrapAdministrator } from '../../src/cli/create-admin.ts';
import { createTestDatabase } from '../helpers/db.ts';

void test('bootstrapAdministrator creates one audited administrator with a temporary password', async (context) => {
  const database = await createTestDatabase();
  context.after(database.close);

  const result = await bootstrapAdministrator(database.pool, ' Admin.One ');
  assert.equal(result.ok, true);
  if (!result.ok) return;

  const account = await database.pool.query<{
    id: string;
    username: string;
    role: string;
    password_hash: string;
    must_change_password: boolean;
    temp_password_expires_at: Date | null;
    temp_password_used_at: Date | null;
  }>('SELECT * FROM users');
  assert.equal(account.rowCount, 1);
  const administrator = account.rows[0];
  assert.ok(administrator);
  assert.equal(administrator.username, 'admin.one');
  assert.equal(administrator.role, 'administrator');
  assert.equal(administrator.must_change_password, true);
  assert.equal(administrator.temp_password_used_at, null);
  assert.ok(administrator.temp_password_expires_at);
  assert.notEqual(administrator.password_hash, result.temporaryPassword);
  assert.equal(await verifyPassword(administrator.password_hash, result.temporaryPassword), true);

  const audit = await database.pool.query<{
    action: string;
    actor_user_id: string | null;
    actor_label: string | null;
    target_user_id: string | null;
    details: Record<string, unknown>;
  }>('SELECT action, actor_user_id, actor_label, target_user_id, details FROM audit_log');
  assert.equal(audit.rowCount, 1);
  assert.deepEqual(audit.rows[0], {
    action: 'account.bootstrapped',
    actor_user_id: null,
    actor_label: 'cli:create-admin',
    target_user_id: administrator.id,
    details: {}
  });
  assert.ok(!JSON.stringify([account.rows, audit.rows]).includes(result.temporaryPassword));
});

void test('bootstrapAdministrator refuses when an administrator has never logged in', async (context) => {
  const database = await createTestDatabase();
  context.after(database.close);

  await createAccount(database.pool, { username: 'admin.existing', role: 'administrator' });
  const result = await bootstrapAdministrator(database.pool, 'admin.another');

  assert.deepEqual(result, { ok: false, reason: 'administrator_exists' });
  const accounts = await database.pool.query("SELECT id FROM users WHERE role = 'administrator'");
  assert.equal(accounts.rowCount, 1);
});

void test('concurrent bootstrapAdministrator calls create exactly one administrator', async (context) => {
  const database = await createTestDatabase();
  context.after(database.close);

  const results = await Promise.all([
    bootstrapAdministrator(database.pool, 'admin.first'),
    bootstrapAdministrator(database.pool, 'admin.second')
  ]);
  assert.equal(results.filter((result) => result.ok).length, 1);
  assert.deepEqual(
    results.filter((result) => !result.ok),
    [{ ok: false, reason: 'administrator_exists' }]
  );
  const accounts = await database.pool.query("SELECT id FROM users WHERE role = 'administrator'");
  const audit = await database.pool.query(
    "SELECT id FROM audit_log WHERE action = 'account.bootstrapped'"
  );
  assert.equal(accounts.rowCount, 1);
  assert.equal(audit.rowCount, 1);
});
