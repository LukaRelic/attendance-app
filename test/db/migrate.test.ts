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

  assert.deepEqual(await migrate(pool), [
    '0001_initial',
    '0002_login_protection',
    '0003_rooms_residents_check'
  ]);
  assert.deepEqual(await migrate(pool), []);
  const migrations = await pool.query<{ version: string }>(
    'SELECT version FROM schema_migrations ORDER BY version'
  );
  assert.deepEqual(migrations.rows.map((row) => row.version), [
    '0001_initial',
    '0002_login_protection',
    '0003_rooms_residents_check'
  ]);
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

void test('rooms, residents, and marks enforce their database constraints', async (context) => {
  const database = await createTestDatabase();
  context.after(database.close);

  const room = await database.pool.query<{ id: string }>(
    `INSERT INTO rooms (name, position) VALUES ('Zimmer Eins', 1) RETURNING id`
  );
  const roomId = room.rows[0]?.id;
  assert.ok(roomId);

  await assert.rejects(
    database.pool.query(`INSERT INTO rooms (name, position) VALUES ('Zimmer Eins', 2)`)
  );
  await assert.rejects(
    database.pool.query(`INSERT INTO rooms (name, position) VALUES ('Zimmer Zwei', 1)`)
  );
  await assert.rejects(
    database.pool.query(`INSERT INTO rooms (name, position) VALUES ('Position Null', 0)`)
  );
  await assert.rejects(
    database.pool.query(`INSERT INTO rooms (name, position) VALUES ('Position Hoch', 10000)`)
  );
  await assert.rejects(
    database.pool.query(`INSERT INTO rooms (name, position) VALUES ($1, 3)`, ['x'.repeat(61)])
  );

  const insertUser = async (username: string, role: 'resident' | 'educator') => {
    const result = await database.pool.query<{ id: string }>(
      `INSERT INTO users (username, role, password_hash, must_change_password)
       VALUES ($1, $2, 'invented-hash', false) RETURNING id`,
      [username, role]
    );
    return result.rows[0]!.id;
  };
  const residentUserId = await insertUser('resident.one', 'resident');
  const educatorUserId = await insertUser('educator.one', 'educator');
  const resident = await database.pool.query<{ id: string }>(
    `INSERT INTO residents (user_id, first_name, family_name, room_id)
     VALUES ($1, 'Lina', 'Beispiel', $2) RETURNING id`,
    [residentUserId, roomId]
  );
  const residentId = resident.rows[0]?.id;
  assert.ok(residentId);

  await assert.rejects(
    database.pool.query(
      `INSERT INTO residents (user_id, first_name, family_name, room_id)
       VALUES ($1, 'Timo', 'Muster', $2)`,
      [educatorUserId, roomId]
    )
  );
  await assert.rejects(
    database.pool.query(
      `INSERT INTO residents (user_id, first_name, family_name, room_id)
       VALUES ($1, 'Aris', 'Probestein', $2)`,
      [residentUserId, roomId]
    )
  );

  const mark = async (state: string, version: number) => database.pool.query(
    `INSERT INTO attendance_marks
      (check_date, resident_id, state, version, marked_by, marked_at)
     VALUES ('2027-01-14', $1, $2, $3, $4, now())`,
    [residentId, state, version, educatorUserId]
  );
  await assert.rejects(mark('unchecked', 1));
  await assert.rejects(mark('present', 0));
});
