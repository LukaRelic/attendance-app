import assert from 'node:assert/strict';
import test from 'node:test';
import type { TestContext } from 'node:test';
import type { Pool } from 'pg';
import { recordAudit } from '../../src/audit/audit.ts';
import { applyMark } from '../../src/check/repository.ts';
import {
  REPORTS_PER_HOUR,
  findLatestReport,
  findMarkForResident,
  findResidentByUserId,
  listReportsSince,
  storeReport
} from '../../src/presence/repository.ts';
import type { ReportState } from '../../src/presence/repository.ts';
import { createUser } from '../helpers/app.ts';
import { createTestDatabase } from '../helpers/db.ts';
import { createTestResident, createTestRoom } from '../helpers/facility.ts';

const T0 = new Date('2027-01-14T18:00:00Z');

function minutesAfter(start: Date, minutes: number): Date {
  return new Date(start.getTime() + minutes * 60_000);
}

async function setup(context: TestContext) {
  const database = await createTestDatabase();
  context.after(database.close);
  const { pool } = database;
  const room = await createTestRoom(pool, 1, 'Ahorn');
  const lina = await createTestResident(pool, {
    roomId: room.id, username: 'lina.beispiel', firstName: 'Lina', familyName: 'Beispiel'
  });
  const jonas = await createTestResident(pool, {
    roomId: room.id, username: 'jonas.muster', firstName: 'Jonas', familyName: 'Muster'
  });
  return { pool, room, lina, jonas };
}

async function reportRows(pool: Pool, residentId: string) {
  const result = await pool.query<{ state: ReportState; reported_at: Date }>(
    'SELECT state, reported_at FROM presence_reports WHERE resident_id = $1 ORDER BY id',
    [residentId]
  );
  return result.rows;
}

async function auditRows(pool: Pool, action: string) {
  const result = await pool.query<{
    actor_user_id: string | null;
    target_user_id: string | null;
    details: Record<string, string>;
  }>(
    'SELECT actor_user_id, target_user_id, details FROM audit_log WHERE action = $1 ORDER BY id',
    [action]
  );
  return result.rows;
}

void test('a first report is stored with the clock time and a repeat stores nothing', async (context) => {
  const { pool, lina } = await setup(context);

  assert.deepEqual(await storeReport(pool, { userId: lina.userId, state: 'left', now: T0 }), { kind: 'stored' });
  assert.deepEqual(await reportRows(pool, lina.id), [{ state: 'left', reported_at: T0 }]);

  assert.deepEqual(
    await storeReport(pool, { userId: lina.userId, state: 'left', now: minutesAfter(T0, 5) }),
    { kind: 'unchanged' }
  );
  assert.deepEqual(await reportRows(pool, lina.id), [{ state: 'left', reported_at: T0 }]);

  assert.deepEqual(
    await storeReport(pool, { userId: lina.userId, state: 'returned', now: minutesAfter(T0, 10) }),
    { kind: 'stored' }
  );
  assert.equal((await reportRows(pool, lina.id)).length, 2);
});

void test('an account without a resident record gets no_resident', async (context) => {
  const { pool } = await setup(context);
  const educator = await createUser(pool, { username: 'educator.eins', role: 'educator' });

  assert.equal(await findResidentByUserId(pool, educator.id), null);
  assert.deepEqual(
    await storeReport(pool, { userId: educator.id, state: 'left', now: T0 }),
    { kind: 'no_resident' }
  );
  assert.deepEqual(
    await storeReport(pool, { userId: '00000000-0000-4000-8000-0000000000ff', state: 'left', now: T0 }),
    { kind: 'no_resident' }
  );
  const count = await pool.query('SELECT 1 FROM presence_reports');
  assert.equal(count.rowCount, 0);
});

