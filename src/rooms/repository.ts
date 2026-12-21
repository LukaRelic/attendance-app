import type { Queryable } from '../db/pool.ts';
import { normalizeWhitespace } from '../text/normalize-whitespace.ts';

export interface Room {
  id: string;
  name: string;
  position: number;
}

export class RoomNameTakenError extends Error {
  constructor() {
    super('Room name is already taken');
    this.name = 'RoomNameTakenError';
  }
}

export class RoomPositionTakenError extends Error {
  constructor() {
    super('Room position is already taken');
    this.name = 'RoomPositionTakenError';
  }
}

export function normalizeRoomName(input: string): string {
  return normalizeWhitespace(input.normalize('NFC'));
}

export function isValidRoomName(normalized: string): boolean {
  return [...normalized].length >= 1 &&
    [...normalized].length <= 40 &&
    !/\p{C}/u.test(normalized);
}

export function parsePosition(input: string): number | null {
  if (!/^\d{1,4}$/.test(input)) return null;
  const position = Number(input);
  return position >= 1 && position <= 9999 ? position : null;
}

function isUniqueConflict(error: unknown, constraint: string): boolean {
  return typeof error === 'object' && error !== null &&
    'code' in error && error.code === '23505' &&
    'constraint' in error && error.constraint === constraint;
}

export async function createRoom(
  db: Queryable,
  input: { name: string; position: number }
): Promise<Room> {
  try {
    const result = await db.query<Room>(
      `INSERT INTO rooms (name, position) VALUES ($1, $2)
       RETURNING id, name, position`,
      [input.name, input.position]
    );
    const room = result.rows[0];
    if (!room) throw new Error('Room insert returned no row');
    return room;
  } catch (error) {
    if (isUniqueConflict(error, 'rooms_name_key')) throw new RoomNameTakenError();
    if (isUniqueConflict(error, 'rooms_position_key')) throw new RoomPositionTakenError();
    throw error;
  }
}

export type UpdateResult = { kind: 'updated' } | { kind: 'unchanged' } | { kind: 'not_found' };

export async function updateRoom(
  db: Queryable,
  id: string,
  input: { name: string; position: number }
): Promise<UpdateResult> {
  const current = await db.query<Room>(
    'SELECT id, name, position FROM rooms WHERE id = $1 FOR UPDATE',
    [id]
  );
  const room = current.rows[0];
  if (!room) return { kind: 'not_found' };
  if (room.name === input.name && room.position === input.position) return { kind: 'unchanged' };

  try {
    await db.query(
      'UPDATE rooms SET name = $2, position = $3 WHERE id = $1',
      [id, input.name, input.position]
    );
  } catch (error) {
    if (isUniqueConflict(error, 'rooms_name_key')) throw new RoomNameTakenError();
    if (isUniqueConflict(error, 'rooms_position_key')) throw new RoomPositionTakenError();
    throw error;
  }
  return { kind: 'updated' };
}

export async function findRoomById(db: Queryable, id: string): Promise<Room | null> {
  const result = await db.query<Room>(
    'SELECT id, name, position FROM rooms WHERE id = $1',
    [id]
  );
  return result.rows[0] ?? null;
}

export async function listRooms(db: Queryable): Promise<Room[]> {
  const result = await db.query<Room>(
    'SELECT id, name, position FROM rooms ORDER BY position'
  );
  return result.rows;
}
