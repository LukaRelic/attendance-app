import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { DATABASE_ROLES, PROTECTED_TABLES } from '../../src/db/rights.ts';
import { checkAppPrivileges } from '../../src/db/startup-check.ts';
import { createTestDatabase, requireSuperuserUrl, roleConnectionString, withRole } from '../helpers/db.ts';

const serverPath = fileURLToPath(new URL('../../src/server.ts', import.meta.url));

void test('the owner role owns tables and may delete from every protected table', async (context) => {
  const database = await createTestDatabase();
  context.after(database.close);

  const problems = await withRole(database.superPool, DATABASE_ROLES.owner, (owner) => checkAppPrivileges(owner));
  assert.deepEqual(problems, [
    { kind: 'owns_tables' },
    ...[...PROTECTED_TABLES].sort().map((table) => ({ kind: 'can_delete', table }))
  ]);
});

void test('a role granted DELETE on residents gets can_delete for it', async (context) => {
  const database = await createTestDatabase();
  const role = `t_deleter_${randomBytes(6).toString('hex')}`;
  context.after(async () => {
    try {
      await database.superPool.query(`DROP OWNED BY "${role}"`);
      await database.superPool.query(`DROP ROLE "${role}"`);
    } finally {
      await database.close();
    }
  });
  await database.superPool.query(`CREATE ROLE "${role}" NOLOGIN`);
  await database.superPool.query(`GRANT USAGE ON SCHEMA "${database.schema}" TO "${role}"`);
  await database.superPool.query(`GRANT SELECT, DELETE ON residents TO "${role}"`);

  const problems = await withRole(database.superPool, role, (client) => checkAppPrivileges(client));
  assert.deepEqual(problems, [{ kind: 'can_delete', table: 'residents' }]);
});

void test('attendance_app has no privilege problem', async (context) => {
  const database = await createTestDatabase();
  context.after(database.close);

  assert.deepEqual(await checkAppPrivileges(database.pool), []);
});

void test('the server refuses to start in production as the owner, without printing the URL', async (context) => {
  const database = await createTestDatabase();
  context.after(database.close);
  const superuserUrl = requireSuperuserUrl();
  const ownerUrl = roleConnectionString(superuserUrl, database.schema, DATABASE_ROLES.owner);

  const result = spawnSync(process.execPath, [serverPath], {
    encoding: 'utf8',
    timeout: 30_000,
    env: {
      ...process.env,
      DATABASE_URL: ownerUrl,
      NODE_ENV: 'production',
      PUBLIC_ORIGIN: 'http://localhost:3000',
      HOST: '127.0.0.1',
      PORT: '3999'
    }
  });
  const output = result.stdout + result.stderr;
  assert.equal(result.status, 1, output);
  assert.match(output, /owns tables/);
  assert.match(output, /may delete from residents/);
  assert.equal(output.includes(ownerUrl), false);
  assert.equal(output.includes(superuserUrl), false);
  assert.equal(output.includes(database.schema), false);
  // Nothing but the refusals: no host, user or password of the URL.
  for (const line of output.trim().split('\n')) {
    assert.match(
      line,
      /^Refusing to start: the database user (owns tables|may delete from [a-z_]+)\. Use attendance_app for DATABASE_URL\.$/
    );
  }
  assert.doesNotMatch(output, /postgres(ql)?:\/\//);
});