void test('findResidentByUserId, findLatestReport and listReportsSince read only that resident, newest first', async (context) => {
  const { pool, lina, jonas } = await setup(context);

  assert.deepEqual(await findResidentByUserId(pool, lina.userId), { id: lina.id, userId: lina.userId });
  assert.equal(await findLatestReport(pool, lina.id, T0), null);
  assert.deepEqual(await listReportsSince(pool, lina.id, T0, T0), []);

  await storeReport(pool, { userId: lina.userId, state: 'left', now: minutesAfter(T0, 0) });
  await storeReport(pool, { userId: jonas.userId, state: 'left', now: minutesAfter(T0, 1) });
  await storeReport(pool, { userId: lina.userId, state: 'returned', now: minutesAfter(T0, 2) });
  await storeReport(pool, { userId: jonas.userId, state: 'returned', now: minutesAfter(T0, 3) });
  await storeReport(pool, { userId: lina.userId, state: 'left', now: minutesAfter(T0, 4) });

  assert.deepEqual(await findLatestReport(pool, lina.id, T0), { state: 'left', reportedAt: minutesAfter(T0, 4) });
  assert.deepEqual(await findLatestReport(pool, jonas.id, T0), { state: 'returned', reportedAt: minutesAfter(T0, 3) });

  assert.deepEqual(await listReportsSince(pool, lina.id, T0, T0), [
    { state: 'left', reportedAt: minutesAfter(T0, 4) },
    { state: 'returned', reportedAt: minutesAfter(T0, 2) },
    { state: 'left', reportedAt: minutesAfter(T0, 0) }
  ]);
  // `since` is inclusive.
  assert.deepEqual(await listReportsSince(pool, lina.id, minutesAfter(T0, 2), T0), [
    { state: 'left', reportedAt: minutesAfter(T0, 4) },
    { state: 'returned', reportedAt: minutesAfter(T0, 2) }
  ]);
  assert.deepEqual(await listReportsSince(pool, jonas.id, T0, T0), [
    { state: 'returned', reportedAt: minutesAfter(T0, 3) },
    { state: 'left', reportedAt: minutesAfter(T0, 1) }
  ]);
});

void test('findMarkForResident returns the mark of one check without the educator', async (context) => {
  const { pool, lina } = await setup(context);
  const educator = await createUser(pool, { username: 'educator.eins', role: 'educator' });
  const markedAt = new Date('2027-01-14T19:04:00Z');
  await applyMark(pool, {
    checkDate: '2027-01-14', residentId: lina.id, state: 'present', seenVersion: 0,
    reason: null, educatorId: educator.id, now: markedAt
  });

  assert.deepEqual(await findMarkForResident(pool, lina.id, '2027-01-14'), { state: 'present', markedAt });
  assert.equal(await findMarkForResident(pool, lina.id, '2027-01-13'), null);
});

void test('twenty reports of the same state at the same moment store exactly one', async (context) => {
  const { pool, lina } = await setup(context);

  const results = await Promise.all(Array.from({ length: 20 }, () =>
    storeReport(pool, { userId: lina.userId, state: 'left', now: T0 })));

  assert.equal(results.filter((result) => result.kind === 'stored').length, 1);
  assert.equal(results.filter((result) => result.kind === 'unchanged').length, 19);
  assert.deepEqual(await reportRows(pool, lina.id), [{ state: 'left', reported_at: T0 }]);
});

const NOT_BLOCKED_MS = 5_000;

async function settlesWhileHeld<T>(promise: Promise<T>): Promise<T | 'blocked'> {
  let timer: NodeJS.Timeout | undefined;
  const blocked = new Promise<'blocked'>((resolve) => {
    timer = setTimeout(() => resolve('blocked'), NOT_BLOCKED_MS);
  });
  try {
    return await Promise.race([promise, blocked]);
  } finally {
    clearTimeout(timer);
  }
}

