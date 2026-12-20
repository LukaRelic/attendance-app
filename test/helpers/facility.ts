import { randomBytes } from 'node:crypto';
import type { Pool } from 'pg';
import { createUser } from './app.ts';
import type { TestUser } from './app.ts';
import { withTransaction } from '../../src/db/pool.ts';
import { createResident } from '../../src/residents/repository.ts';
import type { Resident } from '../../src/residents/repository.ts';
import { createRoom } from '../../src/rooms/repository.ts';
import type { Room } from '../../src/rooms/repository.ts';

const SEEDED_RESIDENT_PASSWORD_HASH =
  '$argon2id$v=19$m=19456,t=2,p=1$DzguGUXHKJPA88bpEUqG9w$MYT42UhAki84+mpQ1O1X0SU5LRh5pTenRJxp81Wxiy8';

const FIRST_NAMES = ['Lina', 'Timo', 'Zoë', 'Aris'];
const FAMILY_NAMES = ['Beispiel', 'Muster', 'Probestein', 'Erfundner'];

export function createTestRoom(pool: Pool, position: number, name = `Zimmer ${position}`): Promise<Room> {
  return createRoom(pool, { name, position });
}

export async function createTestResident(
  pool: Pool,
  input: { roomId: string; username?: string; firstName?: string; familyName?: string }
): Promise<Resident> {
  const { resident } = await withTransaction(pool, (client) =>
    createResident(client, {
      username: input.username ?? `resident.${randomBytes(4).toString('hex')}`,
      firstName: input.firstName ?? 'Lina',
      familyName: input.familyName ?? 'Beispiel',
      roomId: input.roomId
    })
  );
  return resident;
}

export async function seedFacility(
  pool: Pool,
  sizes: { rooms?: number; residents?: number; educators?: number } = {}
): Promise<{ rooms: Room[]; residents: Resident[]; educators: TestUser[] }> {
  const roomCount = sizes.rooms ?? 100;
  const residentCount = sizes.residents ?? 200;
  const educatorCount = sizes.educators ?? 30;
  if (residentCount > 0 && roomCount === 0) {
    throw new RangeError('Residents require at least one room');
  }

  const rooms: Room[] = [];
  for (let position = 1; position <= roomCount; position += 1) {
    rooms.push(await createTestRoom(pool, position));
  }

  const residents = await withTransaction(pool, async (client) => {
    const seeded: Resident[] = [];
    for (let index = 0; index < residentCount; index += 1) {
      const username = `bewohner.${String(index + 1).padStart(3, '0')}`;
      const firstName = FIRST_NAMES[index % FIRST_NAMES.length]!;
      const familyName = FAMILY_NAMES[index % FAMILY_NAMES.length]!;
      const room = rooms[index % rooms.length]!;
      const accountResult = await client.query<{ id: string }>(
        `INSERT INTO users
          (username, role, password_hash, must_change_password)
         VALUES ($1, 'resident', $2, false)
         RETURNING id`,
        [username, SEEDED_RESIDENT_PASSWORD_HASH]
      );
      const userId = accountResult.rows[0]?.id;
      if (!userId) throw new Error('Seeded resident account insert returned no row');
      const residentResult = await client.query<{
        id: string;
        user_id: string;
        first_name: string;
        family_name: string;
        room_id: string;
      }>(
        `INSERT INTO residents (user_id, first_name, family_name, room_id)
         VALUES ($1, $2, $3, $4)
         RETURNING id, user_id, first_name, family_name, room_id`,
        [userId, firstName, familyName, room.id]
      );
      const row = residentResult.rows[0];
      if (!row) throw new Error('Seeded resident insert returned no row');
      seeded.push({
        id: row.id,
        userId: row.user_id,
        username,
        firstName: row.first_name,
        familyName: row.family_name,
        roomId: row.room_id
      });
    }
    return seeded;
  });

  const educators: TestUser[] = [];
  for (let index = 0; index < educatorCount; index += 1) {
    educators.push(await createUser(pool, {
      username: `educator.${String(index + 1).padStart(2, '0')}`,
      role: 'educator'
    }));
  }

  return { rooms, residents, educators };
}
