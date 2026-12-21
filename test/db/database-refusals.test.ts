import assert from 'node:assert/strict';
import test from 'node:test';
import type { Pool } from 'pg';
import { DATABASE_ROLES, PROTECTED_TABLES } from '../../src/db/rights.ts';
import { createRoom } from '../../src/rooms/repository.ts';
import { createTestDatabase, withRole } from '../helpers/db.ts';
import type { TestDatabase } from '../helpers/db.ts';
import { createTestResident } from '../helpers/facility.ts';

const permissionDenied = { code: '42501' };
/** Raised by the delete triggers (RAISE EXCEPTION). */
const triggerRefusal = (table: string) => (error: unknown) => {
  assert.equal((error as { code?: string }).code, 'P0001');
  assert.match(
    (error as Error).message,
    new RegExp(`^${table} (is append-only|can not be deleted|is protected)$`)
  );
  return true;
};

/** One row in each protected table. */
async function seed(pool: Pool): Promise<void> {
  const room = await createRoom(pool, { name: 'Ahorn', position: 1 });
  const resident = await createTestResident(pool, { roomId: room.id, username: 'lina.beispiel' });
  const educator = await pool.query<{ id: string }>(
    `INSERT INTO users (username, role, password_hash, must_change_password)
     VALUES ('erik.betreuer', 'educator', 'invented-hash', false) RETURNING id`
  );
  const educatorId = educator.rows[0]!.id;
  await pool.query(
    `INSERT INTO attendance_marks (check_date, resident_id, state, version, marked_by, marked_at)
     VALUES ('2027-01-14', $1, 'present', 1, $2, '2027-01-14T20:00:00Z')`,
    [resident.id, educatorId]
  );
  await pool.query(
    `INSERT INTO attendance_corrections
      (check_date, resident_id, from_state, to_state, reason, previous_marked_by, corrected_by, corrected_at)
     VALUES ('2027-01-14', $1, 'absent', 'present', 'mistap', $2, $2, '2027-01-14T20:05:00Z')`,
    [resident.id, educatorId]
  );
  await pool.query(
    `INSERT INTO presence_reports (resident_id, state, reported_at)
     VALUES ($1, 'left', '2027-01-14T19:00:00Z')`,
    [resident.id]
  );
  await pool.query(
    `INSERT INTO excused_absences (resident_id, first_date, last_date, created_by, created_at)
     VALUES ($1, '2027-01-15', '2027-01-17', $2, '2027-01-14T20:00:00Z')`,
    [resident.id, educatorId]
  );
  await pool.query(
    `INSERT INTO audit_log (action, actor_user_id, target_user_id) VALUES ('account.created', $1, $2)`,
    [educatorId, resident.userId]
  );
}

/** The rows of every protected table, read as superuser. */
async function snapshot(database: TestDatabase): Promise<Record<string, string[]>> {
  const result: Record<string, string[]> = {};
  for (const table of PROTECTED_TABLES) {
    const rows = await database.superPool.query<{ row: string }>(
      `SELECT t::text AS row FROM ${table} t ORDER BY 1`
    );
    result[table] = rows.rows.map((entry) => entry.row);
  }
  return result;
}

async function allTables(database: TestDatabase): Promise<{ name: string; firstColumn: string }[]> {
  const result = await database.superPool.query<{ name: string; first_column: string }>(
    `SELECT c.relname AS name,
            (SELECT attname FROM pg_attribute WHERE attrelid = c.oid AND attnum > 0
               AND NOT attisdropped AND attidentity = '' AND attgenerated = ''
               ORDER BY attnum LIMIT 1) AS first_column
     FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = $1 AND c.relkind IN ('r', 'p') ORDER BY c.relname`,
    [database.schema]
  );
  return result.rows.map((row) => ({ name: row.name, firstColumn: row.first_column }));
}

