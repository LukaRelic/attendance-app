import assert from 'node:assert/strict';
import test from 'node:test';
import { DATABASE_ROLES } from '../../src/db/rights.ts';
import { createTestDatabase, withRole } from '../helpers/db.ts';
import type { TestDatabase } from '../helpers/db.ts';
import {
  insertResident,
  insertRoom,
  insertUser,
  openCheckDateNow,
  setPeriod,
  snapshotAll
} from '../helpers/retention.ts';

const KINDS = ['marks', 'corrections', 'reports', 'excuses', 'audit', 'login_traces',
  'deactivated_residents', 'deactivated_staff'] as const;
type Kind = (typeof KINDS)[number];
const ACCOUNT_KINDS: readonly Kind[] = ['deactivated_residents', 'deactivated_staff'];

function functionFor(kind: Kind): 'purge_expired' | 'erase_expired_accounts' {
  return ACCOUNT_KINDS.includes(kind) ? 'erase_expired_accounts' : 'purge_expired';
}

async function call(
  database: TestDatabase,
  name: 'purge_expired' | 'erase_expired_accounts' | 'retention_count',
  kind: string,
  allowPlaceholder: boolean
): Promise<{ cutoff: string; count: number }> {
  const column = name === 'retention_count' ? 'matching' : 'purged';
  const result = await database.retentionPool.query<{ cutoff: string; count: string }>(
    `SELECT to_char(cutoff, 'YYYY-MM-DD') AS cutoff, ${column} AS count FROM ${name}($1, $2)`,
    [kind, allowPlaceholder]
  );
  assert.equal(result.rowCount, 1);
  return { cutoff: result.rows[0]!.cutoff, count: Number(result.rows[0]!.count) };
}

interface Cutoff { date: string; dayBefore: string; at: string; secondBefore: string }

async function currentCutoffs(database: TestDatabase): Promise<Record<string, Cutoff>> {
  const result = await database.superPool.query<{
    kind: string; date: string; day_before: string; at: string; second_before: string; local: string;
  }>(
    `SELECT kind,
       to_char(cutoff_date, 'YYYY-MM-DD') AS date,
       to_char(cutoff_date - 1, 'YYYY-MM-DD') AS day_before,
       to_char(cutoff_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS at,
       to_char((cutoff_at - interval '1 second') AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS second_before,
       to_char(cutoff_at AT TIME ZONE 'Europe/Vienna', 'HH24:MI:SS') AS local
     FROM retention_cutoffs(now())`
  );
  const cutoffs: Record<string, Cutoff> = {};
  for (const row of result.rows) {
    assert.equal(row.local, '06:00:00', row.kind);
    cutoffs[row.kind] = { date: row.date, dayBefore: row.day_before, at: row.at, secondBefore: row.second_before };
  }
  return cutoffs;
}

/**
 * Runs the scenario on a fresh database. If a 06:00 Vienna boundary passed while
 * it ran, the cut-offs moved, so it runs once more (design section 10).
 */
async function withStableCheckDate(scenario: (database: TestDatabase) => Promise<void>): Promise<void> {
  for (let attempt = 0; ; attempt += 1) {
    const database = await createTestDatabase();
    try {
      const before = await openCheckDateNow(database);
      let failure: Error | null = null;
      try {
        await scenario(database);
      } catch (error) {
        failure = error instanceof Error ? error : new Error(String(error));
      }
      const after = await openCheckDateNow(database);
      if (before === after || attempt > 0) {
        if (failure) throw failure;
        return;
      }
    } finally {
      await database.close();
    }
  }
}

interface Seeded {
  expired: Record<Kind, string[]>;
  kept: Record<Kind, string[]>;
}

