import assert from 'node:assert/strict';
import test from 'node:test';
import { DATABASE_ROLES } from '../../src/db/rights.ts';
import { RETENTION_KINDS, runRetention } from '../../src/retention/run.ts';
import { createTestDatabase, withRole } from '../helpers/db.ts';
import {
  insertResident,
  insertRoom,
  insertUser,
  setPeriod,
  snapshotAll
} from '../helpers/retention.ts';

async function setPeriods(
  database: Awaited<ReturnType<typeof createTestDatabase>>,
  status: 'placeholder' | 'approved' = 'placeholder'
): Promise<void> {
  for (const kind of RETENTION_KINDS) await setPeriod(database, kind, 30, status);
}

async function insertExpiredRows(database: Awaited<ReturnType<typeof createTestDatabase>>) {
  const db = database.superPool;
  const roomId = await insertRoom(db, 'Ahorn', 1);
  const educatorId = await insertUser(db, { username: 'erik.betreuer', role: 'educator' });
  const resident = await insertResident(db, {
    username: 'lina.beispiel', firstName: 'Lina', familyName: 'Beispiel', roomId,
    deactivatedAt: '2000-01-01T12:00:00Z'
  });
  const staffId = await insertUser(db, {
    username: 'timo.betreuer', role: 'educator', deactivatedAt: '2000-01-01T12:00:00Z'
  });
  await db.query(
    `INSERT INTO attendance_marks (check_date, resident_id, state, version, marked_by, marked_at)
     VALUES ('2000-01-01', $1, 'present', 1, $2, '2000-01-01T12:00:00Z')`,
    [resident.residentId, educatorId]
  );
  await db.query(
    `INSERT INTO attendance_corrections
      (check_date, resident_id, from_state, to_state, reason, previous_marked_by, corrected_by, corrected_at)
     VALUES ('2000-01-01', $1, 'absent', 'present', 'mistap', $2, $2, '2000-01-01T12:00:00Z')`,
    [resident.residentId, educatorId]
  );
  await db.query(
    `INSERT INTO presence_reports (resident_id, state, reported_at)
     VALUES ($1, 'left', '2000-01-01T12:00:00Z')`,
    [resident.residentId]
  );
  await db.query(
    `INSERT INTO excused_absences (resident_id, first_date, last_date, created_by, created_at)
     VALUES ($1, '2000-01-01', '2000-01-01', $2, '2000-01-01T12:00:00Z')`,
    [resident.residentId, educatorId]
  );
  await db.query(
    `INSERT INTO audit_log (occurred_at, action, actor_user_id, target_user_id)
     VALUES ('2000-01-01T12:00:00Z', 'login.succeeded', $1, $1)`,
    [educatorId]
  );
  await db.query(
    `INSERT INTO sessions (id_hash, user_id, csrf_token, created_at, last_seen_at, expires_at)
     VALUES (decode('01', 'hex'), $1, 'invented-csrf', '2000-01-01T12:00:00Z',
       '2000-01-01T12:00:00Z', '2000-01-02T12:00:00Z')`,
    [educatorId]
  );
  await db.query(
    `INSERT INTO login_failures (key_hash, failed_at)
     VALUES (decode('02', 'hex'), '2000-01-01T12:00:00Z')`
  );
  await db.query(
    `INSERT INTO known_devices (token_hash, user_id, last_used_at)
     VALUES (decode('03', 'hex'), $1, '2000-01-01T12:00:00Z')`,
    [educatorId]
  );
  return { residentUserId: resident.userId, staffId };
}

