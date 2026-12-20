import assert from 'node:assert/strict';
import test from 'node:test';
import { createAccount } from '../../src/accounts/repository.ts';
import {
  createResident,
  findResidentById,
  listResidentsByRoom,
  moveResident,
  RoomNotFoundError,
  UsernameTakenError
} from '../../src/residents/repository.ts';
import {
  createRoom,
  listRooms,
  RoomNameTakenError,
  RoomPositionTakenError
} from '../../src/rooms/repository.ts';
import { verifyPassword } from '../../src/auth/passwords.ts';
import { withTransaction } from '../../src/db/pool.ts';
import { createTestDatabase } from '../helpers/db.ts';

void test('room and resident repositories preserve constraints and transactional creation', async (context) => {
  const database = await createTestDatabase();
  context.after(database.close);

  const laterRoom = await createRoom(database.pool, { name: 'Zimmer Zwei', position: 2 });
  const earlierRoom = await createRoom(database.pool, { name: 'Zimmer Eins', position: 1 });
  await assert.rejects(
    createRoom(database.pool, { name: 'Zimmer Eins', position: 3 }),
    RoomNameTakenError
  );
  await assert.rejects(
    createRoom(database.pool, { name: 'Zimmer Drei', position: 2 }),
    RoomPositionTakenError
  );
  assert.deepEqual((await listRooms(database.pool)).map((room) => room.id), [
    earlierRoom.id,
    laterRoom.id
  ]);

  const created = await withTransaction(database.pool, (client) =>
    createResident(client, {
      username: 'lina.beispiel',
      firstName: 'Lina',
      familyName: 'Beispiel',
      roomId: laterRoom.id
    })
  );
  assert.equal(created.resident.roomId, laterRoom.id);
  assert.equal(created.resident.username, 'lina.beispiel');
  const account = await database.pool.query<{
    role: string;
    password_hash: string;
    must_change_password: boolean;
  }>(
    'SELECT role, password_hash, must_change_password FROM users WHERE id = $1',
    [created.resident.userId]
  );
  assert.equal(account.rows[0]?.role, 'resident');
  assert.equal(account.rows[0]?.must_change_password, true);
  assert.equal(
    await verifyPassword(account.rows[0].password_hash, created.temporaryPassword),
    true
  );
  const nameColumns = await database.pool.query<{ column_name: string }>(
    `SELECT column_name FROM information_schema.columns
     WHERE table_schema = current_schema() AND table_name = 'users'
       AND column_name IN ('first_name', 'family_name')`
  );
  assert.deepEqual(nameColumns.rows, []);
  assert.equal((await findResidentById(database.pool, created.resident.id))?.id, created.resident.id);
  assert.deepEqual((await listResidentsByRoom(database.pool)).map((resident) => resident.roomId), [
    laterRoom.id
  ]);

  const beforeTakenUsername = await database.pool.query<{ count: string }>(
    'SELECT count(*) FROM users'
  );
  await assert.rejects(
    withTransaction(database.pool, (client) =>
      createResident(client, {
        username: 'lina.beispiel',
        firstName: 'Timo',
        familyName: 'Muster',
        roomId: earlierRoom.id
      })
    ),
    UsernameTakenError
  );
  assert.equal(
    Number((await database.pool.query<{ count: string }>('SELECT count(*) FROM users')).rows[0]?.count),
    Number(beforeTakenUsername.rows[0]?.count)
  );

  const missingRoomId = '00000000-0000-4000-8000-000000000099';
  await assert.rejects(
    withTransaction(database.pool, (client) =>
      createResident(client, {
        username: 'missing.room',
        firstName: 'Aris',
        familyName: 'Probestein',
        roomId: missingRoomId
      })
    ),
    RoomNotFoundError
  );
  const missingAccount = await database.pool.query(
    "SELECT id FROM users WHERE username = 'missing.room'"
  );
  assert.equal(missingAccount.rowCount, 0);

  assert.equal(
    await withTransaction(database.pool, (client) =>
      moveResident(client, created.resident.id, laterRoom.id)
    ),
    'unchanged'
  );
  assert.deepEqual(
    await withTransaction(database.pool, (client) =>
      moveResident(client, created.resident.id, earlierRoom.id)
    ),
    { fromRoomId: laterRoom.id, toRoomId: earlierRoom.id }
  );
  assert.equal((await findResidentById(database.pool, created.resident.id))?.roomId, earlierRoom.id);
});

void test('resident creation propagates a taken username without leaving a record', async (context) => {
  const database = await createTestDatabase();
  context.after(database.close);

  const room = await createRoom(database.pool, { name: 'Zimmer Eins', position: 1 });
  await createAccount(database.pool, { username: 'taken.user', role: 'educator' });
  await assert.rejects(
    withTransaction(database.pool, (client) =>
      createResident(client, {
        username: 'taken.user',
        firstName: 'Zoë',
        familyName: 'Beispiel',
        roomId: room.id
      })
    ),
    UsernameTakenError
  );
  const resident = await database.pool.query(
    `SELECT residents.id FROM residents
     JOIN users ON users.id = residents.user_id WHERE users.username = $1`,
    ['taken.user']
  );
  assert.equal(resident.rowCount, 0);
});
