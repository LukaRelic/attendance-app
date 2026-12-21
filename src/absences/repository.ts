import type { Pool } from 'pg';
import { recordAudit } from '../audit/audit.ts';
import { addDays } from '../check/check-day.ts';
import type { CheckDate } from '../check/check-day.ts';
import type { Queryable } from '../db/pool.ts';
import { withTransaction } from '../db/pool.ts';

export const MAX_RANGE_DAYS = 31;

export interface ExcusedAbsence {
  id: string;
  residentId: string;
  firstDate: CheckDate;
  lastDate: CheckDate;
}

export type RangeProblem = 'in_past' | 'reversed' | 'too_long';

/** Pure check: first >= openDate, last >= first, at most 31 dates. */
export function validateRange(first: CheckDate, last: CheckDate, openDate: CheckDate): RangeProblem | null {
  // YYYY-MM-DD strings compare like the dates they stand for.
  if (first < openDate) return 'in_past';
  if (last < first) return 'reversed';
  if (last > addDays(first, MAX_RANGE_DAYS - 1)) return 'too_long';
  return null;
}

export type RecordResult =
  | { kind: 'recorded'; id: string }
  | { kind: 'overlap' }
  | { kind: 'resident_not_found' };

export function recordAbsence(pool: Pool, input: {
  residentId: string; firstDate: CheckDate; lastDate: CheckDate; actorId: string; now: Date;
}): Promise<RecordResult> {
  return withTransaction(pool, async (client): Promise<RecordResult> => {
    // Locks the resident, so two records for one resident run one after the other.
    const resident = await client.query<{ id: string; user_id: string }>(
      `SELECT residents.id, residents.user_id
       FROM residents
       JOIN users ON users.id = residents.user_id
       WHERE residents.id = $1 AND users.deactivated_at IS NULL
       FOR NO KEY UPDATE OF residents`,
      [input.residentId]
    );
    const residentRow = resident.rows[0];
    if (!residentRow) return { kind: 'resident_not_found' };

    const overlap = await client.query(
      `SELECT 1 FROM excused_absences
       WHERE resident_id = $1 AND cancelled_at IS NULL
         AND first_date <= $3 AND last_date >= $2
       LIMIT 1`,
      [input.residentId, input.firstDate, input.lastDate]
    );
    if (overlap.rowCount !== 0) return { kind: 'overlap' };

    const inserted = await client.query<{ id: string }>(
      `INSERT INTO excused_absences (resident_id, first_date, last_date, created_by, created_at)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id`,
      [input.residentId, input.firstDate, input.lastDate, input.actorId, input.now]
    );
    const id = inserted.rows[0]?.id;
    if (!id) throw new Error('Absence insert returned no row');

    await recordAudit(client, {
      action: 'absence.excused',
      actorUserId: input.actorId,
      targetUserId: residentRow.user_id,
      details: {
        residentId: input.residentId,
        absenceId: String(id),
        firstDate: input.firstDate,
        lastDate: input.lastDate
      }
    });
    return { kind: 'recorded', id: String(id) };
  });
}

export type CancelResult =
  | { kind: 'cancelled'; residentId: string }
  | { kind: 'unchanged'; residentId: string }
  | { kind: 'ended'; residentId: string }
  | { kind: 'over'; residentId: string }
  | { kind: 'not_found' };

/**
 * Takes back the days from the open check on. A range with no past day is
 * cancelled as a whole. A running range keeps its past days and ends the day
 * before the open check.
 */
export function cancelAbsence(pool: Pool, input: {
  absenceId: string; actorId: string; openDate: CheckDate; now: Date;
}): Promise<CancelResult> {
  return withTransaction(pool, async (client): Promise<CancelResult> => {
    const absence = await client.query<{
      resident_id: string;
      user_id: string;
      first_date: CheckDate;
      last_date: CheckDate;
      cancelled_at: Date | null;
    }>(
      `SELECT excused_absences.resident_id, residents.user_id,
         to_char(excused_absences.first_date, 'YYYY-MM-DD') AS first_date,
         to_char(excused_absences.last_date, 'YYYY-MM-DD') AS last_date,
         excused_absences.cancelled_at
       FROM excused_absences
       JOIN residents ON residents.id = excused_absences.resident_id
       JOIN users ON users.id = residents.user_id
       WHERE excused_absences.id = $1 AND users.deactivated_at IS NULL
       FOR UPDATE OF excused_absences`,
      [input.absenceId]
    );
    const row = absence.rows[0];
    if (!row) return { kind: 'not_found' };
    const residentId = row.resident_id;
    if (row.cancelled_at !== null) return { kind: 'unchanged', residentId };
    if (row.last_date < input.openDate) return { kind: 'over', residentId };

    if (row.first_date < input.openDate) {
      const lastDate = addDays(input.openDate, -1);
      await client.query(
        `UPDATE excused_absences SET last_date = $2, ended_by = $3, ended_at = $4
         WHERE id = $1`,
        [input.absenceId, lastDate, input.actorId, input.now]
      );
      await recordAudit(client, {
        action: 'absence.ended',
        actorUserId: input.actorId,
        targetUserId: row.user_id,
        details: { residentId, absenceId: input.absenceId, lastDate }
      });
      return { kind: 'ended', residentId };
    }

    await client.query(
      `UPDATE excused_absences SET cancelled_by = $2, cancelled_at = $3
       WHERE id = $1`,
      [input.absenceId, input.actorId, input.now]
    );
    await recordAudit(client, {
      action: 'absence.cancelled',
      actorUserId: input.actorId,
      targetUserId: row.user_id,
      details: { residentId, absenceId: input.absenceId }
    });
    return { kind: 'cancelled', residentId };
  });
}

/** Ranges not cancelled with last_date >= openDate, by first_date. */
export async function listCurrentAndUpcoming(
  db: Queryable,
  residentId: string,
  openDate: CheckDate
): Promise<ExcusedAbsence[]> {
  const result = await db.query<{ id: string; resident_id: string; first_date: string; last_date: string }>(
    `SELECT id, resident_id,
       to_char(first_date, 'YYYY-MM-DD') AS first_date,
       to_char(last_date, 'YYYY-MM-DD') AS last_date
     FROM excused_absences
     WHERE resident_id = $1 AND cancelled_at IS NULL AND last_date >= $2
     ORDER BY first_date, id`,
    [residentId, openDate]
  );
  return result.rows.map((row) => ({
    id: String(row.id),
    residentId: row.resident_id,
    firstDate: row.first_date,
    lastDate: row.last_date
  }));
}
