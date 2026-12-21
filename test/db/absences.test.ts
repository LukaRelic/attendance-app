import assert from 'node:assert/strict';
import test from 'node:test';
import type { Pool } from 'pg';
import {
  cancelAbsence,
  listCurrentAndUpcoming,
  recordAbsence
} from '../../src/absences/repository.ts';
import { createTestDatabase } from '../helpers/db.ts';
import { createTestResident, createTestRoom } from '../helpers/facility.ts';

const OPEN_DATE = '2027-01-14';

async function createEducator(pool: Pool, username: string): Promise<string> {
  const result = await pool.query<{ id: string }>(
    `INSERT INTO users (username, role, password_hash, must_change_password)
     VALUES ($1, 'educator', 'invented-hash', false)
     RETURNING id`,
    [username]
  );
  return result.rows[0]!.id;
}

async function auditEntries(pool: Pool, action: string) {
  const result = await pool.query<{
    actor_user_id: string | null;
    target_user_id: string | null;
    details: Record<string, unknown>;
  }>(
    'SELECT actor_user_id, target_user_id, details FROM audit_log WHERE action = $1 ORDER BY id',
    [action]
  );
  return result.rows;
}

async function storedRanges(pool: Pool, residentId: string) {
  const result = await pool.query<{
    id: string;
    first_date: string;
    last_date: string;
    created_by: string;
    created_at: Date;
    cancelled_by: string | null;
    cancelled_at: Date | null;
  }>(
    `SELECT id, to_char(first_date, 'YYYY-MM-DD') AS first_date,
       to_char(last_date, 'YYYY-MM-DD') AS last_date,
       created_by, created_at, cancelled_by, cancelled_at
     FROM excused_absences WHERE resident_id = $1 ORDER BY id`,
    [residentId]
  );
  return result.rows;
}

