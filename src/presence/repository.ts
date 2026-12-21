import type { Pool, PoolClient } from 'pg';
import { recordAudit, recordRefusal } from '../audit/audit.ts';
import type { CheckDate } from '../check/check-day.ts';
import type { Queryable } from '../db/pool.ts';
import { withTransaction } from '../db/pool.ts';

export type ReportState = 'left' | 'returned';
export const REPORT_STATES: readonly ReportState[] = ['left', 'returned'];
export const REPORTS_PER_HOUR = 30;
export const HISTORY_DAYS = 7;

export interface PresenceReport { state: ReportState; reportedAt: Date }
export interface ResidentRef { id: string; userId: string }

export type ReportResult =
  | { kind: 'stored' }
  | { kind: 'unchanged' }
  | { kind: 'rate_limited' }
  | { kind: 'no_resident' };

interface ReportRow {
  state: ReportState;
  reported_at: Date;
}

function toReport(row: ReportRow): PresenceReport {
  return { state: row.state, reportedAt: row.reported_at };
}

export async function findResidentByUserId(db: Queryable, userId: string): Promise<ResidentRef | null> {
  const result = await db.query<{ id: string; user_id: string }>(
    'SELECT id, user_id FROM residents WHERE user_id = $1',
    [userId]
  );
  const row = result.rows[0];
  return row ? { id: row.id, userId: row.user_id } : null;
}

/**
 * Stores a resident's own report (design section 4) in one transaction.
 * The time always comes from the caller's clock, never from the request.
 */
export function storeReport(
  pool: Pool,
  input: { userId: string; state: ReportState; now: Date }
): Promise<ReportResult> {
  return withTransaction(pool, async (client): Promise<ReportResult> => {
    // Serialises the reports of one resident. FOR NO KEY UPDATE doesn't
    // conflict with the KEY SHARE lock that inserting a mark takes.
    const locked = await client.query<{ id: string; user_id: string }>(
      'SELECT id, user_id FROM residents WHERE user_id = $1 FOR NO KEY UPDATE',
      [input.userId]
    );
    const row = locked.rows[0];
    if (!row) return { kind: 'no_resident' };
    const resident: ResidentRef = { id: row.id, userId: row.user_id };

    const latest = await findLatestReport(client, resident.id, input.now);
    if (latest?.state === input.state) return { kind: 'unchanged' };

    const recent = await client.query<{ count: number }>(
      `SELECT count(*)::int AS count FROM presence_reports
       WHERE resident_id = $1 AND reported_at > $2::timestamptz - interval '1 hour'`,
      [resident.id, input.now]
    );
    if ((recent.rows[0]?.count ?? 0) >= REPORTS_PER_HOUR) {
      await recordRefusal(client, {
        action: 'presence.rate_limited',
        actorUserId: resident.userId,
        details: { residentId: resident.id }
      });
      return { kind: 'rate_limited' };
    }

    await client.query(
      'INSERT INTO presence_reports (resident_id, state, reported_at) VALUES ($1, $2, $3)',
      [resident.id, input.state, input.now]
    );
    await recordFirstReportAfterReset(client, resident);
    return { kind: 'stored' };
  });
}

/**
 * Writes `presence.reported_after_reset` for the first report after the
 * newest password reset (design section 5). Compares audit IDs, not times.
 */
async function recordFirstReportAfterReset(client: PoolClient, resident: ResidentRef): Promise<void> {
  const reset = await client.query<{ id: string; actor_user_id: string | null; actor_label: string | null }>(
    `SELECT id, actor_user_id, actor_label FROM audit_log
     WHERE action = 'password.reset' AND target_user_id = $1
     ORDER BY id DESC LIMIT 1`,
    [resident.userId]
  );
  const latestReset = reset.rows[0];
  if (!latestReset) return;

  const alreadyRecorded = await client.query(
    `SELECT 1 FROM audit_log
     WHERE action = 'presence.reported_after_reset' AND target_user_id = $1 AND id > $2
     LIMIT 1`,
    [resident.userId, latestReset.id]
  );
  if (alreadyRecorded.rowCount !== 0) return;

  const details: Record<string, string> = { residentId: resident.id };
  if (latestReset.actor_user_id) {
    details.resetByUserId = latestReset.actor_user_id;
  } else if (latestReset.actor_label) {
    details.resetByLabel = latestReset.actor_label;
  }
  await recordAudit(client, {
    action: 'presence.reported_after_reset',
    actorUserId: resident.userId,
    targetUserId: resident.userId,
    details
  });
}

export async function findLatestReport(db: Queryable, residentId: string, now: Date): Promise<PresenceReport | null> {
  const result = await db.query<ReportRow>(
    `SELECT state, reported_at FROM presence_reports
     WHERE resident_id = $1
       AND reported_at >= (
         SELECT cutoff_at FROM retention_cutoffs($2::timestamptz) WHERE kind = 'reports'
       )
     ORDER BY reported_at DESC, id DESC
     LIMIT 1`,
    [residentId, now]
  );
  const row = result.rows[0];
  return row ? toReport(row) : null;
}

/** Reports with reported_at >= since, newest first (reported_at DESC, id DESC). */
export async function listReportsSince(
  db: Queryable,
  residentId: string,
  since: Date,
  now: Date
): Promise<PresenceReport[]> {
  const result = await db.query<ReportRow>(
    `SELECT state, reported_at FROM presence_reports
     WHERE resident_id = $1 AND reported_at >= $2
       AND reported_at >= (
         SELECT cutoff_at FROM retention_cutoffs($3::timestamptz) WHERE kind = 'reports'
       )
     ORDER BY reported_at DESC, id DESC`,
    [residentId, since, now]
  );
  return result.rows.map(toReport);
}

/** The resident's mark in one check, without the educator. */
export async function findMarkForResident(
  db: Queryable,
  residentId: string,
  checkDate: CheckDate
): Promise<{ state: 'present' | 'absent'; markedAt: Date } | null> {
  const result = await db.query<{ state: 'present' | 'absent'; marked_at: Date }>(
    'SELECT state, marked_at FROM attendance_marks WHERE resident_id = $1 AND check_date = $2',
    [residentId, checkDate]
  );
  const row = result.rows[0];
  return row ? { state: row.state, markedAt: row.marked_at } : null;
}
