import assert from 'node:assert/strict';
import test from 'node:test';
import type { Pool } from 'pg';
import { findActiveResidentById } from '../../src/residents/repository.ts';
import { createRoom } from '../../src/rooms/repository.ts';
import { DATABASE_ROLES } from '../../src/db/rights.ts';
import { createTestDatabase, withRole } from '../helpers/db.ts';
import { createTestResident } from '../helpers/facility.ts';

const permissionDenied = { code: '42501' };

interface AbsenceRow {
  id: string;
  resident_id: string;
  first_date: string;
  last_date: string;
  created_by: string;
  created_at: Date;
  cancelled_by: string | null;
  cancelled_at: Date | null;
}

async function createEducator(pool: Pool, username: string): Promise<string> {
  const result = await pool.query<{ id: string }>(
    `INSERT INTO users (username, role, password_hash, must_change_password)
     VALUES ($1, 'educator', 'invented-hash', false) RETURNING id`,
    [username]
  );
  return result.rows[0]!.id;
}

void test('resident accounts keep their role while educators can change between staff roles', async (context) => {
  const database = await createTestDatabase();
  context.after(database.close);
  const room = await createRoom(database.pool, { name: 'Ahorn', position: 1 });
  const resident = await createTestResident(database.pool, { roomId: room.id });
  const educatorId = await createEducator(database.pool, 'educator.one');

  await assert.rejects(
    database.pool.query(
      "UPDATE users SET role = 'educator' WHERE id = $1",
      [resident.userId]
    ),
    /accounts of resident records must keep the resident role/
  );
  const residentAccount = await database.pool.query<{ role: string }>(
    'SELECT role FROM users WHERE id = $1',
    [resident.userId]
  );
  assert.equal(residentAccount.rows[0]?.role, 'resident');

  await database.pool.query(
    "UPDATE users SET role = 'administrator' WHERE id = $1",
    [educatorId]
  );
  await database.pool.query(
    "UPDATE users SET role = 'educator' WHERE id = $1",
    [educatorId]
  );
  const educator = await database.pool.query<{ role: string }>(
    'SELECT role FROM users WHERE id = $1',
    [educatorId]
  );
  assert.equal(educator.rows[0]?.role, 'educator');
});

void test('attendance corrections validate their fields and are append-only', async (context) => {
  const database = await createTestDatabase();
  context.after(database.close);
  const { pool } = database;
  const room = await createRoom(pool, { name: 'Ahorn', position: 1 });
  const resident = await createTestResident(pool, { roomId: room.id });
  const educatorId = await createEducator(pool, 'educator.one');

  const insert = (fromState: string, toState: string, reason: string) => pool.query(
    `INSERT INTO attendance_corrections
      (check_date, resident_id, from_state, to_state, reason,
       previous_marked_by, corrected_by, corrected_at)
     VALUES ('2027-01-14', $1, $2, $3, $4, $5, $5, '2027-01-14T20:00:00Z')`,
    [resident.id, fromState, toState, reason, educatorId]
  );
  await assert.rejects(insert('present', 'present', 'mistap'));
  await assert.rejects(insert('absent', 'outside', 'mistap'));
  await assert.rejects(insert('absent', 'present', 'unknown'));
  const invalidRows = await pool.query('SELECT id FROM attendance_corrections');
  assert.equal(invalidRows.rowCount, 0);

  await insert('absent', 'present', 'returned_later');
  const before = await pool.query('SELECT * FROM attendance_corrections ORDER BY id');
  assert.equal(before.rowCount, 1);
  // The owner has every table right, so the trigger is what refuses.
  await withRole(database.superPool, DATABASE_ROLES.owner, async (owner) => {
    await assert.rejects(
      owner.query("UPDATE attendance_corrections SET reason = 'other'"),
      /attendance_corrections is append-only/
    );
    await assert.rejects(
      owner.query('DELETE FROM attendance_corrections'),
      /attendance_corrections is append-only/
    );
    await assert.rejects(
      owner.query('TRUNCATE attendance_corrections'),
      /attendance_corrections is append-only/
    );
  });
  await assert.rejects(pool.query("UPDATE attendance_corrections SET reason = 'other'"), permissionDenied);
  await assert.rejects(pool.query('DELETE FROM attendance_corrections'), permissionDenied);
  await assert.rejects(pool.query('TRUNCATE attendance_corrections'), permissionDenied);
  const after = await pool.query('SELECT * FROM attendance_corrections ORDER BY id');
  assert.deepEqual(after.rows, before.rows);
});

