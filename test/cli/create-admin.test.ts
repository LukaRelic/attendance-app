import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { createTestDatabase } from '../helpers/db.ts';

const commandPath = fileURLToPath(new URL('../../src/cli/create-admin.ts', import.meta.url));

void test('create-admin refuses piped output without printing a password or creating an account', async (context) => {
  const database = await createTestDatabase();
  context.after(database.close);

  const result = spawnSync(process.execPath, [commandPath, 'admin.piped'], {
    encoding: 'utf8',
    env: { ...process.env, DATABASE_URL: database.connectionString }
  });

  assert.equal(result.status, 1);
  assert.match(result.stderr, /interaktiven Terminal/);
  assert.equal(result.stdout, '');
  assert.doesNotMatch(result.stdout + result.stderr, /[a-z]{6}-[a-z]{6}-[a-z]{6}/);
  const accounts = await database.pool.query('SELECT id FROM users');
  assert.equal(accounts.rowCount, 0);
});

void test('create-admin exits with status 2 for wrong argument counts and invalid usernames', () => {
  for (const args of [[], ['one', 'two'], ['a b']]) {
    const result = spawnSync(process.execPath, [commandPath, ...args], {
      encoding: 'utf8',
      env: { ...process.env, DATABASE_URL: 'postgres://invalid.invalid/unused' }
    });
    assert.equal(result.status, 2);
    assert.notEqual(result.stderr, '');
    assert.equal(result.stdout, '');
  }
});
