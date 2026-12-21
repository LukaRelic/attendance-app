import assert from 'node:assert/strict';
import test from 'node:test';
import type { Pool } from 'pg';
import { listCorrections, listHistory } from '../../src/history/repository.ts';
import type { HistoryResident } from '../../src/history/repository.ts';
import { createTestDatabase } from '../helpers/db.ts';
import { createTestResident, createTestRoom } from '../helpers/facility.ts';
import { setPeriod } from '../helpers/retention.ts';

const DATE = '2027-01-07';
const NOW = new Date('2027-01-14T19:04:00Z');
// The check of 7 January runs from 06:00 on 7 January to 06:00 on 8 January, Vienna time (UTC+1).
const CHECK_START = new Date('2027-01-07T05:00:00Z');
const CHECK_END = new Date('2027-01-08T05:00:00Z');

async function createEducator(pool: Pool, username: string): Promise<string> {
  const result = await pool.query<{ id: string }>(
    `INSERT INTO users (username, role, password_hash, must_change_password)
     VALUES ($1, 'educator', 'invented-hash', false)
     RETURNING id`,
    [username]
  );
  return result.rows[0]!.id;
}

async function addMark(pool: Pool, residentId: string, state: 'present' | 'absent', by: string, at: Date) {
  await pool.query(
    `INSERT INTO attendance_marks (check_date, resident_id, state, version, marked_by, marked_at)
     VALUES ($1, $2, $3, 1, $4, $5)`,
    [DATE, residentId, state, by, at]
  );
}

async function deactivate(pool: Pool, userId: string, at: Date) {
  await pool.query('UPDATE users SET deactivated_at = $2 WHERE id = $1', [userId, at]);
}

async function setCreatedAt(pool: Pool, residentId: string, at: Date) {
  await pool.query('UPDATE residents SET created_at = $2 WHERE id = $1', [residentId, at]);
}

function findResident(rooms: Awaited<ReturnType<typeof listHistory>>, id: string): HistoryResident | undefined {
  return rooms.flatMap((room) => room.residents).find((resident) => resident.id === id);
}