/** One row just before and one exactly at each cut-off, inserted as superuser. */
async function seedAroundCutoffs(database: TestDatabase, cutoffs: Record<string, Cutoff>): Promise<Seeded> {
  const db = database.superPool;
  const roomId = await insertRoom(db, 'Ahorn', 1);
  const educatorId = await insertUser(db, { username: 'erik.betreuer', role: 'educator' });
  await insertUser(db, { username: 'anna.verwaltung', role: 'administrator' });
  const lina = await insertResident(db, { username: 'lina.beispiel', firstName: 'Lina', familyName: 'Beispiel', roomId });

  const marks = cutoffs.marks!;
  for (const date of [marks.dayBefore, marks.date]) {
    await db.query(
      `INSERT INTO attendance_marks (check_date, resident_id, state, version, marked_by, marked_at)
       VALUES ($1, $2, 'present', 1, $3, now())`,
      [date, lina.residentId, educatorId]
    );
  }
  const corrections = cutoffs.corrections!;
  for (const date of [corrections.dayBefore, corrections.date]) {
    await db.query(
      `INSERT INTO attendance_corrections
        (check_date, resident_id, from_state, to_state, reason, previous_marked_by, corrected_by, corrected_at)
       VALUES ($1, $2, 'absent', 'present', 'mistap', $3, $3, now())`,
      [date, lina.residentId, educatorId]
    );
  }
  const excuses = cutoffs.excuses!;
  for (const date of [excuses.dayBefore, excuses.date]) {
    await db.query(
      `INSERT INTO excused_absences (resident_id, first_date, last_date, created_by, created_at)
       VALUES ($1, $2, $2, $3, now())`,
      [lina.residentId, date, educatorId]
    );
  }
  const reports = cutoffs.reports!;
  for (const at of [reports.secondBefore, reports.at]) {
    await db.query(
      `INSERT INTO presence_reports (resident_id, state, reported_at) VALUES ($1, 'left', $2)`,
      [lina.residentId, at]
    );
  }
  const audit = cutoffs.audit!;
  for (const at of [audit.secondBefore, audit.at]) {
    await db.query(
      `INSERT INTO audit_log (occurred_at, action, actor_user_id, target_user_id)
       VALUES ($1, 'login.succeeded', $2, $2)`,
      [at, lina.userId]
    );
  }
  const traces = cutoffs.login_traces!;
  for (const [index, at] of [traces.secondBefore, traces.at].entries()) {
    await db.query(
      `INSERT INTO sessions (id_hash, user_id, csrf_token, created_at, last_seen_at, expires_at)
       VALUES ($1, $2, 'invented-csrf', $3, $3, $3::timestamptz + interval '1 day')`,
      [Buffer.from([1, index]), lina.userId, at]
    );
    await db.query(
      'INSERT INTO login_failures (key_hash, failed_at) VALUES ($1, $2)',
      [Buffer.from([2, index]), at]
    );
    await db.query(
      'INSERT INTO known_devices (token_hash, user_id, last_used_at) VALUES ($1, $2, $3)',
      [Buffer.from([3, index]), lina.userId, at]
    );
  }

  const residents = cutoffs.deactivated_residents!;
  const oldResident = await insertResident(db, {
    username: 'max.muster', firstName: 'Max', familyName: 'Muster', roomId, deactivatedAt: residents.secondBefore
  });
  const recentResident = await insertResident(db, {
    username: 'timo.probe', firstName: 'Timo', familyName: 'Probe', roomId, deactivatedAt: residents.at
  });
  const staff = cutoffs.deactivated_staff!;
  const oldEducator = await insertUser(db, {
    username: 'olaf.betreuer', role: 'educator', deactivatedAt: staff.secondBefore
  });
  const oldAdministrator = await insertUser(db, {
    username: 'ida.verwaltung', role: 'administrator', deactivatedAt: staff.secondBefore
  });
  const recentEducator = await insertUser(db, {
    username: 'ute.betreuer', role: 'educator', deactivatedAt: staff.at
  });

  return {
    expired: {
      marks: [marks.dayBefore], corrections: [corrections.dayBefore], excuses: [excuses.dayBefore],
      reports: [reports.secondBefore], audit: [audit.secondBefore],
      login_traces: [traces.secondBefore, traces.secondBefore, traces.secondBefore],
      deactivated_residents: [oldResident.userId],
      deactivated_staff: [oldAdministrator, oldEducator].sort()
    },
    kept: {
      marks: [marks.date], corrections: [corrections.date], excuses: [excuses.date],
      reports: [reports.at], audit: [audit.at],
      login_traces: [traces.at, traces.at, traces.at],
      deactivated_residents: [recentResident.userId],
      deactivated_staff: [recentEducator]
    }
  };
}

