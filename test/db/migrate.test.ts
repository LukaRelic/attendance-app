import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import { Pool } from 'pg';
import { migrate } from '../../src/db/migrate.ts';
import { createPool } from '../../src/db/pool.ts';
import { createTestDatabase } from '../helpers/db.ts';

void test('migrate applies each migration once', async (context) => {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error('DATABASE_URL is required for database tests');

  const schema = `t_${randomBytes(8).toString('hex')}`;
  const adminPool = createPool(databaseUrl);
  await adminPool.query(`CREATE SCHEMA "${schema}"`);
  const pool = new Pool({
    connectionString: databaseUrl,
    options: `-c search_path=${schema}`
  });
  context.after(async () => {
    await pool.end();
    try {
      await adminPool.query(`DROP SCHEMA "${schema}" CASCADE`);
    } finally {
      await adminPool.end();
    }
  });

  assert.deepEqual(await migrate(pool), ['0001_initial', '0002_login_protection']);
  assert.deepEqual(await migrate(pool), []);
  const migrations = await pool.query<{ version: string }>(
    'SELECT version FROM schema_migrations ORDER BY version'
  );
  assert.deepEqual(migrations.rows.map((row) => row.version), ['0001_initial', '0002_login_protection']);
});

void test('initial schema enforces checks and an append-only audit log', async (context) => {
  const database = await createTestDatabase();
  context.after(database.close);

  await assert.rejects(
    database.pool.query(
      `INSERT INTO audit_log (action) VALUES ('unknown.action')`
    )
  );
  await assert.rejects(
    database.pool.query(
      `INSERT INTO users (username, role, password_hash, must_change_password)
       VALUES ('valid.user', 'unknown', 'invented-hash', false)`
    )
  );
  await assert.rejects(
    database.pool.query(
      `INSERT INTO users (username, role, password_hash, must_change_password)
       VALUES ('Invalid User', 'resident', 'invented-hash', false)`
    )
  );

  const user = await database.pool.query<{ id: string }>(
    `INSERT INTO users (username, role, password_hash, must_change_password)
     VALUES ('invented.user', 'resident', 'invented-hash', false)
     RETURNING id`
  );
  const userId = user.rows[0]?.id;
  assert.ok(userId);
  const audit = await database.pool.query<{ id: string; target_user_id: string }>(
    `INSERT INTO audit_log (action, target_user_id)
     VALUES ('account.created', $1)
     RETURNING id, target_user_id`,
    [userId]
  );
  const auditId = audit.rows[0]?.id;
  assert.ok(auditId);

  await assert.rejects(
    database.pool.query('UPDATE audit_log SET details = $1 WHERE id = $2', ['{}', auditId])
  );
  await assert.rejects(database.pool.query('DELETE FROM audit_log WHERE id = $1', [auditId]));
  await assert.rejects(database.pool.query('TRUNCATE audit_log'));

  await database.pool.query('DELETE FROM users WHERE id = $1', [userId]);
  const survivingAudit = await database.pool.query<{ id: string; target_user_id: string }>(
    'SELECT id, target_user_id FROM audit_log WHERE id = $1',
    [auditId]
  );
  assert.deepEqual(survivingAudit.rows, [{ id: auditId, target_user_id: userId }]);
});
