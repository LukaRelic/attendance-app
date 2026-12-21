import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { migrate } from '../../src/db/migrate.ts';
import { createPool } from '../../src/db/pool.ts';
import { DATABASE_ROLES } from '../../src/db/rights.ts';
import {
  createRolePool,
  createTestDatabase,
  ensureTestRoles,
  requireSuperuserUrl,
  withRole
} from '../helpers/db.ts';

const permissionDenied = { code: '42501' };

void test('migrate applies each migration once', async (context) => {
  const databaseUrl = requireSuperuserUrl();

  const schema = `t_${randomBytes(8).toString('hex')}`;
  const adminPool = createPool(databaseUrl);
  await ensureTestRoles(adminPool);
  await adminPool.query(`CREATE SCHEMA "${schema}" AUTHORIZATION ${DATABASE_ROLES.owner}`);
  const pool = createRolePool(databaseUrl, schema, DATABASE_ROLES.owner);
  context.after(async () => {
    await pool.end();
    try {
      await adminPool.query(`DROP SCHEMA "${schema}" CASCADE`);
    } finally {
      await adminPool.end();
    }
  });

  const previousVersions = [
    '0001_initial',
    '0002_login_protection',
    '0003_rooms_residents_check',
    '0004_presence_reports'
  ];
  await pool.query(`
    CREATE TABLE schema_migrations (
      version text PRIMARY KEY,
      applied_at timestamptz NOT NULL DEFAULT now()
    )
  `);
  for (const version of previousVersions) {
    const sql = await readFile(
      new URL(`../../migrations/${version}.sql`, import.meta.url),
      'utf8'
    );
    await pool.query(sql);
    await pool.query('INSERT INTO schema_migrations (version) VALUES ($1)', [version]);
  }
  await pool.query(
    `INSERT INTO users (username, role, password_hash, must_change_password)
     VALUES
       ('existing.educator', 'educator', 'invented-hash', false),
       ('existing.resident', 'resident', 'invented-hash', false)`
  );

  assert.deepEqual(await migrate(pool), [
    '0005_administration_history',
    '0006_end_absence_early',
    '0007_database_roles',
    '0008_retention_erasure'
  ]);
  assert.deepEqual(await migrate(pool), []);
  const migrations = await pool.query<{ version: string }>(
    'SELECT version FROM schema_migrations ORDER BY version'
  );
  assert.deepEqual(migrations.rows.map((row) => row.version), [
    ...previousVersions,
    '0005_administration_history',
    '0006_end_absence_early',
    '0007_database_roles',
    '0008_retention_erasure'
  ]);
  const accounts = await pool.query<{ deactivated_at: Date | null }>(
    'SELECT deactivated_at FROM users ORDER BY username'
  );
  assert.deepEqual(accounts.rows, [{ deactivated_at: null }, { deactivated_at: null }]);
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

  // The owner has every table right, so the trigger is what refuses.
  await withRole(database.superPool, DATABASE_ROLES.owner, async (owner) => {
    await assert.rejects(
      owner.query('UPDATE audit_log SET details = $1 WHERE id = $2', ['{}', auditId]),
      /audit_log is append-only/
    );
    await assert.rejects(
      owner.query('DELETE FROM audit_log WHERE id = $1', [auditId]),
      /audit_log is append-only/
    );
    await assert.rejects(owner.query('TRUNCATE audit_log'), /audit_log is append-only/);
  });
  await assert.rejects(
    database.pool.query('UPDATE audit_log SET details = $1 WHERE id = $2', ['{}', auditId]),
    permissionDenied
  );
  await assert.rejects(
    database.pool.query('DELETE FROM audit_log WHERE id = $1', [auditId]),
    permissionDenied
  );
  await assert.rejects(database.pool.query('TRUNCATE audit_log'), permissionDenied);

  // Only the purger may delete an account.
  await withRole(database.superPool, DATABASE_ROLES.purger, (purger) =>
    purger.query('DELETE FROM users WHERE id = $1', [userId]));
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

void test('presence reports enforce their constraints and are append-only', async (context) => {
  const database = await createTestDatabase();
  context.after(database.close);
  const { pool } = database;

  const room = await pool.query<{ id: string }>(
    `INSERT INTO rooms (name, position) VALUES ('Ahorn', 1) RETURNING id`
  );
  const user = await pool.query<{ id: string }>(
    `INSERT INTO users (username, role, password_hash, must_change_password)
     VALUES ('lina.beispiel', 'resident', 'invented-hash', false) RETURNING id`
  );
  const resident = await pool.query<{ id: string }>(
    `INSERT INTO residents (user_id, first_name, family_name, room_id)
     VALUES ($1, 'Lina', 'Beispiel', $2) RETURNING id`,
    [user.rows[0]!.id, room.rows[0]!.id]
  );
  const residentId = resident.rows[0]!.id;

  const insert = (state: string | null, reportedAt: string | null, id = residentId) => pool.query(
    'INSERT INTO presence_reports (resident_id, state, reported_at) VALUES ($1, $2, $3)',
    [id, state, reportedAt]
  );
  await assert.rejects(insert('present', '2027-01-14T19:00:00Z'));
  await assert.rejects(insert('absent', '2027-01-14T19:00:00Z'));
  await assert.rejects(insert('', '2027-01-14T19:00:00Z'));
  await assert.rejects(insert(null, '2027-01-14T19:00:00Z'));
  await assert.rejects(insert('left', null));
  await assert.rejects(insert('left', '2027-01-14T19:00:00Z', '00000000-0000-4000-8000-0000000000ff'));

  await insert('left', '2027-01-14T19:00:00Z');
  await insert('returned', '2027-01-14T20:00:00Z');
  const before = await pool.query('SELECT * FROM presence_reports ORDER BY id');
  assert.equal(before.rowCount, 2);

  await withRole(database.superPool, DATABASE_ROLES.owner, async (owner) => {
    await assert.rejects(owner.query(`UPDATE presence_reports SET state = 'returned'`), /append-only/);
    await assert.rejects(owner.query('DELETE FROM presence_reports'), /append-only/);
    await assert.rejects(owner.query('TRUNCATE presence_reports'), /append-only/);
  });
  await assert.rejects(pool.query(`UPDATE presence_reports SET state = 'returned'`), permissionDenied);
  await assert.rejects(pool.query('DELETE FROM presence_reports'), permissionDenied);
  await assert.rejects(pool.query('TRUNCATE presence_reports'), permissionDenied);

  const after = await pool.query('SELECT * FROM presence_reports ORDER BY id');
  assert.deepEqual(after.rows, before.rows);
});
