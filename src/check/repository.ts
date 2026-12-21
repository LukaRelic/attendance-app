import type { Pool, PoolClient } from 'pg';
import { recordAudit } from '../audit/audit.ts';
import type { Queryable } from '../db/pool.ts';
import { withTransaction } from '../db/pool.ts';
import type { Room } from '../rooms/repository.ts';
import type { CheckDate } from './check-day.ts';

export type MarkState = 'present' | 'absent';
export type ReasonCode = 'mistap' | 'returned_later' | 'other';

export const MARK_STATES: readonly MarkState[] = ['present', 'absent'];
export const REASON_CODES: readonly ReasonCode[] = ['mistap', 'returned_later', 'other'];

export interface SavedMark {
  state: MarkState;
  version: number;
  markedBy: string;
  markedByUsername: string;
  markedAt: Date;
}

export type MarkResult =
  | { kind: 'saved'; roomId: string; firstMark: boolean }
  | { kind: 'unchanged'; roomId: string }
  | { kind: 'conflict'; roomId: string; current: SavedMark | null }
  | { kind: 'reason_required' }
  | { kind: 'resident_not_found' };

export interface MarkInput {
  checkDate: CheckDate;
  residentId: string;
  state: MarkState;
  seenVersion: number;
  reason: ReasonCode | null;
  educatorId: string;
  now: Date;
}

interface MarkRow {
  state: MarkState;
  version: number;
  marked_by: string;
  marked_by_username: string;
  marked_at: Date;
}

function toSavedMark(row: MarkRow): SavedMark {
  return {
    state: row.state,
    version: row.version,
    markedBy: row.marked_by,
    markedByUsername: row.marked_by_username,
    markedAt: row.marked_at
  };
}

async function lockMark(client: PoolClient, checkDate: CheckDate, residentId: string): Promise<SavedMark | null> {
  const result = await client.query<MarkRow>(
    `SELECT attendance_marks.state, attendance_marks.version, attendance_marks.marked_by,
       users.username AS marked_by_username, attendance_marks.marked_at
     FROM attendance_marks
     JOIN users ON users.id = attendance_marks.marked_by
     WHERE attendance_marks.check_date = $1 AND attendance_marks.resident_id = $2
     FOR UPDATE OF attendance_marks`,
    [checkDate, residentId]
  );
  const row = result.rows[0];
  return row ? toSavedMark(row) : null;
}

/**
 * Saves a tap (design section 9) in one transaction. The caller has already
 * checked that the check for `checkDate` is open.
 */
