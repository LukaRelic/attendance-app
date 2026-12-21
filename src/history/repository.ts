import type { Queryable } from '../db/pool.ts';
import { CHECK_CLOSES_AT_HOUR, CHECK_TIME_ZONE } from '../check/check-day.ts';
import type { CheckDate } from '../check/check-day.ts';
import type { MarkState, ReasonCode, SavedMark } from '../check/repository.ts';

export interface HistoryResident {
  id: string;
  firstName: string;
  familyName: string;
  deactivated: boolean;
  mark: SavedMark | null;
  excusedUntil: CheckDate | null;
}

export interface HistoryRoom {
  id: string;
  name: string;
  position: number;
  residents: HistoryResident[];
}

/**
 * Every room by position with the residents in it now (design section 11).
 * A resident is listed if they have a mark on `date`, or if their record
 * existed before that check closed and they weren't deactivated before it
 * opened. The window is the one of checkWindow(date), computed in the
 * database so that every calendar date works.
 */
export async function listHistory(db: Queryable, date: CheckDate, now: Date): Promise<HistoryRoom[]> {
  const result = await db.query<{
    room_id: string;
    room_name: string;
    position: number;
    resident_id: string | null;
    first_name: string | null;
    family_name: string | null;
    deactivated: boolean | null;
    state: MarkState | null;
    version: number | null;
    marked_by: string | null;
    marked_by_username: string | null;
    marked_at: Date | null;
    excused_until: CheckDate | null;
  }>(
    `WITH check_window AS (
       SELECT ($1::date + make_interval(hours => $3::int)) AT TIME ZONE $4 AS check_start,
         ($1::date + 1 + make_interval(hours => $3::int)) AT TIME ZONE $4 AS check_end
     )
     SELECT rooms.id AS room_id, rooms.name AS room_name, rooms.position,
       residents.id AS resident_id, residents.first_name, residents.family_name,
       resident_user.deactivated_at IS NOT NULL AS deactivated,
       attendance_marks.state, attendance_marks.version, attendance_marks.marked_by,
       marker.username AS marked_by_username, attendance_marks.marked_at,
       excused.last_date AS excused_until
     FROM rooms
     CROSS JOIN check_window
     LEFT JOIN (
       residents
       JOIN users AS resident_user ON resident_user.id = residents.user_id
       LEFT JOIN attendance_marks
         ON attendance_marks.check_date = $1 AND attendance_marks.resident_id = residents.id
     ) ON residents.room_id = rooms.id
       AND (
         attendance_marks.resident_id IS NOT NULL
         OR (
           residents.created_at < check_window.check_end
           AND (
             resident_user.deactivated_at IS NULL
             OR resident_user.deactivated_at >= check_window.check_start
           )
         )
       )
     LEFT JOIN users AS marker ON marker.id = attendance_marks.marked_by
     LEFT JOIN LATERAL (
       SELECT to_char(last_date, 'YYYY-MM-DD') AS last_date FROM excused_absences
       WHERE resident_id = residents.id AND cancelled_at IS NULL
         AND first_date <= $1 AND last_date >= $1
         AND last_date >= (
           SELECT cutoff_date FROM retention_cutoffs($2::timestamptz) WHERE kind = 'excuses'
         )
       LIMIT 1
     ) excused ON TRUE
     ORDER BY rooms.position, residents.family_name, residents.first_name, residents.id`,
    [date, now, CHECK_CLOSES_AT_HOUR, CHECK_TIME_ZONE]
  );

  const rooms = new Map<string, HistoryRoom>();
  for (const row of result.rows) {
    let room = rooms.get(row.room_id);
    if (!room) {
      room = { id: row.room_id, name: row.room_name, position: row.position, residents: [] };
      rooms.set(row.room_id, room);
    }
    if (row.resident_id === null || row.first_name === null || row.family_name === null) continue;
    room.residents.push({
      id: row.resident_id,
      firstName: row.first_name,
      familyName: row.family_name,
      deactivated: row.deactivated === true,
      mark: row.state === null
        ? null
        : {
          state: row.state,
          version: row.version!,
          markedBy: row.marked_by!,
          markedByUsername: row.marked_by_username!,
          markedAt: row.marked_at!
        },
      excusedUntil: row.excused_until
    });
  }
  return [...rooms.values()];
}

export interface HistoryCorrection {
  residentId: string;
  firstName: string;
  familyName: string;
  fromState: MarkState;
  toState: MarkState;
  reason: ReasonCode;
  previousMarkedByUsername: string;
  correctedByUsername: string;
  correctedAt: Date;
}

/** Ordered by corrected_at, id. */
export async function listCorrections(db: Queryable, date: CheckDate, now: Date): Promise<HistoryCorrection[]> {
  const result = await db.query<{
    resident_id: string;
    first_name: string;
    family_name: string;
    from_state: MarkState;
    to_state: MarkState;
    reason: ReasonCode;
    previous_marked_by_username: string;
    corrected_by_username: string;
    corrected_at: Date;
  }>(
    `SELECT attendance_corrections.resident_id, residents.first_name, residents.family_name,
       attendance_corrections.from_state, attendance_corrections.to_state,
       attendance_corrections.reason,
       previous_user.username AS previous_marked_by_username,
       correcting_user.username AS corrected_by_username,
       attendance_corrections.corrected_at
     FROM attendance_corrections
     JOIN residents ON residents.id = attendance_corrections.resident_id
     JOIN users AS previous_user ON previous_user.id = attendance_corrections.previous_marked_by
     JOIN users AS correcting_user ON correcting_user.id = attendance_corrections.corrected_by
     WHERE attendance_corrections.check_date = $1
       AND attendance_corrections.check_date >= (
         SELECT cutoff_date FROM retention_cutoffs($2::timestamptz) WHERE kind = 'corrections'
       )
     ORDER BY attendance_corrections.corrected_at, attendance_corrections.id`,
    [date, now]
  );
  return result.rows.map((row) => ({
    residentId: row.resident_id,
    firstName: row.first_name,
    familyName: row.family_name,
    fromState: row.from_state,
    toState: row.to_state,
    reason: row.reason,
    previousMarkedByUsername: row.previous_marked_by_username,
    correctedByUsername: row.corrected_by_username,
    correctedAt: row.corrected_at
  }));
}