void test('a report and a mark for the same resident neither wait for each other nor change the mark', async (context) => {
  const { pool, lina } = await setup(context);
  const educator = await createUser(pool, { username: 'educator.eins', role: 'educator' });
  const markedAt = new Date('2027-01-14T19:04:00Z');

  const [report, mark] = await Promise.all([
    storeReport(pool, { userId: lina.userId, state: 'left', now: markedAt }),
    applyMark(pool, {
      checkDate: '2027-01-14', residentId: lina.id, state: 'present', seenVersion: 0,
      reason: null, educatorId: educator.id, now: markedAt
    })
  ]);
  assert.deepEqual(report, { kind: 'stored' });
  assert.equal(mark.kind, 'saved');

  const marks = await pool.query(
    'SELECT check_date::text, state, version, marked_by, marked_at FROM attendance_marks WHERE resident_id = $1',
    [lina.id]
  );
  assert.deepEqual(marks.rows, [{
    check_date: '2027-01-14', state: 'present', version: 1, marked_by: educator.id, marked_at: markedAt
  }]);

  // A report goes through while an uncommitted mark insert for the resident is open.
  const markClient = await pool.connect();
  try {
    await markClient.query('BEGIN');
    await markClient.query(
      `INSERT INTO attendance_marks (check_date, resident_id, state, version, marked_by, marked_at)
       VALUES ('2027-01-15', $1, 'absent', 1, $2, $3)`,
      [lina.id, educator.id, markedAt]
    );
    const whileMarking = await settlesWhileHeld(
      storeReport(pool, { userId: lina.userId, state: 'returned', now: minutesAfter(markedAt, 1) })
    );
    assert.deepEqual(whileMarking, { kind: 'stored' });
    await markClient.query('COMMIT');
  } finally {
    markClient.release();
  }

  // A mark goes through while a report holds the resident lock.
  const reportClient = await pool.connect();
  try {
    await reportClient.query('BEGIN');
    await reportClient.query('SELECT id FROM residents WHERE user_id = $1 FOR NO KEY UPDATE', [lina.userId]);
    const whileReporting = await settlesWhileHeld(applyMark(pool, {
      checkDate: '2027-01-16', residentId: lina.id, state: 'present', seenVersion: 0,
      reason: null, educatorId: educator.id, now: minutesAfter(markedAt, 2)
    }));
    assert.equal(whileReporting === 'blocked' ? 'blocked' : whileReporting.kind, 'saved');
    await reportClient.query('COMMIT');
  } finally {
    reportClient.release();
  }

  const unchanged = await pool.query(
    `SELECT state, version, marked_by, marked_at FROM attendance_marks
     WHERE resident_id = $1 AND check_date = '2027-01-14'`,
    [lina.id]
  );
  assert.deepEqual(unchanged.rows, [{ state: 'present', version: 1, marked_by: educator.id, marked_at: markedAt }]);
});

function alternate(index: number): ReportState {
  return index % 2 === 0 ? 'left' : 'returned';
}

void test('30 state changes within an hour are stored and the 31st is refused', async (context) => {
  const { pool, lina, jonas } = await setup(context);

  for (let index = 0; index < REPORTS_PER_HOUR; index += 1) {
    const now = minutesAfter(T0, index);
    assert.deepEqual(
      await storeReport(pool, { userId: lina.userId, state: alternate(index), now }),
      { kind: 'stored' },
      `change ${index + 1}`
    );
    // Repeats in between never count and are never refused.
    assert.deepEqual(
      await storeReport(pool, { userId: lina.userId, state: alternate(index), now }),
      { kind: 'unchanged' }
    );
  }
  assert.equal((await reportRows(pool, lina.id)).length, REPORTS_PER_HOUR);

  // A repeat at the limit is still unchanged, not rate_limited.
  assert.deepEqual(
    await storeReport(pool, { userId: lina.userId, state: alternate(REPORTS_PER_HOUR - 1), now: minutesAfter(T0, 40) }),
    { kind: 'unchanged' }
  );

  const refusedState = alternate(REPORTS_PER_HOUR);
  for (let attempt = 0; attempt < 50; attempt += 1) {
    assert.deepEqual(
      await storeReport(pool, { userId: lina.userId, state: refusedState, now: minutesAfter(T0, 45) }),
      { kind: 'rate_limited' },
      `refused attempt ${attempt + 1}`
    );
  }
  assert.equal((await reportRows(pool, lina.id)).length, REPORTS_PER_HOUR);
  assert.deepEqual(await auditRows(pool, 'presence.rate_limited'), [{
    actor_user_id: lina.userId,
    target_user_id: null,
    details: { residentId: lina.id }
  }]);

  // Other residents are not affected.
  assert.deepEqual(
    await storeReport(pool, { userId: jonas.userId, state: 'left', now: minutesAfter(T0, 45) }),
    { kind: 'stored' }
  );

  // Exactly one hour after the oldest of the 30, the window has room again.
  assert.deepEqual(
    await storeReport(pool, { userId: lina.userId, state: refusedState, now: minutesAfter(T0, 60) }),
    { kind: 'stored' }
  );
  assert.equal((await reportRows(pool, lina.id)).length, REPORTS_PER_HOUR + 1);
  assert.equal((await auditRows(pool, 'presence.rate_limited')).length, 1);
});