export function applyMark(pool: Pool, input: MarkInput): Promise<MarkResult> {
  return withTransaction(pool, async (client): Promise<MarkResult> => {
    const resident = await client.query<{ room_id: string; user_id: string }>(
      `SELECT residents.room_id, residents.user_id
       FROM residents
       JOIN users AS resident_user
         ON resident_user.id = residents.user_id AND resident_user.deactivated_at IS NULL
       WHERE residents.id = $1`,
      [input.residentId]
    );
    const residentRow = resident.rows[0];
    if (!residentRow) return { kind: 'resident_not_found' };
    const roomId = residentRow.room_id;

    let current = await lockMark(client, input.checkDate, input.residentId);

    if (!current && input.seenVersion === 0) {
      const inserted = await client.query(
        `INSERT INTO attendance_marks (check_date, resident_id, state, version, marked_by, marked_at)
         VALUES ($1, $2, $3, 1, $4, $5)
         ON CONFLICT DO NOTHING
         RETURNING version`,
        [input.checkDate, input.residentId, input.state, input.educatorId, input.now]
      );
      if (inserted.rowCount === 1) return { kind: 'saved', roomId, firstMark: true };
      // Another educator saved the first mark in the meantime.
      current = await lockMark(client, input.checkDate, input.residentId);
    }

    if (current && current.state === input.state) return { kind: 'unchanged', roomId };
    if (!current || current.version !== input.seenVersion) {
      return { kind: 'conflict', roomId, current };
    }
    if (!input.reason) return { kind: 'reason_required' };

    const updated = await client.query(
      `UPDATE attendance_marks
       SET state = $3, version = version + 1, marked_by = $4, marked_at = $5
       WHERE check_date = $1 AND resident_id = $2 AND version = $6`,
      [input.checkDate, input.residentId, input.state, input.educatorId, input.now, input.seenVersion]
    );
    if (updated.rowCount !== 1) throw new Error('Locked mark was not updated');
    await client.query(
      `INSERT INTO attendance_corrections
        (check_date, resident_id, from_state, to_state, reason,
         previous_marked_by, corrected_by, corrected_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        input.checkDate,
        input.residentId,
        current.state,
        input.state,
        input.reason,
        current.markedBy,
        input.educatorId,
        input.now
      ]
    );
    await recordAudit(client, {
      action: 'attendance.corrected',
      actorUserId: input.educatorId,
      targetUserId: residentRow.user_id,
      details: {
        residentId: input.residentId,
        checkDate: input.checkDate,
        reason: input.reason
      }
    });
    return { kind: 'saved', roomId, firstMark: false };
  });
}

export interface RoomResidentMark {
  residentId: string;
  firstName: string;
  familyName: string;
  mark: SavedMark | null;
  latestReport: LatestReport | null;
  excusedUntil: CheckDate | null;
}

export interface LatestReport {
  state: 'left' | 'returned';
  reportedAt: Date;
}

export interface CheckOverviewRoom {
  id: string;
  name: string;
  position: number;
  residents: {
    id: string;
    firstName: string;
    familyName: string;
    state: MarkState | null;
    latestReport: LatestReport | null;
    excusedUntil: CheckDate | null;
  }[];
}

/** Current room membership and marks for one check date, including empty rooms. */
export async function listCheckOverview(db: Queryable, checkDate: CheckDate, now: Date): Promise<CheckOverviewRoom[]> {
  const result = await db.query<{
    room_id: string;
    room_name: string;
    position: number;
    resident_id: string | null;
    first_name: string | null;
    family_name: string | null;
    state: MarkState | null;
    report_state: LatestReport['state'] | null;
    reported_at: Date | null;
    excused_until: CheckDate | null;
  }>(
    `SELECT rooms.id AS room_id, rooms.name AS room_name, rooms.position,
       residents.id AS resident_id, residents.first_name, residents.family_name,
       attendance_marks.state, latest_report.state AS report_state,
       latest_report.reported_at, excused.last_date AS excused_until
     FROM rooms
     LEFT JOIN (
       residents
       JOIN users AS resident_user
         ON resident_user.id = residents.user_id AND resident_user.deactivated_at IS NULL
     ) ON residents.room_id = rooms.id
     LEFT JOIN attendance_marks
       ON attendance_marks.check_date = $1 AND attendance_marks.resident_id = residents.id
     LEFT JOIN LATERAL (
       SELECT state, reported_at FROM presence_reports
       WHERE resident_id = residents.id
         AND reported_at >= (
           SELECT cutoff_at FROM retention_cutoffs($2::timestamptz) WHERE kind = 'reports'
         )
       ORDER BY reported_at DESC, id DESC
       LIMIT 1
     ) latest_report ON TRUE
     LEFT JOIN LATERAL (
       SELECT to_char(last_date, 'YYYY-MM-DD') AS last_date FROM excused_absences
       WHERE resident_id = residents.id AND cancelled_at IS NULL
         AND first_date <= $1 AND last_date >= $1
       LIMIT 1
     ) excused ON TRUE
     ORDER BY rooms.position, residents.family_name, residents.first_name, residents.id`,
    [checkDate, now]
  );
  const rooms = new Map<string, CheckOverviewRoom>();
  for (const row of result.rows) {
    let room = rooms.get(row.room_id);
    if (!room) {
      room = { id: row.room_id, name: row.room_name, position: row.position, residents: [] };
      rooms.set(row.room_id, room);
    }
    if (row.resident_id !== null && row.first_name !== null && row.family_name !== null) {
      room.residents.push({
        id: row.resident_id,
        firstName: row.first_name,
        familyName: row.family_name,
        state: row.state,
        latestReport: row.report_state === null || row.reported_at === null
          ? null
          : { state: row.report_state, reportedAt: row.reported_at },
        excusedUntil: row.excused_until
      });
    }
  }
  return [...rooms.values()];
}

/** The room's current residents by family name and first name, with their mark for the date. */
export async function listRoomMarks(
  db: Queryable,
  checkDate: CheckDate,
  roomId: string,
  now: Date
): Promise<RoomResidentMark[]> {
  const result = await db.query<{
    id: string;
    first_name: string;
    family_name: string;
    state: MarkState | null;
    version: number | null;
    marked_by: string | null;
    marked_by_username: string | null;
    marked_at: Date | null;
    report_state: LatestReport['state'] | null;
    reported_at: Date | null;
    excused_until: CheckDate | null;
  }>(
    `SELECT residents.id, residents.first_name, residents.family_name,
       attendance_marks.state, attendance_marks.version, attendance_marks.marked_by,
       users.username AS marked_by_username, attendance_marks.marked_at,
       latest_report.state AS report_state, latest_report.reported_at,
       excused.last_date AS excused_until
     FROM residents
     JOIN users AS resident_user
       ON resident_user.id = residents.user_id AND resident_user.deactivated_at IS NULL
     LEFT JOIN attendance_marks
       ON attendance_marks.resident_id = residents.id AND attendance_marks.check_date = $1
     LEFT JOIN users ON users.id = attendance_marks.marked_by
     LEFT JOIN LATERAL (
       SELECT state, reported_at FROM presence_reports
       WHERE resident_id = residents.id
         AND reported_at >= (
           SELECT cutoff_at FROM retention_cutoffs($3::timestamptz) WHERE kind = 'reports'
         )
       ORDER BY reported_at DESC, id DESC
       LIMIT 1
     ) latest_report ON TRUE
     LEFT JOIN LATERAL (
       SELECT to_char(last_date, 'YYYY-MM-DD') AS last_date FROM excused_absences
       WHERE resident_id = residents.id AND cancelled_at IS NULL
         AND first_date <= $1 AND last_date >= $1
       LIMIT 1
     ) excused ON TRUE
     WHERE residents.room_id = $2
     ORDER BY residents.family_name, residents.first_name, residents.id`,
    [checkDate, roomId, now]
  );
  return result.rows.map((row) => ({
    residentId: row.id,
    firstName: row.first_name,
    familyName: row.family_name,
    mark: row.state === null
      ? null
      : toSavedMark({
        state: row.state,
        version: row.version!,
        marked_by: row.marked_by!,
        marked_by_username: row.marked_by_username!,
        marked_at: row.marked_at!
      }),
    latestReport: row.report_state === null || row.reported_at === null
      ? null
      : { state: row.report_state, reportedAt: row.reported_at },
    excusedUntil: row.excused_until
  }));
}

/** The rooms just before and after the given position, without wrap-around. */
export async function findNeighbourRooms(
  db: Queryable,
  position: number
): Promise<{ previous: Room | null; next: Room | null }> {
  const previous = await db.query<Room>(
    'SELECT id, name, position FROM rooms WHERE position < $1 ORDER BY position DESC LIMIT 1',
    [position]
  );
  const next = await db.query<Room>(
    'SELECT id, name, position FROM rooms WHERE position > $1 ORDER BY position LIMIT 1',
    [position]
  );
  return { previous: previous.rows[0] ?? null, next: next.rows[0] ?? null };
}

/** Whether the room has a current resident without a mark for the date. */
export async function roomHasUnchecked(db: Queryable, checkDate: CheckDate, roomId: string): Promise<boolean> {
  const result = await db.query(
    `SELECT 1 FROM residents
     JOIN users AS resident_user
      ON resident_user.id = residents.user_id AND resident_user.deactivated_at IS NULL
     WHERE residents.room_id = $2
       AND NOT EXISTS (
         SELECT 1 FROM attendance_marks
         WHERE attendance_marks.check_date = $1 AND attendance_marks.resident_id = residents.id
       )
     LIMIT 1`,
    [checkDate, roomId]
  );
  return result.rowCount === 1;
}

/**
 * The first room after the given room by position that still has a current
 * resident without a mark for the date, without wrap-around.
 */
export async function findNextRoomWithUnchecked(
  db: Queryable,
  checkDate: CheckDate,
  afterRoomId: string
): Promise<Room | null> {
  const result = await db.query<Room>(
    `SELECT rooms.id, rooms.name, rooms.position FROM rooms
     WHERE rooms.position > (SELECT position FROM rooms WHERE id = $2)
       AND EXISTS (
         SELECT 1 FROM residents
         JOIN users AS resident_user
           ON resident_user.id = residents.user_id AND resident_user.deactivated_at IS NULL
         WHERE residents.room_id = rooms.id
           AND NOT EXISTS (
             SELECT 1 FROM attendance_marks
             WHERE attendance_marks.check_date = $1 AND attendance_marks.resident_id = residents.id
           )
       )
     ORDER BY rooms.position
     LIMIT 1`,
    [checkDate, afterRoomId]
  );
  return result.rows[0] ?? null;
}