void test('runRetention returns ordered counts, deletes each expired kind, and dry runs change nothing', async (context) => {
  const database = await createTestDatabase();
  context.after(database.close);
  await setPeriods(database);
  const accounts = await insertExpiredRows(database);

  const before = await snapshotAll(database);
  const dryRun = await runRetention(database.retentionPool, { dryRun: true, allowPlaceholder: true });
  assert.equal(dryRun.kind, 'done');
  if (dryRun.kind !== 'done') return;
  assert.deepEqual(dryRun.results.map(({ kind }) => kind), RETENTION_KINDS);
  assert.deepEqual(dryRun.results.map(({ count }) => count), [1, 1, 1, 1, 1, 1, 3, 1]);
  assert.deepEqual(await snapshotAll(database), before);

  const run = await runRetention(database.retentionPool, { dryRun: false, allowPlaceholder: true });
  assert.equal(run.kind, 'done');
  if (run.kind !== 'done') return;
  assert.deepEqual(run.results, dryRun.results);

  const remaining = await database.superPool.query<{ kind: string; count: string }>(
    `SELECT kind, count FROM (
       SELECT 'marks' AS kind, count(*) FROM attendance_marks
       UNION ALL SELECT 'corrections', count(*) FROM attendance_corrections
       UNION ALL SELECT 'reports', count(*) FROM presence_reports
       UNION ALL SELECT 'excuses', count(*) FROM excused_absences
       UNION ALL SELECT 'sessions', count(*) FROM sessions
       UNION ALL SELECT 'login_failures', count(*) FROM login_failures
       UNION ALL SELECT 'known_devices', count(*) FROM known_devices
     ) rows ORDER BY kind`
  );
  assert.deepEqual(remaining.rows, [
    { kind: 'corrections', count: '0' },
    { kind: 'excuses', count: '0' },
    { kind: 'known_devices', count: '0' },
    { kind: 'login_failures', count: '0' },
    { kind: 'marks', count: '0' },
    { kind: 'reports', count: '0' },
    { kind: 'sessions', count: '0' }
  ]);
  const staff = await database.superPool.query<{ erased: boolean; password_hash: string }>(
    'SELECT erased_at IS NOT NULL AS erased, password_hash FROM users WHERE id = $1',
    [accounts.staffId]
  );
  assert.deepEqual(staff.rows, [{ erased: true, password_hash: '!erased' }]);
  const resident = await database.superPool.query('SELECT 1 FROM users WHERE id = $1', [accounts.residentUserId]);
  assert.equal(resident.rowCount, 0);

  const audit = await database.superPool.query<{ kind: string }>(
    `SELECT details->>'kind' AS kind FROM audit_log
     WHERE action = 'retention.purged' ORDER BY id`
  );
  assert.deepEqual(audit.rows.map(({ kind }) => kind), RETENTION_KINDS);
});

void test('a failed kind rolls back itself and leaves later kinds untouched', async (context) => {
  const database = await createTestDatabase();
  context.after(database.close);
  await setPeriods(database);
  const roomId = await insertRoom(database.superPool, 'Birke', 1);
  const educatorId = await insertUser(database.superPool, { username: 'erik.betreuer', role: 'educator' });
  const resident = await insertResident(database.superPool, {
    username: 'lina.beispiel', firstName: 'Lina', familyName: 'Beispiel', roomId
  });
  await database.superPool.query(
    `INSERT INTO attendance_marks (check_date, resident_id, state, version, marked_by, marked_at)
     VALUES ('2000-01-01', $1, 'present', 1, $2, now())`,
    [resident.residentId, educatorId]
  );
  await database.superPool.query(
    `INSERT INTO presence_reports (resident_id, state, reported_at)
     VALUES ($1, 'left', '2000-01-01T12:00:00Z'), ($1, 'returned', '2000-01-02T12:00:00Z')`,
    [resident.residentId]
  );
  await database.superPool.query(
    `INSERT INTO excused_absences (resident_id, first_date, last_date, created_by, created_at)
     VALUES ($1, '2000-01-01', '2000-01-01', $2, now())`,
    [resident.residentId, educatorId]
  );
  await database.superPool.query(`
    CREATE SEQUENCE report_delete_seq;
    CREATE FUNCTION fail_after_first_report_delete() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF nextval('report_delete_seq') > 1 THEN RAISE EXCEPTION 'injected retention failure'; END IF;
      RETURN OLD;
    END
    $$;
    CREATE TRIGGER fail_second_report_delete BEFORE DELETE ON presence_reports
      FOR EACH ROW EXECUTE FUNCTION fail_after_first_report_delete();
  `);

  const result = await runRetention(database.retentionPool, { dryRun: false, allowPlaceholder: true });
  assert.equal(result.kind, 'failed');
  if (result.kind === 'failed') {
    assert.deepEqual(result.results.map(({ kind, count }) => ({ kind, count })), [
      { kind: 'marks', count: 1 },
      { kind: 'corrections', count: 0 }
    ]);
    assert.equal(result.failedKind, 'reports');
    assert.equal(result.reason, 'error');
  }
  const rows = await database.superPool.query<{ marks: string; reports: string; excuses: string }>(
    `SELECT
       (SELECT count(*) FROM attendance_marks)::text AS marks,
       (SELECT count(*) FROM presence_reports)::text AS reports,
       (SELECT count(*) FROM excused_absences)::text AS excuses`
  );
  assert.deepEqual(rows.rows[0], { marks: '0', reports: '2', excuses: '1' });
  const audit = await database.superPool.query<{ kind: string }>(
    `SELECT details->>'kind' AS kind FROM audit_log WHERE action = 'retention.purged' ORDER BY id`
  );
  assert.deepEqual(audit.rows.map(({ kind }) => kind), ['marks', 'corrections']);
});

