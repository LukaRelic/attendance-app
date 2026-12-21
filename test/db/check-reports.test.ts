import assert from 'node:assert/strict';
import test from 'node:test';
import { listCheckOverview, listRoomMarks } from '../../src/check/repository.ts';
import { createTestDatabase } from '../helpers/db.ts';
import { createTestResident, createTestRoom } from '../helpers/facility.ts';

const NOW = new Date('2027-01-14T19:04:00Z');

void test('check queries return each resident’s latest report regardless of age', async (context) => {
  const database = await createTestDatabase();
  context.after(database.close);
  const { pool } = database;
  const room = await createTestRoom(pool, 1, 'Ahorn');
  const newestByTime = await createTestResident(pool, {
    roomId: room.id, firstName: 'Lina', familyName: 'Beispiel'
  });
  const oldReport = await createTestResident(pool, {
    roomId: room.id, firstName: 'Timo', familyName: 'Muster'
  });
  const noReport = await createTestResident(pool, {
    roomId: room.id, firstName: 'Zoë', familyName: 'Probestein'
  });
  const newestAt = new Date('2027-01-14T18:00:00Z');
  const oldAt = new Date('2027-01-01T18:00:00Z');

  await pool.query(
    `INSERT INTO presence_reports (resident_id, state, reported_at)
     VALUES ($1, 'returned', $2), ($1, 'left', $3), ($4, 'left', $5)`,
    [newestByTime.id, newestAt, oldAt, oldReport.id, oldAt]
  );

  const roomMarks = await listRoomMarks(pool, '2027-01-14', room.id, NOW);
  assert.deepEqual(roomMarks.map(({ residentId, latestReport }) => [residentId, latestReport]), [
    [newestByTime.id, { state: 'returned', reportedAt: newestAt }],
    [oldReport.id, { state: 'left', reportedAt: oldAt }],
    [noReport.id, null]
  ]);

  const overview = await listCheckOverview(pool, '2027-01-14', NOW);
  assert.deepEqual(overview[0]?.residents.map(({ id, latestReport }) => [id, latestReport]), [
    [newestByTime.id, { state: 'returned', reportedAt: newestAt }],
    [oldReport.id, { state: 'left', reportedAt: oldAt }],
    [noReport.id, null]
  ]);
});
