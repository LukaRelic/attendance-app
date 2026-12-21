import assert from 'node:assert/strict';
import test from 'node:test';
import { recordAudit } from '../../src/audit/audit.ts';
import { openCheckDate } from '../../src/check/check-day.ts';
import { DATABASE_ROLES } from '../../src/db/rights.ts';
import { createTestDatabase, withRole } from '../helpers/db.ts';
import type { TestDatabase } from '../helpers/db.ts';

const permissionDenied = { code: '42501' };

async function setPeriod(database: TestDatabase, kind: string, days: number): Promise<void> {
  await withRole(database.superPool, DATABASE_ROLES.owner, (owner) =>
    owner.query('UPDATE retention_periods SET days = $2 WHERE kind = $1', [kind, days]));
}

async function cutoffs(database: TestDatabase, at: string, kind: string) {
  const result = await database.pool.query<{ cutoff_date: string | null; cutoff_at: string | null }>(
    `SELECT to_char(cutoff_date, 'YYYY-MM-DD') AS cutoff_date,
            to_char(cutoff_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS cutoff_at
     FROM retention_cutoffs($1::timestamptz) WHERE kind = $2`,
    [at, kind]
  );
  assert.equal(result.rowCount, 1);
  return result.rows[0]!;
}

void test('the eight periods are placeholders that attendance_app can read but not change', async (context) => {
  const database = await createTestDatabase();
  context.after(database.close);

  const periods = await database.pool.query<{ kind: string; days: number; status: string }>(
    'SELECT kind, days, status FROM retention_periods ORDER BY kind'
  );
  assert.deepEqual(periods.rows, [
    { kind: 'audit', days: 730, status: 'placeholder' },
    { kind: 'corrections', days: 365, status: 'placeholder' },
    { kind: 'deactivated_residents', days: 180, status: 'placeholder' },
    { kind: 'deactivated_staff', days: 180, status: 'placeholder' },
    { kind: 'excuses', days: 365, status: 'placeholder' },
    { kind: 'login_traces', days: 30, status: 'placeholder' },
    { kind: 'marks', days: 365, status: 'placeholder' },
    { kind: 'reports', days: 90, status: 'placeholder' }
  ]);

  await assert.rejects(
    database.pool.query(`INSERT INTO retention_periods (kind, days, status) VALUES ('marks', 1, 'approved')`),
    permissionDenied
  );
  await assert.rejects(
    database.pool.query(`UPDATE retention_periods SET days = 1, status = 'approved' WHERE kind = 'reports'`),
    permissionDenied
  );
  await assert.rejects(database.pool.query('DELETE FROM retention_periods'), permissionDenied);
  await assert.rejects(database.pool.query('TRUNCATE retention_periods'), permissionDenied);
  await assert.rejects(database.retentionPool.query('SELECT * FROM retention_periods'), permissionDenied);

  const after = await database.pool.query('SELECT kind, days, status FROM retention_periods ORDER BY kind');
  assert.deepEqual(after.rows, periods.rows);
});

void test('recordAudit accepts the new actions and the actor label cli:retention', async (context) => {
  const database = await createTestDatabase();
  context.after(database.close);

  const actorId = '00000000-0000-4000-8000-000000000001';
  const targetId = '00000000-0000-4000-8000-000000000002';
  await recordAudit(database.pool, {
    action: 'retention.purged',
    actorLabel: 'cli:retention',
    details: { kind: 'reports', cutoff: '2027-02-12', count: 3 }
  });
  await recordAudit(database.pool, { action: 'account.exported', actorUserId: actorId, targetUserId: targetId });
  await recordAudit(database.pool, {
    action: 'account.erased', actorUserId: actorId, targetUserId: targetId, details: { role: 'resident' }
  });

  const entries = await database.pool.query(
    'SELECT action, actor_user_id, actor_label, target_user_id, details FROM audit_log ORDER BY id'
  );
  assert.deepEqual(entries.rows, [
    {
      action: 'retention.purged', actor_user_id: null, actor_label: 'cli:retention', target_user_id: null,
      details: { kind: 'reports', cutoff: '2027-02-12', count: 3 }
    },
    { action: 'account.exported', actor_user_id: actorId, actor_label: null, target_user_id: targetId, details: {} },
    {
      action: 'account.erased', actor_user_id: actorId, actor_label: null, target_user_id: targetId,
      details: { role: 'resident' }
    }
  ]);
  await assert.rejects(
    database.pool.query(`INSERT INTO audit_log (action, actor_label) VALUES ('retention.purged', 'cli:other')`),
    { code: '23514' }
  );
});

void test('open_check_date matches openCheckDate around 06:00 on both clock-change days', async (context) => {
  const database = await createTestDatabase();
  context.after(database.close);

  const instants = [
    ['2027-03-28T03:59:59Z', '2027-03-27'],
    ['2027-03-28T04:00:00Z', '2027-03-28'],
    ['2027-10-31T04:59:59Z', '2027-10-30'],
    ['2027-10-31T05:00:00Z', '2027-10-31']
  ] as const;
  for (const [instant, expected] of instants) {
    const result = await database.pool.query<{ date: string }>(
      `SELECT to_char(open_check_date($1::timestamptz), 'YYYY-MM-DD') AS date`,
      [instant]
    );
    assert.equal(result.rows[0]!.date, openCheckDate(new Date(instant)), instant);
    assert.equal(result.rows[0]!.date, expected, instant);
  }
});

void test('retention_cutoffs puts the time cut-off at 06:00 Vienna time, also on clock-change days', async (context) => {
  const database = await createTestDatabase();
  context.after(database.close);

  // During the check for 7 April 2027, 10 days back is 28 March, when summer time starts.
  await setPeriod(database, 'reports', 10);
  assert.deepEqual(await cutoffs(database, '2027-04-07T10:00:00Z', 'reports'), {
    cutoff_date: '2027-03-28', cutoff_at: '2027-03-28T04:00:00Z'
  });
  // During the check for 10 November 2027, 10 days back is 31 October, when summer time ends.
  assert.deepEqual(await cutoffs(database, '2027-11-10T12:00:00Z', 'reports'), {
    cutoff_date: '2027-10-31', cutoff_at: '2027-10-31T05:00:00Z'
  });

  // 21:00 Vienna time on 14 March 2027 is during the check for 14 March.
  await setPeriod(database, 'marks', 30);
  assert.deepEqual(await cutoffs(database, '2027-03-14T20:00:00Z', 'marks'), {
    cutoff_date: '2027-02-12', cutoff_at: '2027-02-12T05:00:00Z'
  });
  // 05:00 Vienna time on 15 March 2027 is still during the check for 14 March.
  assert.equal((await cutoffs(database, '2027-03-15T04:00:00Z', 'marks')).cutoff_date, '2027-02-12');
});

void test('a period of 0 or -5 gives NULL cut-offs', async (context) => {
  const database = await createTestDatabase();
  context.after(database.close);

  for (const days of [0, -5]) {
    await setPeriod(database, 'reports', days);
    assert.deepEqual(await cutoffs(database, '2027-03-14T20:00:00Z', 'reports'), {
      cutoff_date: null, cutoff_at: null
    }, String(days));
  }
});
