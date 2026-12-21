import type { PoolClient } from 'pg';
import {
  InvalidUsernameError,
  UsernameTakenError,
  createAccount
} from '../accounts/repository.ts';
import type { Queryable } from '../db/pool.ts';
import type { Room } from '../rooms/repository.ts';

export interface Resident {
  id: string;
  userId: string;
  username: string;
  firstName: string;
  familyName: string;
  roomId: string;
}

export class RoomNotFoundError extends Error {
  constructor() {
    super('Room not found');
    this.name = 'RoomNotFoundError';
  }
}

export class ResidentNotFoundError extends Error {
  constructor() {
    super('Resident not found');
    this.name = 'ResidentNotFoundError';
  }
}

interface ResidentRow {
  id: string;
  user_id: string;
  username: string;
  first_name: string;
  family_name: string;
  room_id: string;
}

function toResident(row: ResidentRow): Resident {
  return {
    id: row.id,
    userId: row.user_id,
    username: row.username,
    firstName: row.first_name,
    familyName: row.family_name,
    roomId: row.room_id
  };
}

export async function createResident(
  client: PoolClient,
  input: { username: string; firstName: string; familyName: string; roomId: string }
): Promise<{ resident: Resident; temporaryPassword: string }> {
  const room = await client.query<Pick<Room, 'id'>>(
    'SELECT id FROM rooms WHERE id = $1',
    [input.roomId]
  );
  if (!room.rows[0]) throw new RoomNotFoundError();

  const { account, temporaryPassword } = await createAccount(client, {
    username: input.username,
    role: 'resident'
  });
  const result = await client.query<Omit<ResidentRow, 'username'>>(
    `INSERT INTO residents (user_id, first_name, family_name, room_id)
     VALUES ($1, $2, $3, $4)
     RETURNING id, user_id, first_name, family_name, room_id`,
    [account.id, input.firstName, input.familyName, input.roomId]
  );
  const row = result.rows[0];
  if (!row) throw new Error('Resident insert returned no row');
  return {
    resident: toResident({ ...row, username: account.username }),
    temporaryPassword
  };
}

export async function findResidentById(db: Queryable, id: string): Promise<Resident | null> {
  const result = await db.query<ResidentRow>(
    `SELECT residents.id, residents.user_id, users.username,
       residents.first_name, residents.family_name, residents.room_id
     FROM residents
     JOIN users ON users.id = residents.user_id
     WHERE residents.id = $1`,
    [id]
  );
  const row = result.rows[0];
  return row ? toResident(row) : null;
}

/** Like findResidentById, but null when the resident's account is deactivated. */
export async function findActiveResidentById(db: Queryable, id: string): Promise<Resident | null> {
  const result = await db.query<ResidentRow>(
    `SELECT residents.id, residents.user_id, users.username,
       residents.first_name, residents.family_name, residents.room_id
     FROM residents
     JOIN users ON users.id = residents.user_id
     WHERE residents.id = $1 AND users.deactivated_at IS NULL`,
    [id]
  );
  const row = result.rows[0];
  return row ? toResident(row) : null;
}

export async function listResidentsByRoom(db: Queryable): Promise<Resident[]> {
  const result = await db.query<ResidentRow>(
    `SELECT residents.id, residents.user_id, users.username,
       residents.first_name, residents.family_name, residents.room_id
     FROM residents
     JOIN users ON users.id = residents.user_id
     JOIN rooms ON rooms.id = residents.room_id
     WHERE users.deactivated_at IS NULL
     ORDER BY rooms.position, residents.family_name, residents.first_name, residents.id`
  );
  return result.rows.map(toResident);
}

export async function renameResident(
  client: PoolClient,
  id: string,
  input: { firstName: string; familyName: string }
): Promise<{ kind: 'renamed'; userId: string } | { kind: 'unchanged' } | { kind: 'not_found' }> {
  const current = await client.query<{
    user_id: string;
    first_name: string;
    family_name: string;
  }>(
    `SELECT residents.user_id, residents.first_name, residents.family_name
     FROM residents
     JOIN users ON users.id = residents.user_id
     WHERE residents.id = $1 AND users.deactivated_at IS NULL
     FOR UPDATE OF residents`,
    [id]
  );
  const resident = current.rows[0];
  if (!resident) return { kind: 'not_found' };
  if (resident.first_name === input.firstName && resident.family_name === input.familyName) {
    return { kind: 'unchanged' };
  }

  await client.query(
    `UPDATE residents
     SET first_name = $2, family_name = $3, updated_at = now()
     WHERE id = $1`,
    [id, input.firstName, input.familyName]
  );
  return { kind: 'renamed', userId: resident.user_id };
}

export async function moveResident(
  client: PoolClient,
  residentId: string,
  roomId: string
): Promise<{ fromRoomId: string; toRoomId: string } | 'unchanged'> {
  const resident = await client.query<{ room_id: string }>(
    'SELECT room_id FROM residents WHERE id = $1 FOR UPDATE',
    [residentId]
  );
  const fromRoomId = resident.rows[0]?.room_id;
  if (!fromRoomId) throw new ResidentNotFoundError();
  if (fromRoomId === roomId) return 'unchanged';

  const room = await client.query('SELECT id FROM rooms WHERE id = $1', [roomId]);
  if (!room.rows[0]) throw new RoomNotFoundError();

  await client.query(
    'UPDATE residents SET room_id = $2, updated_at = now() WHERE id = $1',
    [residentId, roomId]
  );
  return { fromRoomId, toRoomId: roomId };
}

export { InvalidUsernameError, UsernameTakenError };