/** What is left of each kind, in the same shape as Seeded. */
async function remaining(database: TestDatabase, kind: Kind, seeded: Seeded): Promise<string[]> {
  const db = database.superPool;
  const utc = (column: string) => `to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')`;
  const rows = async (sql: string, values: unknown[] = []) =>
    (await db.query<{ value: string }>(sql, values)).rows.map((row) => row.value);
  switch (kind) {
    case 'marks':
      return rows(`SELECT to_char(check_date, 'YYYY-MM-DD') AS value FROM attendance_marks ORDER BY 1`);
    case 'corrections':
      return rows(`SELECT to_char(check_date, 'YYYY-MM-DD') AS value FROM attendance_corrections ORDER BY 1`);
    case 'excuses':
      return rows(`SELECT to_char(last_date, 'YYYY-MM-DD') AS value FROM excused_absences ORDER BY 1`);
    case 'reports':
      return rows(`SELECT ${utc('reported_at')} AS value FROM presence_reports ORDER BY 1`);
    case 'audit':
      return rows(`SELECT ${utc('occurred_at')} AS value FROM audit_log WHERE action = 'login.succeeded' ORDER BY 1`);
    case 'login_traces':
      return rows(
        `SELECT value FROM (
           SELECT ${utc('last_seen_at')} AS value FROM sessions
           UNION ALL SELECT ${utc('failed_at')} FROM login_failures
           UNION ALL SELECT ${utc('last_used_at')} FROM known_devices) t ORDER BY 1`
      );
    case 'deactivated_residents':
    case 'deactivated_staff': {
      const ids = [...seeded.expired[kind], ...seeded.kept[kind]];
      return rows(
        'SELECT id::text AS value FROM users WHERE id = ANY($1::uuid[]) AND erased_at IS NULL ORDER BY 1',
        [ids]
      );
    }
  }
}

void test('each kind deletes exactly the rows before its cut-off, and retention_count changes nothing', async () => {
  await withStableCheckDate(async (database) => {
    for (const kind of KINDS) await setPeriod(database, kind, 30, 'placeholder');
    const cutoffs = await currentCutoffs(database);
    const seeded = await seedAroundCutoffs(database, cutoffs);

    for (const kind of KINDS) {
      assert.deepEqual(
        await remaining(database, kind, seeded),
        [...seeded.expired[kind], ...seeded.kept[kind]].sort(),
        `${kind} before`
      );
    }

    const before = await snapshotAll(database);
    const counted: Record<string, { cutoff: string; count: number }> = {};
    for (const kind of KINDS) counted[kind] = await call(database, 'retention_count', kind, true);
    assert.deepEqual(await snapshotAll(database), before, 'retention_count changed something');

    for (const kind of KINDS) {
      const expected = { cutoff: cutoffs[kind]!.date, count: seeded.expired[kind].length };
      assert.deepEqual(counted[kind], expected, `${kind} count`);

      const auditBefore = await database.superPool.query<{ id: string }>('SELECT max(id) AS id FROM audit_log');
      assert.deepEqual(await call(database, functionFor(kind), kind, true), expected, kind);
      assert.deepEqual(await remaining(database, kind, seeded), [...seeded.kept[kind]].sort(), `${kind} after`);

      const entries = await database.superPool.query(
        `SELECT action, actor_user_id, actor_label, target_user_id, details FROM audit_log
         WHERE id > $1 AND action = 'retention.purged'`,
        [auditBefore.rows[0]!.id]
      );
      assert.deepEqual(entries.rows, [{
        action: 'retention.purged', actor_user_id: null, actor_label: 'cli:retention', target_user_id: null,
        details: { kind, cutoff: expected.cutoff, count: expected.count }
      }], kind);
    }

    // Expired resident accounts are gone with their record; expired staff are placeholders.
    const erasedResident = seeded.expired.deactivated_residents[0]!;
    const residentRows = await database.superPool.query(
      'SELECT 1 FROM users WHERE id = $1 UNION ALL SELECT 1 FROM residents WHERE user_id = $1',
      [erasedResident]
    );
    assert.equal(residentRows.rowCount, 0);
    const staff = await database.superPool.query<{ username: string; erased: boolean; password_hash: string }>(
      `SELECT username, erased_at IS NOT NULL AS erased, password_hash FROM users
       WHERE id = ANY($1::uuid[]) ORDER BY id`,
      [seeded.expired.deactivated_staff]
    );
    assert.equal(staff.rowCount, 2);
    for (const row of staff.rows) {
      assert.match(row.username, /^geloescht-[0-9a-f]{8}$/);
      assert.equal(row.erased, true);
      assert.equal(row.password_hash, '!erased');
    }
    const erasures = await database.superPool.query(
      `SELECT actor_user_id, actor_label, target_user_id, details FROM audit_log
       WHERE action = 'account.erased' ORDER BY target_user_id`
    );
    const staffRoles = await database.superPool.query<{ id: string; role: string }>(
      'SELECT id, role FROM users WHERE id = ANY($1::uuid[])',
      [seeded.expired.deactivated_staff]
    );
    const roleOf = new Map(staffRoles.rows.map((row) => [row.id, row.role]));
    roleOf.set(erasedResident, 'resident');
    assert.deepEqual(
      erasures.rows,
      [erasedResident, ...seeded.expired.deactivated_staff].sort().map((id) => ({
        actor_user_id: null, actor_label: 'cli:retention', target_user_id: id, details: { role: roleOf.get(id) }
      }))
    );
  });
});