void test('excused absences repository', async (t) => {
  const database = await createTestDatabase();
  t.after(database.close);
  const { pool } = database;
  const room = await createTestRoom(pool, 1, 'Ahorn');
  const educator = await createEducator(pool, 'erik.betreuer');
  const otherEducator = await createEducator(pool, 'mara.betreuerin');
  const now = new Date('2027-01-14T19:04:00Z');
  const later = new Date('2027-01-14T19:30:00Z');

  await t.test('records a range with actor and time and audits only IDs and dates', async () => {
    const resident = await createTestResident(pool, {
      roomId: room.id, firstName: 'Lina', familyName: 'Beispiel'
    });
    const result = await recordAbsence(pool, {
      residentId: resident.id,
      firstDate: '2027-01-15',
      lastDate: '2027-01-17',
      actorId: educator,
      now
    });
    assert.equal(result.kind, 'recorded');
    if (result.kind !== 'recorded') return;
    assert.match(result.id, /^\d+$/);

    const rows = await storedRanges(pool, resident.id);
    assert.equal(rows.length, 1);
    assert.equal(rows[0]!.id, result.id);
    assert.equal(rows[0]!.first_date, '2027-01-15');
    assert.equal(rows[0]!.last_date, '2027-01-17');
    assert.equal(rows[0]!.created_by, educator);
    assert.equal(rows[0]!.created_at.toISOString(), now.toISOString());
    assert.equal(rows[0]!.cancelled_at, null);

    const entries = (await auditEntries(pool, 'absence.excused'))
      .filter((entry) => entry.details.residentId === resident.id);
    assert.equal(entries.length, 1);
    assert.equal(entries[0]!.actor_user_id, educator);
    assert.equal(entries[0]!.target_user_id, resident.userId);
    assert.deepEqual(entries[0]!.details, {
      residentId: resident.id,
      absenceId: result.id,
      firstDate: '2027-01-15',
      lastDate: '2027-01-17'
    });
    assert.doesNotMatch(JSON.stringify(entries[0]), /Lina|Beispiel/);

    assert.deepEqual(await listCurrentAndUpcoming(pool, resident.id, OPEN_DATE), [
      { id: result.id, residentId: resident.id, firstDate: '2027-01-15', lastDate: '2027-01-17' }
    ]);
  });

  await t.test('an overlapping range returns overlap and stores nothing', async () => {
    const resident = await createTestResident(pool, { roomId: room.id });
    const first = await recordAbsence(pool, {
      residentId: resident.id, firstDate: '2027-01-15', lastDate: '2027-01-17', actorId: educator, now
    });
    assert.equal(first.kind, 'recorded');
    const before = (await auditEntries(pool, 'absence.excused')).length;

    for (const [firstDate, lastDate] of [
      ['2027-01-17', '2027-01-20'],
      ['2027-01-14', '2027-01-15'],
      ['2027-01-16', '2027-01-16'],
      ['2027-01-14', '2027-01-25']
    ] as const) {
      assert.deepEqual(
        await recordAbsence(pool, { residentId: resident.id, firstDate, lastDate, actorId: educator, now }),
        { kind: 'overlap' }
      );
    }
    assert.equal((await storedRanges(pool, resident.id)).length, 1);
    assert.equal((await auditEntries(pool, 'absence.excused')).length, before);

    // Adjacent ranges don't overlap.
    const adjacent = await recordAbsence(pool, {
      residentId: resident.id, firstDate: '2027-01-18', lastDate: '2027-01-20', actorId: educator, now
    });
    assert.equal(adjacent.kind, 'recorded');
  });

  await t.test('two overlapping records at the same moment store exactly one', async () => {
    const resident = await createTestResident(pool, { roomId: room.id });
    const results = await Promise.all([
      recordAbsence(pool, {
        residentId: resident.id, firstDate: '2027-01-15', lastDate: '2027-01-17', actorId: educator, now
      }),
      recordAbsence(pool, {
        residentId: resident.id, firstDate: '2027-01-16', lastDate: '2027-01-20', actorId: otherEducator, now
      })
    ]);
    assert.deepEqual(results.map((result) => result.kind).sort(), ['overlap', 'recorded']);
    assert.equal((await storedRanges(pool, resident.id)).length, 1);
    const entries = (await auditEntries(pool, 'absence.excused'))
      .filter((entry) => entry.details.residentId === resident.id);
    assert.equal(entries.length, 1);
  });

  await t.test('a deactivated or unknown resident gets resident_not_found', async () => {
    const resident = await createTestResident(pool, { roomId: room.id });
    await pool.query('UPDATE users SET deactivated_at = $2 WHERE id = $1', [resident.userId, now]);
    assert.deepEqual(await recordAbsence(pool, {
      residentId: resident.id, firstDate: '2027-01-15', lastDate: '2027-01-17', actorId: educator, now
    }), { kind: 'resident_not_found' });
    assert.deepEqual(await recordAbsence(pool, {
      residentId: '00000000-0000-4000-8000-000000000000',
      firstDate: '2027-01-15',
      lastDate: '2027-01-17',
      actorId: educator,
      now
    }), { kind: 'resident_not_found' });
    assert.equal((await storedRanges(pool, resident.id)).length, 0);
  });

  await t.test('cancelling before the start sets the cancellation once and audits it', async () => {
    const resident = await createTestResident(pool, { roomId: room.id });
    const recorded = await recordAbsence(pool, {
      residentId: resident.id, firstDate: '2027-01-15', lastDate: '2027-01-17', actorId: educator, now
    });
    assert.equal(recorded.kind, 'recorded');
    if (recorded.kind !== 'recorded') return;

    assert.deepEqual(await cancelAbsence(pool, {
      absenceId: recorded.id, actorId: otherEducator, openDate: OPEN_DATE, now: later
    }), { kind: 'cancelled', residentId: resident.id });
    const [row] = await storedRanges(pool, resident.id);
    assert.equal(row!.cancelled_by, otherEducator);
    assert.equal(row!.cancelled_at?.toISOString(), later.toISOString());
    assert.equal(row!.created_by, educator);

    const entries = (await auditEntries(pool, 'absence.cancelled'))
      .filter((entry) => entry.details.residentId === resident.id);
    assert.equal(entries.length, 1);
    assert.equal(entries[0]!.actor_user_id, otherEducator);
    assert.equal(entries[0]!.target_user_id, resident.userId);
    assert.deepEqual(entries[0]!.details, { residentId: resident.id, absenceId: recorded.id });
    assert.deepEqual(await listCurrentAndUpcoming(pool, resident.id, OPEN_DATE), []);

    // Cancelling again changes nothing and writes nothing.
    assert.deepEqual(await cancelAbsence(pool, {
      absenceId: recorded.id, actorId: educator, openDate: OPEN_DATE, now: new Date('2027-01-14T20:00:00Z')
    }), { kind: 'unchanged', residentId: resident.id });
    const [again] = await storedRanges(pool, resident.id);
    assert.equal(again!.cancelled_by, otherEducator);
    assert.equal(again!.cancelled_at?.toISOString(), later.toISOString());
    assert.equal(
      (await auditEntries(pool, 'absence.cancelled')).filter((entry) => entry.details.residentId === resident.id).length,
      1
    );

    // A cancelled range no longer blocks a new one.
    const replacement = await recordAbsence(pool, {
      residentId: resident.id, firstDate: '2027-01-16', lastDate: '2027-01-18', actorId: educator, now
    });
    assert.equal(replacement.kind, 'recorded');
  });

  await t.test('ending a running range keeps its past days, and a range that is over stays as it is', async () => {
    const resident = await createTestResident(pool, { roomId: room.id });
    const recorded = await recordAbsence(pool, {
      residentId: resident.id, firstDate: OPEN_DATE, lastDate: '2027-01-20', actorId: educator, now
    });
    assert.equal(recorded.kind, 'recorded');
    if (recorded.kind !== 'recorded') return;
    const cancelledBefore = (await auditEntries(pool, 'absence.cancelled')).length;
    const end = () => cancelAbsence(pool, {
      absenceId: recorded.id, actorId: otherEducator, openDate: '2027-01-16', now: later
    });
    // Two at the same moment: one ends it, the other finds it over.
    const results = await Promise.all([end(), end()]);
    assert.deepEqual(results.map((result) => result.kind).sort(), ['ended', 'over']);

    const [row] = await storedRanges(pool, resident.id);
    assert.equal(row!.first_date, OPEN_DATE);
    assert.equal(row!.last_date, '2027-01-15');
    assert.equal(row!.cancelled_at, null);
    const ended = await pool.query('SELECT ended_by, ended_at FROM excused_absences WHERE id = $1', [recorded.id]);
    assert.deepEqual(ended.rows, [{ ended_by: otherEducator, ended_at: later }]);
    const entries = await auditEntries(pool, 'absence.ended');
    assert.deepEqual(entries, [{
      actor_user_id: otherEducator,
      target_user_id: resident.userId,
      details: { residentId: resident.id, absenceId: recorded.id, lastDate: '2027-01-15' }
    }]);
    assert.equal((await auditEntries(pool, 'absence.cancelled')).length, cancelledBefore);
    assert.deepEqual(await listCurrentAndUpcoming(pool, resident.id, '2027-01-16'), []);

    // The freed days can be recorded again.
    assert.equal((await recordAbsence(pool, {
      residentId: resident.id, firstDate: '2027-01-16', lastDate: '2027-01-17', actorId: educator, now: later
    })).kind, 'recorded');
  });

  await t.test('a range starting with the open check is cancelled as a whole', async () => {
    const resident = await createTestResident(pool, { roomId: room.id });
    const recorded = await recordAbsence(pool, {
      residentId: resident.id, firstDate: OPEN_DATE, lastDate: '2027-02-13', actorId: educator, now
    });
    assert.equal(recorded.kind, 'recorded');
    if (recorded.kind !== 'recorded') return;
    assert.deepEqual(await cancelAbsence(pool, {
      absenceId: recorded.id, actorId: educator, openDate: OPEN_DATE, now: later
    }), { kind: 'cancelled', residentId: resident.id });
  });

  await t.test('cancelling an unknown range or one of a deactivated resident is not_found', async () => {
    const resident = await createTestResident(pool, { roomId: room.id });
    const recorded = await recordAbsence(pool, {
      residentId: resident.id, firstDate: '2027-01-20', lastDate: '2027-01-21', actorId: educator, now
    });
    assert.equal(recorded.kind, 'recorded');
    if (recorded.kind !== 'recorded') return;
    await pool.query('UPDATE users SET deactivated_at = $2 WHERE id = $1', [resident.userId, now]);
    assert.deepEqual(await cancelAbsence(pool, {
      absenceId: recorded.id, actorId: educator, openDate: OPEN_DATE, now: later
    }), { kind: 'not_found' });
    assert.deepEqual(await cancelAbsence(pool, {
      absenceId: '999999999', actorId: educator, openDate: OPEN_DATE, now: later
    }), { kind: 'not_found' });
    const [row] = await storedRanges(pool, resident.id);
    assert.equal(row!.cancelled_at, null);
  });

  await t.test('listCurrentAndUpcoming leaves out past and cancelled ranges and sorts by first date', async () => {
    const resident = await createTestResident(pool, { roomId: room.id });
    await pool.query(
      `INSERT INTO excused_absences (resident_id, first_date, last_date, created_by, created_at)
       VALUES ($1, '2027-01-05', '2027-01-13', $2, $3),
         ($1, '2027-01-20', '2027-01-22', $2, $3),
         ($1, '2027-01-10', '2027-01-14', $2, $3)`,
      [resident.id, educator, now]
    );
    const listed = await listCurrentAndUpcoming(pool, resident.id, OPEN_DATE);
    assert.deepEqual(
      listed.map((range) => [range.firstDate, range.lastDate]),
      [['2027-01-10', '2027-01-14'], ['2027-01-20', '2027-01-22']]
    );
  });
});
