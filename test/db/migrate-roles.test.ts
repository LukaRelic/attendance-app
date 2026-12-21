import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { Pool } from 'pg';
import { migrate, MissingRolesError, WrongMigrationUserError } from '../../src/db/migrate.ts';
import { createPool } from '../../src/db/pool.ts';
import { DATABASE_ROLES } from '../../src/db/rights.ts';
import { ensureTestRoles, requireSuperuserUrl } from '../helpers/db.ts';

/** An empty schema and a superuser pool on it, without SET ROLE. */
async function emptySchema(context: TestContext): Promise<{ pool: Pool; adminPool: Pool }> {
  const databaseUrl = requireSuperuserUrl();
  const schema = `t_${randomBytes(8).toString('hex')}`;
  const adminPool = createPool(databaseUrl);
  await ensureTestRoles(adminPool);
  await adminPool.query(`CREATE SCHEMA "${schema}" AUTHORIZATION ${DATABASE_ROLES.owner}`);
  const pool = new Pool({ connectionString: databaseUrl, options: `-c search_path=${schema}` });
  context.after(async () => {
    await pool.end();
    try {
      await adminPool.query(`DROP SCHEMA "${schema}" CASCADE`);
    } finally {
      await adminPool.end();
    }
  });
  return { pool, adminPool };
}

async function schemaMigrationsExists(pool: Pool): Promise<boolean> {
  const result = await pool.query<{ found: string | null }>(
    `SELECT to_regclass('schema_migrations')::text AS found`
  );
  return result.rows[0]?.found !== null;
}

void test('missing roles stop migrate before schema_migrations exists and are named', async (context) => {
  const { pool } = await emptySchema(context);
  const suffix = randomBytes(6).toString('hex');
  const roles = {
    owner: DATABASE_ROLES.owner,
    app: `t_missing_app_${suffix}`,
    retention: DATABASE_ROLES.retention,
    purger: `t_missing_purger_${suffix}`
  };

  await assert.rejects(migrate(pool, { roles }), (error: unknown) => {
    assert.ok(error instanceof MissingRolesError);
    assert.deepEqual(error.missing, [roles.app, roles.purger]);
    return true;
  });
  assert.equal(await schemaMigrationsExists(pool), false);
});

void test('a superuser without SET ROLE may not migrate', async (context) => {
  const { pool } = await emptySchema(context);

  await assert.rejects(migrate(pool), (error: unknown) => {
    assert.ok(error instanceof WrongMigrationUserError);
    assert.equal(error.expected, DATABASE_ROLES.owner);
    return true;
  });
  assert.equal(await schemaMigrationsExists(pool), false);
});
