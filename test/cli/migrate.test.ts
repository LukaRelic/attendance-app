import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { migrationFailureMessage } from '../../src/cli/migrate.ts';
import { MissingRolesError } from '../../src/db/migrate.ts';
import { createPool } from '../../src/db/pool.ts';
import { DATABASE_ROLES } from '../../src/db/rights.ts';
import { ensureTestRoles, requireSuperuserUrl, roleConnectionString } from '../helpers/db.ts';

const commandPath = fileURLToPath(new URL('../../src/cli/migrate.ts', import.meta.url));

async function emptySchema(context: TestContext): Promise<string> {
  const adminPool = createPool(requireSuperuserUrl());
  await ensureTestRoles(adminPool);
  const schema = `t_${randomBytes(8).toString('hex')}`;
  await adminPool.query(`CREATE SCHEMA "${schema}" AUTHORIZATION ${DATABASE_ROLES.owner}`);
  context.after(async () => {
    try {
      await adminPool.query(`DROP SCHEMA "${schema}" CASCADE`);
    } finally {
      await adminPool.end();
    }
  });
  return schema;
}

function run(env: Record<string, string>) {
  const base = { ...process.env };
  delete base.DATABASE_URL;
  delete base.MIGRATION_DATABASE_URL;
  return spawnSync(process.execPath, [commandPath], { encoding: 'utf8', env: { ...base, ...env } });
}

void test('migrate as a user other than the owner names the role and npm run db:roles and exits 1', async (context) => {
  const schema = await emptySchema(context);
  const superuserUrl = requireSuperuserUrl();
  const url = new URL(superuserUrl);
  url.searchParams.set('options', `-c search_path=${schema}`);

  const result = run({ MIGRATION_DATABASE_URL: url.toString() });
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, new RegExp(DATABASE_ROLES.owner));
  assert.match(result.stderr, /npm run db:roles/);
  assert.equal(result.stderr.includes(url.host), false);
  assert.equal(result.stderr.includes(schema), false);

  const adminPool = createPool(superuserUrl);
  try {
    const table = await adminPool.query<{ found: string | null }>(
      'SELECT to_regclass($1)::text AS found', [`"${schema}".schema_migrations`]
    );
    assert.equal(table.rows[0]?.found, null);
  } finally {
    await adminPool.end();
  }
});

void test('migrate reads MIGRATION_DATABASE_URL, not DATABASE_URL', async (context) => {
  const schema = await emptySchema(context);
  const ownerUrl = roleConnectionString(requireSuperuserUrl(), schema, DATABASE_ROLES.owner);

  const missing = run({ DATABASE_URL: ownerUrl });
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /MIGRATION_DATABASE_URL is required/);

  const applied = run({ MIGRATION_DATABASE_URL: ownerUrl, DATABASE_URL: 'postgres://invalid.invalid/unused' });
  assert.equal(applied.status, 0, applied.stderr);
  assert.match(applied.stdout, /0007_database_roles/);
});

void test('the message for missing roles names them and npm run db:roles', () => {
  const message = migrationFailureMessage(new MissingRolesError([DATABASE_ROLES.purger]));
  assert.match(message, /attendance_purger/);
  assert.match(message, /npm run db:roles/);
  assert.equal(migrationFailureMessage(new Error('postgres://anna:geheim@db.invalid')), 'Database migration failed');
});