void test('attendance_app cannot delete, truncate, disable triggers on or rewrite protected tables', async (context) => {
  const database = await createTestDatabase();
  context.after(database.close);
  const { pool } = database;
  await seed(pool);
  const before = await snapshot(database);
  for (const table of PROTECTED_TABLES) assert.ok((before[table]?.length ?? 0) > 0, table);

  for (const table of PROTECTED_TABLES) {
    await assert.rejects(pool.query(`DELETE FROM ${table}`), permissionDenied, `DELETE ${table}`);
    await assert.rejects(pool.query(`TRUNCATE ${table}`), permissionDenied, `TRUNCATE ${table}`);
    await assert.rejects(
      pool.query(`ALTER TABLE ${table} DISABLE TRIGGER ALL`),
      permissionDenied,
      `DISABLE TRIGGER ${table}`
    );
  }
  await assert.rejects(pool.query(`UPDATE audit_log SET details = '{"x": 1}'`), permissionDenied);
  await assert.rejects(pool.query(`UPDATE presence_reports SET state = 'returned'`), permissionDenied);
  await assert.rejects(pool.query(`UPDATE attendance_corrections SET reason = 'other'`), permissionDenied);
  await assert.rejects(
    pool.query(`UPDATE excused_absences SET first_date = '2027-01-16'`),
    permissionDenied
  );
  await assert.rejects(pool.query('CREATE TABLE app_table (id integer)'), permissionDenied);

  assert.deepEqual(await snapshot(database), before);
  const created = await database.superPool.query<{ found: string | null }>(
    `SELECT to_regclass('app_table')::text AS found`
  );
  assert.equal(created.rows[0]?.found, null);
});

void test('attendance_retention gets a permission error for every statement on every table', async (context) => {
  const database = await createTestDatabase();
  context.after(database.close);
  await seed(database.pool);
  const before = await snapshot(database);
  const tables = await allTables(database);
  assert.ok(tables.length >= 12);

  for (const { name, firstColumn } of tables) {
    const { retentionPool } = database;
    await assert.rejects(retentionPool.query(`SELECT * FROM ${name}`), permissionDenied, `SELECT ${name}`);
    await assert.rejects(retentionPool.query(`INSERT INTO ${name} DEFAULT VALUES`), permissionDenied, `INSERT ${name}`);
    await assert.rejects(
      retentionPool.query(`UPDATE ${name} SET ${firstColumn} = ${firstColumn}`),
      permissionDenied,
      `UPDATE ${name}`
    );
    await assert.rejects(retentionPool.query(`DELETE FROM ${name}`), permissionDenied, `DELETE ${name}`);
  }
  assert.deepEqual(await snapshot(database), before);
});

void test('the triggers refuse the owner deleting from protected tables and let the purger delete', async (context) => {
  const database = await createTestDatabase();
  context.after(database.close);
  await seed(database.pool);
  const before = await snapshot(database);

  await withRole(database.superPool, DATABASE_ROLES.owner, async (owner) => {
    for (const table of PROTECTED_TABLES) {
      await assert.rejects(owner.query(`DELETE FROM ${table}`), triggerRefusal(table), `DELETE ${table}`);
      // residents and users are referenced by foreign keys, which stop TRUNCATE before the trigger.
      await assert.rejects(
        owner.query(`TRUNCATE ${table}`),
        table === 'residents' || table === 'users' ? { code: '0A000' } : triggerRefusal(table),
        `TRUNCATE ${table}`
      );
    }
  });
  assert.deepEqual(await snapshot(database), before);

  // PROTECTED_TABLES lists referencing tables before the ones they reference.
  await withRole(database.superPool, DATABASE_ROLES.purger, async (purger) => {
    for (const table of PROTECTED_TABLES) {
      const result = await purger.query(`DELETE FROM ${table}`);
      assert.equal(result.rowCount, before[table]?.length, table);
    }
  });
  const after = await snapshot(database);
  for (const table of PROTECTED_TABLES) assert.deepEqual(after[table], [], table);
});
