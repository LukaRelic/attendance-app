import assert from 'node:assert/strict';
import test from 'node:test';
import type { Pool } from 'pg';
import { applyMark } from '../../src/check/repository.ts';
import { createTestDatabase } from '../helpers/db.ts';
import { createTestResident, createTestRoom } from '../helpers/facility.ts';

async function createEducator(pool: Pool, username: string): Promise<string> {
  const result = await pool.query<{ id: string }>(
    `INSERT INTO users (username, role, password_hash, must_change_password)
     VALUES ($1, 'educator', 'invented-hash', false)
     RETURNING id`,
    [username]
  );
  return result.rows[0]!.id;
}

void test('applyMark stores only successful corrections alongside the existing audit entry', async (context) => {
  const database = await createTestDatabase();
  context.after(database.close);
  const { pool } = database;
  const room = await createTestRoom(pool, 1, 'Ahorn');
  const resident = await createTestResident(pool, { roomId: room.id });
  const previousEducator = await createEducator(pool, 'educator.previous');
  const correctingEducator = await createEducator(pool, 'educator.correcting');
  const firstAt = new Date('2027-01-14T19:00:00Z');
  const correctedAt = new Date('2027-01-14T20:30:00Z');
  const oldDetails = {
    residentId: resident.id,
    checkDate: '2027-01-13',
    from: 'absent',
    to: 'present',
    reason: 'mistap',
    previousMarkedBy: previousEducator
  };
  await pool.query(
    `INSERT INTO audit_log (action, actor_user_id, target_user_id, details)
     VALUES ('attendance.corrected', $1, $2, $3)`,
    [correctingEducator, resident.userId, oldDetails]
  );

  const input = {
    checkDate: '2027-01-14' as const,
    residentId: resident.id,
    state: 'absent' as const,
    seenVersion: 0,
    reason: null,
    educatorId: previousEducator,
    now: firstAt
  };
  assert.deepEqual(await applyMark(pool, input), {
    kind: 'saved',
    roomId: room.id,
    firstMark: true
  });
  assert.deepEqual(await applyMark(pool, input), { kind: 'unchanged', roomId: room.id });
  assert.deepEqual(await applyMark(pool, {
    ...input,
    state: 'present',
    reason: 'mistap',
    educatorId: correctingEducator
  }), {
    kind: 'conflict',
    roomId: room.id,
    current: {
      state: 'absent',
      version: 1,
      markedBy: previousEducator,
      markedByUsername: 'educator.previous',
      markedAt: firstAt
    }
  });
  assert.deepEqual(await applyMark(pool, {
    ...input,
    state: 'present',
    seenVersion: 1,
    educatorId: correctingEducator
  }), { kind: 'reason_required' });
  const before = await pool.query('SELECT id FROM attendance_corrections');
  assert.equal(before.rowCount, 0);

  assert.deepEqual(await applyMark(pool, {
    ...input,
    state: 'present',
    seenVersion: 1,
    reason: 'returned_later',
    educatorId: correctingEducator,
    now: correctedAt
  }), {
    kind: 'saved',
    roomId: room.id,
    firstMark: false
  });

  const stored = await pool.query<{
    check_date: string;
    resident_id: string;
    from_state: string;
    to_state: string;
    reason: string;
    previous_marked_by: string;
    corrected_by: string;
    corrected_at: Date;
  }>(
    `SELECT check_date::text AS check_date, resident_id, from_state, to_state, reason,
       previous_marked_by, corrected_by, corrected_at
     FROM attendance_corrections`
  );
  assert.deepEqual(stored.rows, [{
    check_date: '2027-01-14',
    resident_id: resident.id,
    from_state: 'absent',
    to_state: 'present',
    reason: 'returned_later',
    previous_marked_by: previousEducator,
    corrected_by: correctingEducator,
    corrected_at: correctedAt
  }]);

  const audit = await pool.query<{
    actor_user_id: string;
    target_user_id: string;
    details: Record<string, unknown>;
  }>(
    `SELECT actor_user_id, target_user_id, details FROM audit_log
     WHERE action = 'attendance.corrected'`
  );
  assert.deepEqual(audit.rows, [
    { actor_user_id: correctingEducator, target_user_id: resident.userId, details: oldDetails },
    {
      actor_user_id: correctingEducator,
      target_user_id: resident.userId,
      details: {
        residentId: resident.id,
        checkDate: '2027-01-14',
        reason: 'returned_later'
      }
    }
  ]);
});