void test('excused absences validate date ranges, allow one cancellation, and are append-only', async (context) => {
  const database = await createTestDatabase();
  context.after(database.close);
  const { pool } = database;
  const room = await createRoom(pool, { name: 'Ahorn', position: 1 });
  const resident = await createTestResident(pool, { roomId: room.id });
  const educatorId = await createEducator(pool, 'educator.one');

  const insert = (firstDate: string, lastDate: string) => pool.query(
    `INSERT INTO excused_absences (resident_id, first_date, last_date, created_by, created_at)
     VALUES ($1, $2, $3, $4, '2027-01-14T20:00:00Z')`,
    [resident.id, firstDate, lastDate, educatorId]
  );
  await assert.rejects(insert('2027-01-16', '2027-01-15'));
  await assert.rejects(insert('2027-01-01', '2027-02-01'));
  const invalidRows = await pool.query('SELECT id FROM excused_absences');
  assert.equal(invalidRows.rowCount, 0);

  await insert('2027-01-15', '2027-01-17');
  const before = await pool.query<AbsenceRow>('SELECT * FROM excused_absences ORDER BY id');
  assert.equal(before.rowCount, 1);
  const absenceId = before.rows[0]!.id;
  const cancelledAt = '2027-01-14T21:00:00Z';

  await assert.rejects(
    pool.query('UPDATE excused_absences SET cancelled_by = $1 WHERE id = $2', [educatorId, absenceId])
  );
  await assert.rejects(
    pool.query('UPDATE excused_absences SET cancelled_at = $1 WHERE id = $2', [cancelledAt, absenceId])
  );
  await withRole(database.superPool, DATABASE_ROLES.owner, async (owner) => {
    await assert.rejects(
      owner.query("UPDATE excused_absences SET first_date = '2027-01-16' WHERE id = $1", [absenceId]),
      /excused_absences can only be cancelled or ended early, once/
    );
  });
  await assert.rejects(
    pool.query("UPDATE excused_absences SET first_date = '2027-01-16' WHERE id = $1", [absenceId]),
    permissionDenied
  );
  const unchanged = await pool.query<AbsenceRow>('SELECT * FROM excused_absences ORDER BY id');
  assert.deepEqual(unchanged.rows, before.rows);

  await pool.query(
    'UPDATE excused_absences SET cancelled_by = $1, cancelled_at = $2 WHERE id = $3',
    [educatorId, cancelledAt, absenceId]
  );
  const cancelled = await pool.query<AbsenceRow>('SELECT * FROM excused_absences ORDER BY id');
  const cancelledRow = cancelled.rows[0];
  assert.ok(cancelledRow);
  assert.equal(cancelledRow.cancelled_by, educatorId);
  assert.ok(cancelledRow.cancelled_at);
  assert.equal(cancelledRow.cancelled_at.toISOString(), new Date(cancelledAt).toISOString());

  await assert.rejects(
    pool.query(
      'UPDATE excused_absences SET cancelled_by = $1, cancelled_at = $2 WHERE id = $3',
      [educatorId, '2027-01-14T22:00:00Z', absenceId]
    ),
    /excused_absences can only be cancelled or ended early, once/
  );
  await assert.rejects(
    pool.query('UPDATE excused_absences SET last_date = $1 WHERE id = $2', ['2027-01-18', absenceId]),
    /excused_absences can only be cancelled or ended early, once/
  );
  await withRole(database.superPool, DATABASE_ROLES.owner, async (owner) => {
    await assert.rejects(
      owner.query('DELETE FROM excused_absences WHERE id = $1', [absenceId]),
      /excused_absences can not be deleted/
    );
    await assert.rejects(
      owner.query('TRUNCATE excused_absences'),
      /excused_absences can not be deleted/
    );
  });
  await assert.rejects(
    pool.query('DELETE FROM excused_absences WHERE id = $1', [absenceId]),
    permissionDenied
  );
  await assert.rejects(pool.query('TRUNCATE excused_absences'), permissionDenied);
  const after = await pool.query<AbsenceRow>('SELECT * FROM excused_absences ORDER BY id');
  assert.deepEqual(after.rows, cancelled.rows);
});

void test('a range can be ended early once and never extended', async (context) => {
  const database = await createTestDatabase();
  context.after(database.close);
  const { pool } = database;
  const room = await createRoom(pool, { name: 'Ahorn', position: 1 });
  const resident = await createTestResident(pool, { roomId: room.id });
  const educatorId = await createEducator(pool, 'educator.one');
  await pool.query(
    `INSERT INTO excused_absences (resident_id, first_date, last_date, created_by, created_at)
     VALUES ($1, '2027-01-15', '2027-01-20', $2, now())`,
    [resident.id, educatorId]
  );
  const end = (lastDate: string, extra = '') => pool.query(
    `UPDATE excused_absences SET last_date = $1, ended_by = $2, ended_at = now()${extra}`,
    [lastDate, educatorId]
  );
  const guard = /can only be cancelled or ended early, once/;
  await assert.rejects(pool.query("UPDATE excused_absences SET last_date = '2027-01-16'"), guard);
  await assert.rejects(end('2027-01-20'), guard);
  await assert.rejects(end('2027-01-25'), guard);
  await withRole(database.superPool, DATABASE_ROLES.owner, async (owner) => {
    await assert.rejects(
      owner.query(
        `UPDATE excused_absences SET last_date = $1, ended_by = $2, ended_at = now(), first_date = '2027-01-14'`,
        ['2027-01-16', educatorId]
      ),
      guard
    );
  });
  await assert.rejects(end('2027-01-16', ", first_date = '2027-01-14'"), permissionDenied);
  await assert.rejects(end('2027-01-14'));
  await end('2027-01-17');
  await assert.rejects(end('2027-01-16'), guard);
  await assert.rejects(
    pool.query('UPDATE excused_absences SET cancelled_by = $1, cancelled_at = now()', [educatorId]),
    guard
  );
});

void test('findActiveResidentById returns only residents with active accounts', async (context) => {
  const database = await createTestDatabase();
  context.after(database.close);
  const room = await createRoom(database.pool, { name: 'Ahorn', position: 1 });
  const resident = await createTestResident(database.pool, { roomId: room.id });

  assert.deepEqual(
    await findActiveResidentById(database.pool, resident.id),
    resident
  );
  await database.pool.query(
    'UPDATE users SET deactivated_at = now() WHERE id = $1',
    [resident.userId]
  );
  assert.equal(await findActiveResidentById(database.pool, resident.id), null);
  assert.equal(
    await findActiveResidentById(database.pool, '00000000-0000-4000-8000-000000000099'),
    null
  );
});
