import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import {
  AccountNotFoundError,
  UsernameTakenError,
  anyAdministratorExists,
  createAccount,
  findAccountById,
  findAccountByUsername,
  issueTemporaryPassword,
  listAccounts
} from '../../src/accounts/repository.ts';
import { TEMP_PASSWORD_TTL_MS, verifyPassword } from '../../src/auth/passwords.ts';
import { withTransaction } from '../../src/db/pool.ts';
import { createTestDatabase } from '../helpers/db.ts';

void test('createAccount stores a normalized username and temporary password metadata', async (context) => {
  const database = await createTestDatabase();
  context.after(database.close);

  const before = Date.now();
  const result = await createAccount(database.pool, {
    username: ' Mia.Muster ',
    role: 'resident'
  });
  const account = await findAccountByUsername(database.pool, 'MIA.MUSTER');
  assert.ok(account);
  assert.equal(account.username, 'mia.muster');
  assert.equal(account.role, 'resident');
  assert.equal(account.mustChangePassword, true);
  assert.equal(account.tempPasswordUsedAt, null);
  assert.notEqual(account.passwordHash, result.temporaryPassword);
  assert.match(account.passwordHash, /^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
  assert.equal(await verifyPassword(account.passwordHash, result.temporaryPassword), true);
  assert.ok(account.tempPasswordExpiresAt);
  assert.ok(
    Math.abs(account.tempPasswordExpiresAt.getTime() - before - TEMP_PASSWORD_TTL_MS) < 5000
  );
  assert.equal(result.account.id, account.id);
});

void test('createAccount refuses duplicate usernames regardless of case', async (context) => {
  const database = await createTestDatabase();
  context.after(database.close);

  await createAccount(database.pool, { username: 'mia.muster', role: 'resident' });
  await assert.rejects(
    createAccount(database.pool, { username: 'MIA.MUSTER', role: 'educator' }),
    UsernameTakenError
  );
});

void test('account lookup, role filtering, and administrator existence reflect the database', async (context) => {
  const database = await createTestDatabase();
  context.after(database.close);

  assert.equal(await anyAdministratorExists(database.pool), false);
  const administrator = await createAccount(database.pool, {
    username: 'admin.one',
    role: 'administrator'
  });
  const educator = await createAccount(database.pool, {
    username: 'educator.one',
    role: 'educator'
  });
  const resident = await createAccount(database.pool, {
    username: 'resident.one',
    role: 'resident'
  });

  assert.equal((await findAccountById(database.pool, administrator.account.id))?.username, 'admin.one');
  assert.equal(await findAccountById(database.pool, '00000000-0000-4000-8000-000000000999'), null);
  assert.deepEqual(await listAccounts(database.pool, ['resident']), [
    { id: resident.account.id, username: 'resident.one', role: 'resident', deactivatedAt: null, erasedAt: null }
  ]);
  assert.equal((await listAccounts(database.pool, ['educator']))[0]?.id, educator.account.id);
  assert.equal(await anyAdministratorExists(database.pool), true);
});

void test('issueTemporaryPassword replaces the hash and expires only the target sessions', async (context) => {
  const database = await createTestDatabase();
  context.after(database.close);

  const target = await createAccount(database.pool, {
    username: 'target.user',
    role: 'resident'
  });
  const other = await createAccount(database.pool, {
    username: 'other.user',
    role: 'resident'
  });
  await database.pool.query(
    'UPDATE users SET temp_password_used_at = now() WHERE id = $1',
    [target.account.id]
  );
  const sessionRows = [
    { userId: target.account.id, hash: randomBytes(32) },
    { userId: target.account.id, hash: randomBytes(32) },
    { userId: other.account.id, hash: randomBytes(32) }
  ];
  for (const session of sessionRows) {
    await database.pool.query(
      `INSERT INTO sessions (id_hash, user_id, csrf_token, expires_at)
       VALUES ($1, $2, $3, now() + interval '1 hour')`,
      [session.hash, session.userId, 'invented-csrf-token']
    );
  }

  const oldHash = target.account.passwordHash;
  const before = Date.now();
  const temporaryPassword = await withTransaction(database.pool, (client) =>
    issueTemporaryPassword(client, target.account.id)
  );
  const updated = await findAccountById(database.pool, target.account.id);
  assert.ok(updated);
  assert.notEqual(updated.passwordHash, oldHash);
  assert.match(updated.passwordHash, /^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
  assert.equal(await verifyPassword(updated.passwordHash, temporaryPassword), true);
  assert.equal(updated.mustChangePassword, true);
  assert.equal(updated.tempPasswordUsedAt, null);
  assert.ok(updated.tempPasswordExpiresAt);
  assert.ok(
    Math.abs(updated.tempPasswordExpiresAt.getTime() - before - TEMP_PASSWORD_TTL_MS) < 5000
  );
  const sessions = await database.pool.query<{ user_id: string }>(
    'SELECT user_id FROM sessions ORDER BY user_id'
  );
  assert.deepEqual(sessions.rows.map((row) => row.user_id), [other.account.id]);

  await assert.rejects(
    issueTemporaryPassword(database.pool, '00000000-0000-4000-8000-000000000999'),
    AccountNotFoundError
  );
});