void test('a missing, zero, negative or refused placeholder period raises its code and changes nothing', async (context) => {
  const database = await createTestDatabase();
  context.after(database.close);

  const roomId = await insertRoom(database.superPool, 'Birke', 2);
  const lina = await insertResident(database.superPool, {
    username: 'lina.beispiel', firstName: 'Lina', familyName: 'Beispiel', roomId,
    deactivatedAt: '2020-01-01T12:00:00Z'
  });
  await database.superPool.query(
    `INSERT INTO presence_reports (resident_id, state, reported_at) VALUES ($1, 'left', '2020-01-01T10:00:00Z')`,
    [lina.residentId]
  );
  await insertUser(database.superPool, {
    username: 'erik.betreuer', role: 'educator', deactivatedAt: '2020-01-01T12:00:00Z'
  });

  const cases: { kind: Kind; prepare: () => Promise<void>; code: string; allow: boolean }[] = [];
  for (const kind of ['reports', 'deactivated_residents', 'deactivated_staff'] as const) {
    cases.push(
      {
        kind, code: 'AR001', allow: true,
        prepare: () => withRole(database.superPool, DATABASE_ROLES.owner, async (owner) => {
          await owner.query('DELETE FROM retention_periods WHERE kind = $1', [kind]);
        })
      },
      { kind, code: 'AR002', allow: true, prepare: () => setPeriod(database, kind, 0) },
      { kind, code: 'AR002', allow: true, prepare: () => setPeriod(database, kind, -5) },
      { kind, code: 'AR003', allow: false, prepare: () => setPeriod(database, kind, 30, 'placeholder') }
    );
  }

  for (const entry of cases) {
    await withRole(database.superPool, DATABASE_ROLES.owner, (owner) => owner.query(
      `INSERT INTO retention_periods (kind, days, status) VALUES ($1, 30, 'approved')
       ON CONFLICT (kind) DO UPDATE SET days = 30, status = 'approved'`,
      [entry.kind]
    ));
    await entry.prepare();
    const before = await snapshotAll(database);
    for (const name of [functionFor(entry.kind), 'retention_count'] as const) {
      await assert.rejects(
        call(database, name, entry.kind, entry.allow),
        { code: entry.code },
        `${name} ${entry.kind} ${entry.code}`
      );
    }
    assert.deepEqual(await snapshotAll(database), before, `${entry.kind} ${entry.code}`);
  }

  // With the flag, the same placeholder period works.
  await setPeriod(database, 'reports', 30, 'placeholder');
  assert.equal((await call(database, 'purge_expired', 'reports', true)).count, 1);
});

void test('each function refuses the kinds of the other, and nobody else may call them', async (context) => {
  const database = await createTestDatabase();
  context.after(database.close);

  await setPeriod(database, 'reports', 30);
  await setPeriod(database, 'deactivated_staff', 30);
  const before = await snapshotAll(database);
  await assert.rejects(call(database, 'purge_expired', 'deactivated_staff', false), { code: 'AR005' });
  await assert.rejects(call(database, 'erase_expired_accounts', 'reports', false), { code: 'AR005' });
  assert.deepEqual(await snapshotAll(database), before);

  for (const sql of [
    `SELECT * FROM purge_expired('reports', true)`,
    `SELECT * FROM erase_expired_accounts('deactivated_staff', true)`,
    `SELECT * FROM retention_count('reports', true)`,
    `SELECT * FROM retention_period('reports', true)`,
    `SELECT erase_account(gen_random_uuid(), NULL, 'cli:retention')`
  ]) {
    await assert.rejects(database.pool.query(sql), { code: '42501' }, sql);
  }
  for (const sql of [
    `SELECT erase_person(gen_random_uuid(), gen_random_uuid(), 'x')`,
    `SELECT * FROM retention_period('reports', true)`,
    `SELECT erase_account(gen_random_uuid(), NULL, 'cli:retention')`,
    `SELECT * FROM retention_cutoffs(now())`
  ]) {
    await assert.rejects(database.retentionPool.query(sql), { code: '42501' }, sql);
  }
});