void test('runRetention reports invalid periods at the affected kind', async (context) => {
  const database = await createTestDatabase();
  context.after(database.close);
  await setPeriods(database, 'approved');
  const cases = [
    {
      code: 'missing_period',
      prepare: () => withRole(database.superPool, DATABASE_ROLES.owner, (owner) =>
        owner.query("DELETE FROM retention_periods WHERE kind = 'reports'"))
    },
    { code: 'invalid_period', prepare: () => setPeriod(database, 'reports', 0) },
    { code: 'invalid_period', prepare: () => setPeriod(database, 'reports', -5) },
    { code: 'placeholder', prepare: () => setPeriod(database, 'reports', 30, 'placeholder') }
  ] as const;

  for (const entry of cases) {
    await withRole(database.superPool, DATABASE_ROLES.owner, (owner) => owner.query(
      `INSERT INTO retention_periods (kind, days, status) VALUES ('reports', 30, 'approved')
       ON CONFLICT (kind) DO UPDATE SET days = 30, status = 'approved'`
    ));
    await entry.prepare();
    const outcome = await runRetention(database.retentionPool, { dryRun: false, allowPlaceholder: false });
    assert.equal(outcome.kind, 'failed');
    if (outcome.kind === 'failed') {
      assert.equal(outcome.failedKind, 'reports');
      assert.equal(outcome.reason, entry.code);
    }
  }
});

void test('runRetention refuses concurrent runs and a lock held by another session', async (context) => {
  const database = await createTestDatabase();
  context.after(database.close);
  await setPeriods(database);
  const roomId = await insertRoom(database.superPool, 'Ahorn', 1);
  const educatorId = await insertUser(database.superPool, { username: 'erik.betreuer', role: 'educator' });
  const resident = await insertResident(database.superPool, {
    username: 'lina.beispiel', firstName: 'Lina', familyName: 'Beispiel', roomId
  });
  await database.superPool.query(
    `INSERT INTO attendance_marks (check_date, resident_id, state, version, marked_by, marked_at)
     VALUES ('2000-01-01', $1, 'present', 1, $2, now())`,
    [resident.residentId, educatorId]
  );
  await database.superPool.query(`
    CREATE FUNCTION slow_mark_delete() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      PERFORM pg_sleep(0.25);
      RETURN OLD;
    END
    $$;
    CREATE TRIGGER slow_mark_delete BEFORE DELETE ON attendance_marks
      FOR EACH ROW EXECUTE FUNCTION slow_mark_delete();
  `);

  const outcomes = await Promise.all([
    runRetention(database.retentionPool, { dryRun: false, allowPlaceholder: true }),
    runRetention(database.retentionPool, { dryRun: false, allowPlaceholder: true })
  ]);
  assert.deepEqual(
    outcomes.map((outcome) => outcome.kind === 'failed' ? outcome.reason : outcome.kind).sort(),
    ['busy', 'done']
  );

  const holder = await database.superPool.connect();
  try {
    await holder.query(
      `SELECT pg_advisory_lock(hashtextextended('attendance.retention:' || current_schema(), 0))`
    );
    const before = await snapshotAll(database);
    const busy = await runRetention(database.retentionPool, { dryRun: false, allowPlaceholder: true });
    assert.deepEqual(busy, { kind: 'failed', results: [], failedKind: null, reason: 'busy' });
    assert.deepEqual(await snapshotAll(database), before);
  } finally {
    await holder.query(
      `SELECT pg_advisory_unlock(hashtextextended('attendance.retention:' || current_schema(), 0))`
    );
    holder.release();
  }
});