void test('the first stored report after a password reset writes one entry per reset', async (context) => {
  const { pool, lina, jonas } = await setup(context);
  const admin = await createUser(pool, { username: 'admin.eins', role: 'administrator' });
  const secondAdmin = await createUser(pool, { username: 'admin.zwei', role: 'administrator' });

  // Before any reset: no entry.
  await storeReport(pool, { userId: lina.userId, state: 'left', now: minutesAfter(T0, 0) });
  assert.deepEqual(await auditRows(pool, 'presence.reported_after_reset'), []);

  await recordAudit(pool, { action: 'password.reset', actorUserId: admin.id, targetUserId: lina.userId });

  // A repeat after the reset stores nothing and writes nothing.
  assert.deepEqual(
    await storeReport(pool, { userId: lina.userId, state: 'left', now: minutesAfter(T0, 1) }),
    { kind: 'unchanged' }
  );
  assert.deepEqual(await auditRows(pool, 'presence.reported_after_reset'), []);

  // The next stored report writes the entry, and the ones after it don't.
  await storeReport(pool, { userId: lina.userId, state: 'returned', now: minutesAfter(T0, 2) });
  await storeReport(pool, { userId: lina.userId, state: 'left', now: minutesAfter(T0, 3) });
  await storeReport(pool, { userId: lina.userId, state: 'returned', now: minutesAfter(T0, 4) });
  const firstEntry = {
    actor_user_id: lina.userId,
    target_user_id: lina.userId,
    details: { residentId: lina.id, resetByUserId: admin.id }
  };
  assert.deepEqual(await auditRows(pool, 'presence.reported_after_reset'), [firstEntry]);

  // A second reset leads to a second entry.
  await recordAudit(pool, { action: 'password.reset', actorUserId: secondAdmin.id, targetUserId: lina.userId });
  await storeReport(pool, { userId: lina.userId, state: 'left', now: minutesAfter(T0, 5) });
  await storeReport(pool, { userId: lina.userId, state: 'returned', now: minutesAfter(T0, 6) });
  assert.deepEqual(await auditRows(pool, 'presence.reported_after_reset'), [
    firstEntry,
    {
      actor_user_id: lina.userId,
      target_user_id: lina.userId,
      details: { residentId: lina.id, resetByUserId: secondAdmin.id }
    }
  ]);

  // A resident who was never reset gets no entry.
  await storeReport(pool, { userId: jonas.userId, state: 'left', now: minutesAfter(T0, 7) });
  await storeReport(pool, { userId: jonas.userId, state: 'returned', now: minutesAfter(T0, 8) });
  const jonasEntries = await pool.query(
    "SELECT 1 FROM audit_log WHERE action = 'presence.reported_after_reset' AND target_user_id = $1",
    [jonas.userId]
  );
  assert.equal(jonasEntries.rowCount, 0);
});

void test('a reset written by a CLI command is named by its label', async (context) => {
  const { pool, lina } = await setup(context);
  await recordAudit(pool, { action: 'password.reset', actorLabel: 'cli:recover-admin', targetUserId: lina.userId });

  await storeReport(pool, { userId: lina.userId, state: 'left', now: T0 });
  assert.deepEqual(await auditRows(pool, 'presence.reported_after_reset'), [{
    actor_user_id: lina.userId,
    target_user_id: lina.userId,
    details: { residentId: lina.id, resetByLabel: 'cli:recover-admin' }
  }]);
});
