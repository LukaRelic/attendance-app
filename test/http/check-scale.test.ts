import assert from 'node:assert/strict';
import test from 'node:test';
import type { FastifyInstance } from 'fastify';
import type { Resident } from '../../src/residents/repository.ts';
import { buildTestApp, get, login, postForm } from '../helpers/app.ts';
import type { LoggedIn } from '../helpers/app.ts';
import { seedFacility } from '../helpers/facility.ts';

// The full size from the requirements: 200 residents, 100 rooms, 30 educators.

const DATE = '2027-01-14';

interface Overview {
  counts: Record<string, number>;
  rooms: { name: string; status: string }[];
  unchecked: string[];
  absent: string[];
}

function listItems(section: string): string[] {
  return [...section.matchAll(/<li>([\s\S]*?)<\/li>/g)].map((match) => (match[1] ?? '').trim());
}

function parseOverview(html: string): Overview {
  const counts: Record<string, number> = {};
  for (const match of html.matchAll(/<dt>([^<]+)<\/dt><dd>(\d+)<\/dd>/g)) {
    counts[match[1] ?? ''] = Number(match[2]);
  }
  // Sections in page order: rooms, not yet checked, absent without and with a report.
  const [, roomsSection = '', uncheckedSection = '', absentUnreportedSection = '', absentReportedSection = ''] =
    html.split('<h2>');
  return {
    counts,
    rooms: [...roomsSection.matchAll(/<a href="[^"]+">Zimmer ([^<]+)<\/a> — ([^<]+)<\/li>/g)]
      .map((match) => ({ name: match[1] ?? '', status: (match[2] ?? '').trim() })),
    unchecked: listItems(uncheckedSection),
    absent: [...listItems(absentUnreportedSection), ...listItems(absentReportedSection)]
  };
}

async function overview(app: FastifyInstance, session: LoggedIn): Promise<Overview> {
  const response = await get(app, `/check/${DATE}`, session.cookies);
  assert.equal(response.statusCode, 200);
  return parseOverview(response.body);
}

/** Every seventh resident is absent, the rest present. */
function stateFor(index: number): 'present' | 'absent' {
  return index % 7 === 3 ? 'absent' : 'present';
}

/** The educators work in parallel, each through their own share one tap at a time. */
async function markInParallel(
  app: FastifyInstance,
  sessions: LoggedIn[],
  entries: { resident: Resident; index: number }[]
): Promise<void> {
  await Promise.all(sessions.map(async (session, educatorIndex) => {
    for (let position = educatorIndex; position < entries.length; position += sessions.length) {
      const { resident, index } = entries[position]!;
      const response = await postForm(app, `/check/${DATE}/residents/${resident.id}/mark`, session.cookies, {
        state: stateFor(index),
        version: '0',
        _csrf: session.csrfToken
      });
      assert.equal(response.statusCode, 303, `mark for resident ${index}`);
    }
  }));
}

void test('30 educators check 200 residents in 100 rooms', async (t) => {
  const testApp = await buildTestApp({ now: () => new Date('2027-01-14T19:04:00Z') });
  t.after(() => testApp.close());
  const { app, pool } = testApp;

  const { rooms, residents, educators } = await seedFacility(pool);
  assert.equal(rooms.length, 100);
  assert.equal(residents.length, 200);
  assert.equal(educators.length, 30);
  await pool.query(
    'UPDATE users SET deactivated_at = $1 WHERE id = ANY($2::uuid[])',
    [new Date('2027-01-14T19:04:00Z'), residents.slice(100, 110).map(({ userId }) => userId)]
  );
  await pool.query(
    `INSERT INTO presence_reports (resident_id, state, reported_at)
     SELECT resident_id, 'left', $2
     FROM unnest($1::uuid[]) AS reported_residents(resident_id)`,
    [residents.slice(0, 100).map(({ id }) => id), new Date('2027-01-14T18:30:00Z')]
  );
  const sessions = await Promise.all(educators.map((educator) => login(app, educator.username, educator.password)));

  // seedFacility puts resident i into room i % 100, so the first half holds one
  // resident of every room and the second half the other one. Ten in the second
  // half are deactivated and must not take part in the check.
  const entries = residents.map((resident, index) => ({ resident, index }));
  const firstHalf = entries.slice(0, 100);
  const secondHalf = entries.slice(110);
  const roomName = (roomId: string) => rooms.find((room) => room.id === roomId)!.name;

  await t.test('marking half shows the other half as not yet checked', async () => {
    await markInParallel(app, sessions, firstHalf);

    const page = await overview(app, sessions[0]!);
    const absent = firstHalf.filter(({ index }) => stateFor(index) === 'absent').length;
    assert.deepEqual(page.counts, {
      Anwesend: 100 - absent,
      Abwesend: absent,
      'Noch nicht kontrolliert': 90,
      'Bewohner insgesamt': 190
    });
    assert.equal(page.rooms.length, 100);
    assert.deepEqual(page.rooms.map((room) => room.name), rooms.map((room) => room.name));
    for (const [index, room] of page.rooms.entries()) {
      assert.equal(room.status, index < 10 ? 'vollständig' : 'offen (1)', room.name);
    }

    // One active unchecked resident in each of the 90 rooms with no deactivated resident.
    assert.equal(page.unchecked.length, 90);
    assert.deepEqual(
      page.unchecked.map((item) => item.slice(item.lastIndexOf('— Zimmer ') + '— Zimmer '.length)).sort(),
      secondHalf.map(({ resident }) => roomName(resident.roomId)).sort()
    );
    for (const [position, { resident }] of secondHalf.entries()) {
      assert.ok(
        page.unchecked.includes(`${resident.familyName}, ${resident.firstName} — Zimmer ${roomName(resident.roomId)}`),
        `resident ${position + 100} is listed as not yet checked`
      );
    }
    assert.equal(page.absent.length, absent);
  });

  await t.test('marking the rest completes every room with the right counts', async () => {
    await markInParallel(app, sessions, secondHalf);

    const marks = await pool.query<{ count: string; max: number }>(
      'SELECT count(*), max(version) FROM attendance_marks WHERE check_date = $1',
      [DATE]
    );
    assert.equal(Number(marks.rows[0]?.count), 190);
    assert.equal(marks.rows[0]?.max, 1);

    const page = await overview(app, sessions[29]!);
    const activeEntries = [...firstHalf, ...secondHalf];
    const absent = activeEntries.filter(({ index }) => stateFor(index) === 'absent').length;
    assert.ok(absent > 0 && absent < 190);
    assert.deepEqual(page.counts, {
      Anwesend: 190 - absent,
      Abwesend: absent,
      'Noch nicht kontrolliert': 0,
      'Bewohner insgesamt': 190
    });
    assert.equal(page.rooms.length, 100);
    for (const room of page.rooms) assert.equal(room.status, 'vollständig', room.name);
    assert.deepEqual(page.unchecked, []);
    assert.equal(page.absent.length, absent);
  });
});
