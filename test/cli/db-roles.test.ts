import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { createPool } from '../../src/db/pool.ts';
import { DATABASE_ROLES } from '../../src/db/rights.ts';
import { ensureTestRoles, requireSuperuserUrl } from '../helpers/db.ts';

const commandPath = fileURLToPath(new URL('../../src/cli/db-roles.ts', import.meta.url));

function run(args: string[]) {
  return spawnSync(process.execPath, [commandPath, ...args], { encoding: 'utf8', env: { ...process.env } });
}

void test('db:roles hands the public schema of a new database to the owner and reports existing roles', async (context) => {
  const superuserUrl = requireSuperuserUrl();
  const adminPool = createPool(superuserUrl);
  // The roles are cluster-wide and other test files use them. Creating them here
  // first means the command finds all four and prints no password.
  await ensureTestRoles(adminPool);
  const databaseName = `t_db_${randomBytes(8).toString('hex')}`;
  await adminPool.query(`CREATE DATABASE "${databaseName}"`);
  const databaseUrl = new URL(superuserUrl);
  databaseUrl.pathname = `/${databaseName}`;
  databaseUrl.searchParams.delete('options');
  const temporaryPool = createPool(databaseUrl.toString());
  context.after(async () => {
    await temporaryPool.end();
    try {
      await adminPool.query(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
    } finally {
      await adminPool.end();
    }
  });

  const result = run([databaseUrl.toString()]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, '');
  const lines = result.stdout.trim().split('\n');
  assert.deepEqual(lines, Object.values(DATABASE_ROLES).map(
    (role) => `Rolle ${role} existiert bereits und wurde nicht geändert.`
  ));
  assert.doesNotMatch(result.stdout, /Passwort/);
  assert.equal(result.stdout.includes(databaseUrl.host), false);
  assert.equal(result.stdout.includes(databaseName), false);

  const schema = await temporaryPool.query<{ owner: string; app_can_create: boolean; public_can_create: boolean }>(
    `SELECT nspowner::regrole::text AS owner,
            has_schema_privilege($1, 'public', 'CREATE') AS app_can_create,
            EXISTS (SELECT 1 FROM aclexplode(nspacl) WHERE grantee = 0 AND privilege_type = 'CREATE')
              AS public_can_create
     FROM pg_namespace WHERE nspname = 'public'`,
    [DATABASE_ROLES.app]
  );
  assert.deepEqual(schema.rows[0], {
    owner: DATABASE_ROLES.owner,
    app_can_create: false,
    public_can_create: false
  });
});

void test('db:roles exits 1 for a missing or invalid argument without printing it', () => {
  const secret = `geheim${randomBytes(4).toString('hex')}`;
  const cases = [
    [],
    [`postgres://anna:${secret}@db.invalid/attendance`, 'extra'],
    [`mysql://anna:${secret}@db.invalid/attendance`],
    [`kein-url-${secret}`],
    [`${secret}://`]
  ];
  for (const args of cases) {
    const result = run(args);
    assert.equal(result.status, 1, JSON.stringify(result.status));
    assert.match(result.stderr, /npm run db:roles/);
    assert.equal(result.stdout, '');
    assert.equal((result.stdout + result.stderr).includes(secret), false);
    assert.equal((result.stdout + result.stderr).includes('db.invalid'), false);
  }
});

void test('db:roles prints only the error code when the database is unreachable', () => {
  const secret = `geheim${randomBytes(4).toString('hex')}`;
  const result = run([`postgres://anna:${secret}@127.0.0.1:1/attendance`]);
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /Der Befehl ist fehlgeschlagen/);
  assert.equal(result.stderr.includes(secret), false);
  assert.equal(result.stderr.includes('127.0.0.1'), false);
});