void test('history repository', async (t) => {
  const database = await createTestDatabase();
  t.after(database.close);
  const { pool } = database;
  const erik = await createEducator(pool, 'erik.betreuer');
  const mara = await createEducator(pool, 'mara.betreuerin');
  const birke = await createTestRoom(pool, 2, 'Birke');
  const ahorn = await createTestRoom(pool, 1, 'Ahorn');
  const empty = await createTestRoom(pool, 3, 'Linde');

  await t.test('a resident with a mark is listed with state, educator and time', async () => {
    const resident = await createTestResident(pool, { roomId: ahorn.id, firstName: 'Lina', familyName: 'Beispiel' });
    const markedAt = new Date('2027-01-07T19:10:00Z');
    await addMark(pool, resident.id, 'absent', erik, markedAt);

    const rooms = await listHistory(pool, DATE, NOW);
    assert.deepEqual(rooms.map((room) => room.name), ['Ahorn', 'Birke', 'Linde']);
    assert.equal(rooms.find((room) => room.id === empty.id)?.residents.length, 0);
    const listed = findResident(rooms, resident.id);
    assert.ok(listed);
    assert.equal(listed.firstName, 'Lina');
    assert.equal(listed.familyName, 'Beispiel');
    assert.equal(listed.deactivated, false);
    assert.equal(listed.mark?.state, 'absent');
    assert.equal(listed.mark?.markedBy, erik);
    assert.equal(listed.mark?.markedByUsername, 'erik.betreuer');
    assert.equal(listed.mark?.markedAt.getTime(), markedAt.getTime());
    assert.equal(listed.excusedUntil, null);
  });

  void test('history hides corrections and ranges before their cut-offs without deleting them', async (context) => {
    const database = await createTestDatabase();
    context.after(database.close);
    const { pool } = database;
    const now = new Date('2027-03-15T19:00:00Z');
    await setPeriod(database, 'marks', 30);
    await setPeriod(database, 'corrections', 3);
    await setPeriod(database, 'excuses', 3);

    const room = await createTestRoom(pool, 1, 'Ahorn');
    const educator = await createEducator(pool, 'erik.betreuer');
    const expiredCorrection = await createTestResident(pool, {
      roomId: room.id, firstName: 'Lina', familyName: 'Beispiel'
    });
    const currentCorrection = await createTestResident(pool, {
      roomId: room.id, firstName: 'Timo', familyName: 'Muster'
    });
    const expiredRange = await createTestResident(pool, {
      roomId: room.id, firstName: 'Pia', familyName: 'Korrigiert'
    });
    const currentRange = await createTestResident(pool, {
      roomId: room.id, firstName: 'Kim', familyName: 'Entschuldigt'
    });

    await pool.query(
      `INSERT INTO attendance_corrections
        (check_date, resident_id, from_state, to_state, reason, previous_marked_by, corrected_by, corrected_at)
       VALUES
        ('2027-03-11', $1, 'absent', 'present', 'mistap', $3, $3, $4),
        ('2027-03-12', $2, 'absent', 'present', 'mistap', $3, $3, $4)`,
      [expiredCorrection.id, currentCorrection.id, educator, now]
    );
    await pool.query(
      `INSERT INTO excused_absences (resident_id, first_date, last_date, created_by, created_at)
       VALUES ($1, '2027-03-10', '2027-03-11', $3, $4),
              ($2, '2027-03-11', '2027-03-12', $3, $4)`,
      [expiredRange.id, currentRange.id, educator, now]
    );

    const expiredCorrections = await listCorrections(pool, '2027-03-11', now);
    assert.deepEqual(expiredCorrections, []);
    const currentCorrections = await listCorrections(pool, '2027-03-12', now);
    assert.deepEqual(currentCorrections.map(({ residentId }) => residentId), [currentCorrection.id]);

    const history = await listHistory(pool, '2027-03-11', now);
    assert.equal(findResident(history, expiredRange.id)?.excusedUntil, null);
    assert.equal(findResident(history, currentRange.id)?.excusedUntil, '2027-03-12');

    const stored = await pool.query<{ corrections: number; ranges: number }>(
      `SELECT
         (SELECT count(*)::int FROM attendance_corrections) AS corrections,
         (SELECT count(*)::int FROM excused_absences) AS ranges`
    );
    assert.deepEqual(stored.rows[0], { corrections: 2, ranges: 2 });
  });

  await t.test('a resident without a mark whose record existed is listed as not yet checked', async () => {
    const resident = await createTestResident(pool, { roomId: birke.id, firstName: 'Timo', familyName: 'Muster' });
    await setCreatedAt(pool, resident.id, new Date(CHECK_END.getTime() - 60_000));
    const listed = findResident(await listHistory(pool, DATE, NOW), resident.id);
    assert.ok(listed);
    assert.equal(listed.mark, null);
  });

  await t.test('a resident created after the check closed is not listed', async () => {
    const atClose = await createTestResident(pool, { roomId: ahorn.id, firstName: 'Zoë', familyName: 'Probestein' });
    const later = await createTestResident(pool, { roomId: ahorn.id, firstName: 'Aris', familyName: 'Erfundner' });
    await setCreatedAt(pool, atClose.id, CHECK_END);
    await setCreatedAt(pool, later.id, new Date('2027-01-10T09:00:00Z'));
    const rooms = await listHistory(pool, DATE, NOW);
    assert.equal(findResident(rooms, atClose.id), undefined);
    assert.equal(findResident(rooms, later.id), undefined);
  });

  await t.test('a resident deactivated after the date with a mark is listed and flagged', async () => {
    const resident = await createTestResident(pool, { roomId: ahorn.id, firstName: 'Mara', familyName: 'Ehemalig' });
    await addMark(pool, resident.id, 'present', erik, new Date('2027-01-07T19:20:00Z'));
    await deactivate(pool, resident.userId, new Date('2027-01-09T10:00:00Z'));
    const listed = findResident(await listHistory(pool, DATE, NOW), resident.id);
    assert.ok(listed);
    assert.equal(listed.deactivated, true);
    assert.equal(listed.mark?.state, 'present');
  });

  await t.test('a resident deactivated during the check without a mark is listed and flagged', async () => {
    const resident = await createTestResident(pool, { roomId: birke.id, firstName: 'Noah', familyName: 'Waehrend' });
    await deactivate(pool, resident.userId, CHECK_START);
    const listed = findResident(await listHistory(pool, DATE, NOW), resident.id);
    assert.ok(listed);
    assert.equal(listed.deactivated, true);
    assert.equal(listed.mark, null);
  });

  await t.test('a resident deactivated before the date without a mark is not listed', async () => {
    const resident = await createTestResident(pool, { roomId: birke.id, firstName: 'Ida', familyName: 'Frueher' });
    await deactivate(pool, resident.userId, new Date(CHECK_START.getTime() - 1));
    assert.equal(findResident(await listHistory(pool, DATE, NOW), resident.id), undefined);
  });

  await t.test('a resident with a mark is listed even if created later or deactivated before', async () => {
    const resident = await createTestResident(pool, { roomId: birke.id, firstName: 'Jan', familyName: 'Sonderfall' });
    await addMark(pool, resident.id, 'present', erik, new Date('2027-01-07T19:30:00Z'));
    await setCreatedAt(pool, resident.id, new Date('2027-01-10T09:00:00Z'));
    await deactivate(pool, resident.userId, new Date('2027-01-01T09:00:00Z'));
    const listed = findResident(await listHistory(pool, DATE, NOW), resident.id);
    assert.ok(listed);
    assert.equal(listed.deactivated, true);
  });

  await t.test('residents in a room are sorted by family name and first name', async () => {
    const rooms = await listHistory(pool, DATE, NOW);
    const names = rooms.find((room) => room.id === ahorn.id)!.residents.map((r) => r.familyName);
    assert.deepEqual(names, [...names].sort((a, b) => a.localeCompare(b, 'en')));
  });

  await t.test('excusedUntil shows a covering range and ignores cancelled ranges', async () => {
    const excused = await createTestResident(pool, { roomId: ahorn.id, firstName: 'Kim', familyName: 'Entschuldigt' });
    const cancelled = await createTestResident(pool, { roomId: ahorn.id, firstName: 'Lea', familyName: 'Storniert' });
    const notCovering = await createTestResident(pool, { roomId: ahorn.id, firstName: 'Ole', familyName: 'Spaeter' });
    const created = new Date('2027-01-05T10:00:00Z');
    await pool.query(
      `INSERT INTO excused_absences (resident_id, first_date, last_date, created_by, created_at)
       VALUES ($1, '2027-01-06', '2027-01-08', $4, $5),
              ($2, '2027-01-07', '2027-01-09', $4, $5),
              ($3, '2027-01-08', '2027-01-09', $4, $5)`,
      [excused.id, cancelled.id, notCovering.id, erik, created]
    );
    await pool.query(
      'UPDATE excused_absences SET cancelled_by = $2, cancelled_at = $3 WHERE resident_id = $1',
      [cancelled.id, mara, new Date('2027-01-05T11:00:00Z')]
    );
    const rooms = await listHistory(pool, DATE, NOW);
    assert.equal(findResident(rooms, excused.id)?.excusedUntil, '2027-01-08');
    assert.equal(findResident(rooms, cancelled.id)?.excusedUntil, null);
    assert.equal(findResident(rooms, notCovering.id)?.excusedUntil, null);
  });

  await t.test('corrections come in the order they were made with both educators', async () => {
    const resident = await createTestResident(pool, { roomId: birke.id, firstName: 'Pia', familyName: 'Korrigiert' });
    const other = await createTestResident(pool, { roomId: ahorn.id, firstName: 'Ben', familyName: 'Geaendert' });
    const first = new Date('2027-01-07T19:30:00Z');
    const second = new Date('2027-01-07T20:30:00Z');
    async function addCorrection(
      residentId: string,
      from: string,
      to: string,
      reason: string,
      previous: string,
      corrector: string,
      at: Date,
      date = DATE
    ) {
      await pool.query(
        `INSERT INTO attendance_corrections
          (check_date, resident_id, from_state, to_state, reason, previous_marked_by, corrected_by, corrected_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [date, residentId, from, to, reason, previous, corrector, at]
      );
    }
    // Inserted out of order: the later one first.
    await addCorrection(resident.id, 'present', 'absent', 'mistap', mara, erik, second);
    await addCorrection(resident.id, 'absent', 'present', 'returned_later', erik, mara, first);
    await addCorrection(other.id, 'absent', 'present', 'other', erik, mara, second);
    await addCorrection(other.id, 'absent', 'present', 'other', erik, mara, second, '2027-01-06');

    const corrections = await listCorrections(pool, DATE, NOW);
    assert.deepEqual(
      corrections.map((c) => [c.familyName, c.fromState, c.toState, c.reason, c.previousMarkedByUsername, c.correctedByUsername, c.correctedAt.getTime()]),
      [
        ['Korrigiert', 'absent', 'present', 'returned_later', 'erik.betreuer', 'mara.betreuerin', first.getTime()],
        ['Korrigiert', 'present', 'absent', 'mistap', 'mara.betreuerin', 'erik.betreuer', second.getTime()],
        ['Geaendert', 'absent', 'present', 'other', 'erik.betreuer', 'mara.betreuerin', second.getTime()]
      ]
    );
    assert.equal(corrections[0]!.residentId, resident.id);
    assert.equal(corrections[0]!.firstName, 'Pia');
    assert.deepEqual(await listCorrections(pool, '2027-01-05', NOW), []);
  });

  await t.test('a date far in the past gives the rooms without residents', async () => {
    const rooms = await listHistory(pool, '0001-01-01', NOW);
    assert.equal(rooms.length, 3);
    assert.ok(rooms.every((room) => room.residents.length === 0));
  });
});
