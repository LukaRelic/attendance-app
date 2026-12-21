import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import type { LightMyRequestResponse } from 'fastify';
import { hashPassword } from '../../src/auth/passwords.ts';
import type { Resident } from '../../src/residents/repository.ts';
import { buildTestApp, createUser, get, login, postForm } from '../helpers/app.ts';
import type { LoggedIn, TestApp, TestUser } from '../helpers/app.ts';
import { createTestResident, createTestRoom } from '../helpers/facility.ts';

const DATE = '2027-01-14';
const UNKNOWN_ID = '00000000-0000-4000-8000-000000000000';

interface MarkRow {
  check_date: string;
  state: string;
  version: number;
  marked_by: string;
  marked_at: Date;
}

interface AuditRow {
  actor_user_id: string | null;
  target_user_id: string | null;
  details: Record<string, unknown>;
}

interface CorrectionRow {
  check_date: string;
  resident_id: string;
  from_state: string;
  to_state: string;
  reason: string;
  previous_marked_by: string;
  corrected_by: string;
  corrected_at: Date;
}

async function markRow(testApp: TestApp, residentId: string, date = DATE): Promise<MarkRow | null> {
  const result = await testApp.pool.query<MarkRow>(
    `SELECT check_date::text AS check_date, state, version, marked_by, marked_at
     FROM attendance_marks WHERE resident_id = $1 AND check_date = $2`,
    [residentId, date]
  );
  return result.rows[0] ?? null;
}

async function markCount(testApp: TestApp): Promise<number> {
  const result = await testApp.pool.query<{ count: string }>('SELECT count(*) FROM attendance_marks');
  return Number(result.rows[0]?.count);
}

async function corrections(testApp: TestApp): Promise<AuditRow[]> {
  const result = await testApp.pool.query<AuditRow>(
    `SELECT actor_user_id, target_user_id, details FROM audit_log
     WHERE action = 'attendance.corrected' ORDER BY id`
  );
  return result.rows;
}

async function correctionRows(testApp: TestApp): Promise<CorrectionRow[]> {
  const result = await testApp.pool.query<CorrectionRow>(
    `SELECT check_date::text AS check_date, resident_id, from_state, to_state, reason,
       previous_marked_by, corrected_by, corrected_at
     FROM attendance_corrections ORDER BY id`
  );
  return result.rows;
}

function markUrl(residentId: string, date = DATE): string {
  return `/check/${date}/residents/${residentId}/mark`;
}

function roomUrl(roomId: string, date = DATE): string {
  return `/check/${date}/rooms/${roomId}`;
}

function mark(
  testApp: TestApp,
  session: LoggedIn,
  residentId: string,
  fields: Record<string, string>,
  date = DATE
): Promise<LightMyRequestResponse> {
  return postForm(testApp.app, markUrl(residentId, date), session.cookies, { _csrf: session.csrfToken, ...fields });
}

/** The `<li>` of one resident on a room page. */
function residentRow(html: string, residentId: string): string {
  const start = html.indexOf(`<li class="resident" id="resident-${residentId}">`);
  assert.notEqual(start, -1, 'resident row not on the page');
  return html.slice(start, html.indexOf('</li>', start));
}

async function setup(start = '2027-01-14T19:04:00Z') {
  const clock = { now: new Date(start) };
  const testApp = await buildTestApp({ now: () => clock.now });
  const educator = await createUser(testApp.pool, { username: 'erik.betreuer', role: 'educator' });
  const session = await login(testApp.app, educator.username, educator.password);
  return { clock, testApp, educator, session };
}

void test('room pages', async (t) => {
  const { clock, testApp, session } = await setup();
  t.after(() => testApp.close());
  const { app, pool } = testApp;

  const room1 = await createTestRoom(pool, 1, 'Ahorn');
  const room3 = await createTestRoom(pool, 3, 'Birke');
  const room7 = await createTestRoom(pool, 7, 'Linde');
  const muster = await createTestResident(pool, { roomId: room3.id, firstName: 'Timo', familyName: 'Muster' });
  const beispiel = await createTestResident(pool, { roomId: room3.id, firstName: 'Lina', familyName: 'Beispiel' });
  await createTestResident(pool, { roomId: room1.id, firstName: 'Aris', familyName: 'Erfundner' });

  await t.test('/check redirects to the open date', async () => {
    const response = await get(app, '/check', session.cookies);
    assert.equal(response.statusCode, 303);
    assert.equal(response.headers.location, `/check/${DATE}`);

    clock.now = new Date('2027-01-15T04:59:00Z'); // 05:59 Vienna
    assert.equal((await get(app, '/check', session.cookies)).headers.location, `/check/${DATE}`);
    clock.now = new Date('2027-01-15T05:00:00Z'); // 06:00 Vienna
    assert.equal((await get(app, '/check', session.cookies)).headers.location, '/check/2027-01-15');
    clock.now = new Date('2027-01-14T19:04:00Z');
  });

  await t.test('a room page lists residents by family name with forms carrying version=0', async () => {
    const response = await get(app, roomUrl(room3.id), session.cookies);
    assert.equal(response.statusCode, 200);
    assert.match(response.body, /Zimmer Birke/);
    assert.match(response.body, /offen bis 06:00/);
    const first = response.body.indexOf('Beispiel, Lina');
    const second = response.body.indexOf('Muster, Timo');
    assert.ok(first > 0 && second > first, 'ordered by family name');

    for (const resident of [beispiel, muster]) {
      const row = residentRow(response.body, resident.id);
      assert.match(row, /Noch nicht kontrolliert/);
      const forms = [...row.matchAll(/<form[^>]*action="([^"]+)"[\s\S]*?<\/form>/g)];
      assert.equal(forms.length, 2);
      for (const form of forms) {
        assert.equal(form[1], markUrl(resident.id));
        assert.match(form[0], /name="version" value="0"/);
      }
      assert.match(forms[0]![0], /name="state" value="present"[\s\S]*>Anwesend</);
      assert.match(forms[1]![0], /name="state" value="absent"[\s\S]*>Abwesend</);
    }
  });

  await t.test('previous and next room links follow position without wrap-around', async () => {
    const middle = await get(app, roomUrl(room3.id), session.cookies);
    assert.match(middle.body, new RegExp(`class="room-previous" href="${roomUrl(room1.id)}"`));
    assert.match(middle.body, new RegExp(`class="room-next" href="${roomUrl(room7.id)}"`));

    const first = await get(app, roomUrl(room1.id), session.cookies);
    assert.doesNotMatch(first.body, /room-previous/);
    assert.match(first.body, new RegExp(`class="room-next" href="${roomUrl(room3.id)}"`));
  });

  await t.test('an empty room says so and offers the neighbour links', async () => {
    const response = await get(app, roomUrl(room7.id), session.cookies);
    assert.equal(response.statusCode, 200);
    assert.match(response.body, /In diesem Zimmer wohnt niemand\./);
    assert.match(response.body, new RegExp(`class="room-previous" href="${roomUrl(room3.id)}"`));
    assert.doesNotMatch(response.body, /<form[^>]*\/mark"/);
  });

  await t.test('the page contains no script', async () => {
    for (const room of [room1, room3, room7]) {
      const response = await get(app, roomUrl(room.id), session.cookies);
      assert.doesNotMatch(response.body, /<script/i);
    }
  });

  await t.test('the last closed check shows marks without any form', async () => {
    assert.equal((await mark(testApp, session, muster.id, { state: 'absent', version: '0' })).statusCode, 303);
    clock.now = new Date('2027-01-15T06:00:00Z'); // 07:00 Vienna on 15 January
    try {
      const response = await get(app, roomUrl(room3.id), session.cookies);
      assert.equal(response.statusCode, 200);
      assert.match(response.body, /abgeschlossen/);
      assert.doesNotMatch(response.body, /offen bis/);
      assert.match(residentRow(response.body, muster.id), /Abwesend[\s\S]*erik\.betreuer, 20:04/);
      assert.match(residentRow(response.body, beispiel.id), /Noch nicht kontrolliert/);
      assert.doesNotMatch(response.body, /\/mark"/);
      assert.doesNotMatch(response.body, /name="state"/);
    } finally {
      clock.now = new Date('2027-01-14T19:04:00Z');
    }
  });

  await t.test('an older date, a future date, a malformed date or an unknown room gets 404', async () => {
    clock.now = new Date('2027-01-15T06:00:00Z');
    try {
      assert.equal((await get(app, roomUrl(room3.id, '2027-01-13'), session.cookies)).statusCode, 404);
      assert.equal((await get(app, roomUrl(room3.id, '2027-01-16'), session.cookies)).statusCode, 404);
      assert.equal((await get(app, roomUrl(room3.id, '14.01.2027'), session.cookies)).statusCode, 404);
      assert.equal((await get(app, roomUrl(UNKNOWN_ID, '2027-01-15'), session.cookies)).statusCode, 404);
      assert.equal((await get(app, roomUrl('not-a-uuid', '2027-01-15'), session.cookies)).statusCode, 404);
    } finally {
      clock.now = new Date('2027-01-14T19:04:00Z');
    }
  });
});

void test('marking a resident', async (t) => {
  const { clock, testApp, educator, session } = await setup();
  t.after(() => testApp.close());
  const { app, pool } = testApp;

  const room = await createTestRoom(pool, 1, 'Ahorn');
  const lina = await createTestResident(pool, { roomId: room.id, firstName: 'Lina', familyName: 'Beispiel' });
  const timo = await createTestResident(pool, { roomId: room.id, firstName: 'Timo', familyName: 'Muster' });
  const other = await createUser(pool, { username: 'olga.betreuerin', role: 'educator' });

  await t.test('a first tap saves the mark with the educator and the clock and redirects to the resident', async () => {
    const response = await mark(testApp, session, lina.id, { state: 'present', version: '0' });
    assert.equal(response.statusCode, 303);
    assert.equal(response.headers.location, `${roomUrl(room.id)}#resident-${lina.id}`);

    const row = await markRow(testApp, lina.id);
    assert.ok(row);
    assert.equal(row.state, 'present');
    assert.equal(row.version, 1);
    assert.equal(row.marked_by, educator.id);
    assert.equal(row.marked_at.toISOString(), '2027-01-14T19:04:00.000Z');
    assert.deepEqual(await corrections(testApp), [], 'a first mark is not audited');
    assert.deepEqual(await correctionRows(testApp), [], 'a first mark is not a correction');
  });

  await t.test('the page then shows the state, username and time', async () => {
    const page = await get(app, roomUrl(room.id), session.cookies);
    const row = residentRow(page.body, lina.id);
    assert.match(row, /Anwesend <span class="marked-by">erik\.betreuer, 20:04<\/span>/);
  });

  await t.test('a repeated tap changes nothing, whatever version it carries', async () => {
    clock.now = new Date('2027-01-14T19:30:00Z');
    try {
      for (const version of ['0', '1', '7']) {
        const response = await mark(testApp, session, lina.id, { state: 'present', version });
        assert.equal(response.statusCode, 303);
        assert.equal(response.headers.location, `${roomUrl(room.id)}#resident-${lina.id}`);
      }
      const row = await markRow(testApp, lina.id);
      assert.equal(row?.version, 1);
      assert.equal(row?.marked_at.toISOString(), '2027-01-14T19:04:00.000Z');
      assert.deepEqual(await corrections(testApp), []);
      assert.deepEqual(await correctionRows(testApp), []);
    } finally {
      clock.now = new Date('2027-01-14T19:04:00Z');
    }
  });

  await t.test('an unknown state, including unchecked, gets 400 and changes nothing', async () => {
    for (const state of ['unchecked', 'outside', '', 'PRESENT']) {
      const response = await mark(testApp, session, timo.id, { state, version: '0' });
      assert.equal(response.statusCode, 400, state);
    }
    const back = await mark(testApp, session, lina.id, { state: 'unchecked', version: '1', reason: 'mistap' });
    assert.equal(back.statusCode, 400);
    assert.equal(await markRow(testApp, timo.id), null);
    assert.equal((await markRow(testApp, lina.id))?.state, 'present');
  });

  await t.test('a malformed version or a missing field gets 400', async () => {
    for (const fields of [
      { state: 'present', version: '-1' } as Record<string, string>,
      { state: 'present', version: '1.0' },
      { state: 'present', version: '1234567890' },
      { state: 'present' },
      { version: '0' }
    ]) {
      assert.equal((await mark(testApp, session, timo.id, fields)).statusCode, 400, JSON.stringify(fields));
    }
    assert.equal(await markRow(testApp, timo.id), null);
  });

  await t.test('an unknown or malformed resident gets 404 and nothing is saved', async () => {
    const before = await markCount(testApp);
    assert.equal((await mark(testApp, session, UNKNOWN_ID, { state: 'present', version: '0' })).statusCode, 404);
    assert.equal((await mark(testApp, session, 'abc', { state: 'present', version: '0' })).statusCode, 404);
    assert.equal(await markCount(testApp), before);
  });

  await t.test('a date older than the last closed check gets 404', async () => {
    const response = await mark(testApp, session, timo.id, { state: 'present', version: '0' }, '2027-01-12');
    assert.equal(response.statusCode, 404);
    assert.equal(await markCount(testApp), 1);
  });

  await t.test('forged roomId, markedBy and markedAt fields are ignored', async () => {
    const otherRoom = await createTestRoom(pool, 2, 'Birke');
    // Keeps the room incomplete, so the redirect names the resident's room.
    await createTestResident(pool, { roomId: room.id, firstName: 'Zoë', familyName: 'Probestein' });
    const response = await mark(testApp, session, timo.id, {
      state: 'absent',
      version: '0',
      roomId: otherRoom.id,
      markedBy: other.id,
      markedAt: '2027-01-14T10:00:00Z',
      marked_by: other.id,
      marked_at: '2027-01-14T10:00:00Z'
    });
    assert.equal(response.statusCode, 303);
    assert.equal(response.headers.location, `${roomUrl(room.id)}#resident-${timo.id}`);
    const row = await markRow(testApp, timo.id);
    assert.equal(row?.marked_by, educator.id);
    assert.equal(row?.marked_at.toISOString(), '2027-01-14T19:04:00.000Z');
  });
});

void test('marks for a deactivated resident are refused while existing marks remain', async (t) => {
  const { clock, testApp, session } = await setup();
  t.after(() => testApp.close());
  const { pool } = testApp;
  const room = await createTestRoom(pool, 1, 'Ahorn');
  const resident = await createTestResident(pool, { roomId: room.id, familyName: 'Beispiel' });

  assert.equal((await mark(testApp, session, resident.id, { state: 'present', version: '0' })).statusCode, 303);
  await pool.query('UPDATE users SET deactivated_at = $1 WHERE id = $2', [clock.now, resident.userId]);

  const before = await markRow(testApp, resident.id);
  const openAttempt = await mark(testApp, session, resident.id, {
    state: 'absent',
    version: '1',
    reason: 'mistap'
  });
  assert.equal(openAttempt.statusCode, 404);
  assert.deepEqual(await markRow(testApp, resident.id), before);

  clock.now = new Date('2027-01-15T05:00:00Z');
  const closedAttempt = await mark(testApp, session, resident.id, {
    state: 'absent',
    version: '1',
    reason: 'mistap'
  });
  assert.equal(closedAttempt.statusCode, 404);
  assert.deepEqual(await markRow(testApp, resident.id), before);
  assert.deepEqual(await correctionRows(testApp), []);
});

void test('corrections', async (t) => {
  const { clock, testApp, educator, session } = await setup();
  t.after(() => testApp.close());
  const { app, pool } = testApp;

  const room = await createTestRoom(pool, 1, 'Ahorn');
  const residents: Resident[] = [];
  for (const familyName of ['Beispiel', 'Muster', 'Probestein', 'Erfundner']) {
    residents.push(await createTestResident(pool, { roomId: room.id, familyName }));
  }
  const educatorB = await createUser(pool, { username: 'olga.betreuerin', role: 'educator' });
  const sessionB = await login(app, educatorB.username, educatorB.password);
  for (const resident of residents) {
    assert.equal((await mark(testApp, session, resident.id, { state: 'absent', version: '0' })).statusCode, 303);
  }

  await t.test('the room page offers the change form with the three German reasons', async () => {
    const page = await get(app, roomUrl(room.id), session.cookies);
    const row = residentRow(page.body, residents[0]!.id);
    assert.match(row, /name="state" value="present"/);
    assert.match(row, /name="version" value="1"/);
    assert.match(row, /<select[^>]*name="reason" required>/);
    assert.match(row, /<option value="">Grund wählen<\/option>/);
    assert.match(row, /<option value="mistap">falsch angetippt<\/option>/);
    assert.match(row, /<option value="returned_later">später zurückgekommen<\/option>/);
    assert.match(row, /<option value="other">sonstiges<\/option>/);
    assert.match(row, />Ändern zu Anwesend</);
    assert.doesNotMatch(row, /<textarea|type="text"/);
  });

  await t.test('a missing or unknown reason gets 400 and changes nothing', async () => {
    const target = residents[3]!;
    for (const fields of [
      { state: 'present', version: '1' } as Record<string, string>,
      { state: 'present', version: '1', reason: '' },
      { state: 'present', version: '1', reason: 'forgot' },
      { state: 'present', version: '1', reason: 'falsch angetippt' }
    ]) {
      const response = await mark(testApp, sessionB, target.id, fields);
      assert.equal(response.statusCode, 400, JSON.stringify(fields));
    }
    const row = await markRow(testApp, target.id);
    assert.equal(row?.state, 'absent');
    assert.equal(row?.version, 1);
    assert.deepEqual(await corrections(testApp), []);
    assert.deepEqual(await correctionRows(testApp), []);
  });

  await t.test('a correction with each reason saves a higher version and one audit entry', async () => {
    clock.now = new Date('2027-01-14T20:15:00Z');
    const reasons = ['mistap', 'returned_later', 'other'] as const;
    for (const [index, reason] of reasons.entries()) {
      const resident = residents[index]!;
      const response = await mark(testApp, sessionB, resident.id, {
        state: 'present',
        version: '1',
        reason,
        comment: 'Freitext soll nirgends landen'
      });
      assert.equal(response.statusCode, 303, reason);
      assert.equal(response.headers.location, `${roomUrl(room.id)}#resident-${resident.id}`);

      const row = await markRow(testApp, resident.id);
      assert.equal(row?.state, 'present');
      assert.equal(row?.version, 2);
      assert.equal(row?.marked_by, educatorB.id);
      assert.equal(row?.marked_at.toISOString(), '2027-01-14T20:15:00.000Z');
    }

    const entries = await corrections(testApp);
    assert.equal(entries.length, 3);
    const stored = await correctionRows(testApp);
    assert.equal(stored.length, 3);
    for (const [index, reason] of reasons.entries()) {
      const resident = residents[index]!;
      assert.equal(entries[index]!.actor_user_id, educatorB.id);
      assert.equal(entries[index]!.target_user_id, resident.userId);
      assert.deepEqual(entries[index]!.details, {
        residentId: resident.id,
        checkDate: DATE,
        from: 'absent',
        to: 'present',
        reason,
        previousMarkedBy: educator.id
      });
      assert.deepEqual(stored[index], {
        check_date: DATE,
        resident_id: resident.id,
        from_state: 'absent',
        to_state: 'present',
        reason,
        previous_marked_by: educator.id,
        corrected_by: educatorB.id,
        corrected_at: new Date('2027-01-14T20:15:00Z')
      });
    }

    const page = await get(app, roomUrl(room.id), session.cookies);
    assert.match(residentRow(page.body, residents[1]!.id), /Anwesend <span class="marked-by">olga\.betreuerin, 21:15<\/span>/);
  });

  await t.test('an extra text field is stored nowhere', async () => {
    const audit = await pool.query<{ text: string }>('SELECT details::text AS text FROM audit_log');
    for (const row of audit.rows) assert.doesNotMatch(row.text, /Freitext/);
    const marks = await pool.query<{ text: string }>('SELECT attendance_marks::text AS text FROM attendance_marks');
    for (const row of marks.rows) assert.doesNotMatch(row.text, /Freitext/);
  });

  await t.test('a stale correction gets 409 showing the saved state, its educator and time', async () => {
    const resident = residents[0]!; // present, version 2, by educator B at 21:15
    const response = await mark(testApp, session, resident.id, { state: 'absent', version: '1', reason: 'other' });
    assert.equal(response.statusCode, 409);
    assert.match(response.body, /Bereits von olga\.betreuerin um 21:15 als anwesend erfasst\./);
    assert.match(residentRow(response.body, resident.id), /Bereits von olga\.betreuerin um 21:15/);
    assert.match(residentRow(response.body, resident.id), /Anwesend <span class="marked-by">olga\.betreuerin, 21:15<\/span>/);
    const row = await markRow(testApp, resident.id);
    assert.equal(row?.state, 'present');
    assert.equal(row?.version, 2);
    assert.equal((await corrections(testApp)).length, 3);
    assert.equal((await correctionRows(testApp)).length, 3);
  });

  await t.test('a tap with version 0 on a resident marked by someone else gets 409', async () => {
    const fresh = await createTestResident(pool, { roomId: room.id, familyName: 'Neuling' });
    assert.equal((await mark(testApp, sessionB, fresh.id, { state: 'present', version: '0' })).statusCode, 303);
    const response = await mark(testApp, session, fresh.id, { state: 'absent', version: '0' });
    assert.equal(response.statusCode, 409);
    assert.match(response.body, /Bereits von olga\.betreuerin um 21:15 als anwesend erfasst\./);
    assert.equal((await markRow(testApp, fresh.id))?.state, 'present');
  });

  await t.test('a correction for a resident not yet checked gets 409 and saves nothing', async () => {
    const fresh = await createTestResident(pool, { roomId: room.id, familyName: 'Spaet' });
    const response = await mark(testApp, session, fresh.id, { state: 'absent', version: '3', reason: 'other' });
    assert.equal(response.statusCode, 409);
    assert.match(response.body, /Der Eintrag wurde inzwischen geändert\./);
    assert.equal(await markRow(testApp, fresh.id), null);
  });
});

void test('closing time', async (t) => {
  const { clock, testApp, session } = await setup();
  t.after(() => testApp.close());
  const { app, pool } = testApp;

  const room = await createTestRoom(pool, 1, 'Ahorn');
  const residents: Resident[] = [];
  for (const familyName of ['Aberle', 'Bebeck', 'Clausen']) {
    residents.push(await createTestResident(pool, { roomId: room.id, familyName }));
  }

  await t.test('marks at 23:50 and 00:10 belong to the same check', async () => {
    clock.now = new Date('2027-01-14T22:50:00Z');
    assert.equal((await mark(testApp, session, residents[0]!.id, { state: 'present', version: '0' })).statusCode, 303);
    clock.now = new Date('2027-01-14T23:10:00Z');
    assert.equal((await get(app, '/check', session.cookies)).headers.location, `/check/${DATE}`);
    assert.equal((await mark(testApp, session, residents[1]!.id, { state: 'present', version: '0' })).statusCode, 303);
    assert.equal((await markRow(testApp, residents[0]!.id))?.check_date, DATE);
    assert.equal((await markRow(testApp, residents[1]!.id))?.check_date, DATE);
    assert.equal(await markCount(testApp), 2);
  });

  await t.test('a correction sent at 06:00 from a page loaded at 05:58 gets 409 with the closed notice', async () => {
    const resident = residents[0]!;
    clock.now = new Date('2027-01-15T04:58:00Z'); // 05:58 Vienna
    const page = await get(app, roomUrl(room.id), session.cookies);
    assert.match(residentRow(page.body, resident.id), /name="version" value="1"/);

    clock.now = new Date('2027-01-15T05:00:00Z'); // 06:00 Vienna
    const response = await mark(testApp, session, resident.id, { state: 'absent', version: '1', reason: 'mistap' });
    assert.equal(response.statusCode, 409);
    assert.match(response.body, /Diese Kontrolle ist abgeschlossen\./);
    assert.match(response.body, /abgeschlossen/);
    assert.match(residentRow(response.body, resident.id), /Anwesend/);
    assert.doesNotMatch(response.body, /name="state"/);
    const row = await markRow(testApp, resident.id);
    assert.equal(row?.state, 'present');
    assert.equal(row?.version, 1);
    assert.deepEqual(await corrections(testApp), []);
    assert.deepEqual(await correctionRows(testApp), []);

    const first = await mark(testApp, session, residents[2]!.id, { state: 'present', version: '0' });
    assert.equal(first.statusCode, 409);
    assert.equal(await markRow(testApp, residents[2]!.id), null);
  });

  await t.test('a mark for the closed check and an unknown resident still gets 404', async () => {
    clock.now = new Date('2027-01-15T05:00:00Z');
    assert.equal((await mark(testApp, session, UNKNOWN_ID, { state: 'present', version: '0' })).statusCode, 404);
  });

  for (const [name, date, lastAccepted, firstRefused] of [
    ['normal winter night', '2027-01-14', '2027-01-15T04:59:59Z', '2027-01-15T05:00:00Z'],
    ['spring change', '2027-03-27', '2027-03-28T03:59:59Z', '2027-03-28T04:00:00Z'],
    ['autumn change', '2027-10-30', '2027-10-31T04:59:59Z', '2027-10-31T05:00:00Z']
  ] as const) {
    await t.test(`${name}: the last accepted instant saves, the first refused gets 409`, async () => {
      const accepted = await createTestResident(pool, { roomId: room.id, familyName: 'Rechtzeitig' });
      const refused = await createTestResident(pool, { roomId: room.id, familyName: 'Verspaetet' });
      clock.now = new Date(lastAccepted);
      const ok = await mark(testApp, session, accepted.id, { state: 'present', version: '0' }, date);
      assert.equal(ok.statusCode, 303);
      assert.equal((await markRow(testApp, accepted.id, date))?.state, 'present');

      clock.now = new Date(firstRefused);
      const before = await markCount(testApp);
      const late = await mark(testApp, session, refused.id, { state: 'present', version: '0' }, date);
      assert.equal(late.statusCode, 409);
      assert.match(late.body, /Diese Kontrolle ist abgeschlossen\./);
      assert.equal(await markRow(testApp, refused.id, date), null);
      assert.equal(await markCount(testApp), before);
    });
  }
});

void test('moving on when a room is complete', async (t) => {
  const { testApp, session } = await setup();
  t.after(() => testApp.close());
  const { app, pool } = testApp;

  // Positions 3, 4 (empty), 5 (complete), 6 (unchecked), 7 (inactive), 8 (unchecked).
  const room3 = await createTestRoom(pool, 3, 'Drei');
  await createTestRoom(pool, 4, 'Vier');
  const room5 = await createTestRoom(pool, 5, 'Fünf');
  const room6 = await createTestRoom(pool, 6, 'Sechs');
  const room7 = await createTestRoom(pool, 7, 'Sieben');
  const room8 = await createTestRoom(pool, 8, 'Acht');
  const in3a = await createTestResident(pool, { roomId: room3.id, familyName: 'Aberle' });
  const in3b = await createTestResident(pool, { roomId: room3.id, familyName: 'Bebeck' });
  const in5 = await createTestResident(pool, { roomId: room5.id, familyName: 'Fuenfer' });
  const in6 = await createTestResident(pool, { roomId: room6.id, familyName: 'Sechser' });
  const in7 = await createTestResident(pool, { roomId: room7.id, familyName: 'Siebener' });
  const in8 = await createTestResident(pool, { roomId: room8.id, familyName: 'Achter' });
  await pool.query('UPDATE users SET deactivated_at = $1 WHERE id = $2', [
    new Date('2027-01-14T19:04:00Z'),
    in7.userId
  ]);
  assert.equal((await mark(testApp, session, in5.id, { state: 'present', version: '0' })).statusCode, 303);

  await t.test('a tap with other residents still unchecked stays in the room', async () => {
    const response = await mark(testApp, session, in3a.id, { state: 'present', version: '0' });
    assert.equal(response.headers.location, `${roomUrl(room3.id)}#resident-${in3a.id}`);
  });

  await t.test('the last unchecked resident moves on, skipping empty and complete rooms', async () => {
    const response = await mark(testApp, session, in3b.id, { state: 'absent', version: '0' });
    assert.equal(response.statusCode, 303);
    assert.equal(response.headers.location, `${roomUrl(room6.id)}?done=${room3.id}`);
  });

  await t.test('the next room shows the complete notice with a link back', async () => {
    const page = await get(app, `${roomUrl(room6.id)}?done=${room3.id}`, session.cookies);
    assert.equal(page.statusCode, 200);
    assert.match(page.body, /Zimmer Drei ist vollständig\./);
    assert.match(page.body, new RegExp(`<a href="${roomUrl(room3.id)}">Zurück zu Zimmer Drei</a>`));
  });

  await t.test('a malformed or unknown done value is ignored', async () => {
    for (const done of ['abc', UNKNOWN_ID, '<b>x</b>', `${room3.id}&done=${room5.id}`]) {
      const page = await get(app, `${roomUrl(room6.id)}?done=${encodeURIComponent(done)}`, session.cookies);
      assert.equal(page.statusCode, 200, done);
      assert.doesNotMatch(page.body, /vollständig/);
      assert.doesNotMatch(page.body, /<b>x/);
    }
    const twice = await get(app, `${roomUrl(room6.id)}?done=${room3.id}&done=${room5.id}`, session.cookies);
    assert.equal(twice.statusCode, 200);
    assert.doesNotMatch(twice.body, /vollständig/);
  });

  await t.test('a correction and a repeated tap stay in the room, even when it is complete', async () => {
    const repeated = await mark(testApp, session, in3b.id, { state: 'absent', version: '1' });
    assert.equal(repeated.headers.location, `${roomUrl(room3.id)}#resident-${in3b.id}`);
    const corrected = await mark(testApp, session, in3b.id, { state: 'present', version: '1', reason: 'returned_later' });
    assert.equal(corrected.statusCode, 303);
    assert.equal(corrected.headers.location, `${roomUrl(room3.id)}#resident-${in3b.id}`);
  });

  await t.test('moving after the last active resident skips an inactive-only room', async () => {
    const six = await mark(testApp, session, in6.id, { state: 'present', version: '0' });
    assert.equal(six.headers.location, `${roomUrl(room8.id)}?done=${room6.id}`);
    const eight = await mark(testApp, session, in8.id, { state: 'present', version: '0' });
    assert.equal(eight.statusCode, 303);
    assert.equal(eight.headers.location, `/check/${DATE}?done=${room8.id}`);
  });

  await t.test('no wrap-around: completing a room when only earlier rooms are open opens the overview', async () => {
    await createTestResident(pool, { roomId: room3.id, familyName: 'Clausen' });
    const late = await createTestResident(pool, { roomId: room8.id, familyName: 'Zuletzt' });
    const response = await mark(testApp, session, late.id, { state: 'present', version: '0' });
    assert.equal(response.headers.location, `/check/${DATE}?done=${room8.id}`);
  });
});

void test('the stylesheet makes mark buttons at least 44px in both directions', async () => {
  const css = await readFile(new URL('../../src/public/app.css', import.meta.url), 'utf8');
  const rule = /\.mark-button\s*\{([^}]*)\}/.exec(css)?.[1];
  assert.ok(rule, 'no .mark-button rule');
  for (const property of ['min-height', 'min-width']) {
    const value = new RegExp(`${property}:\\s*(\\d+)px`).exec(rule)?.[1];
    assert.ok(value && Number(value) >= 44, `${property} is at least 44px`);
  }
});

void test('residents and administrators get 403 for every check route', async (t) => {
  const { testApp } = await setup();
  t.after(() => testApp.close());
  const { app, pool } = testApp;

  const room = await createTestRoom(pool, 1, 'Ahorn');
  const resident = await createTestResident(pool, { roomId: room.id, username: 'bewohner.lina', firstName: 'Lina', familyName: 'Beispiel' });
  const residentPassword = 'bewohner.lina-Passwort-2026';
  await pool.query(
    `UPDATE users SET password_hash = $2, must_change_password = false,
       temp_password_expires_at = NULL WHERE id = $1`,
    [resident.userId, await hashPassword(residentPassword)]
  );
  const residentUser: TestUser = {
    id: resident.userId,
    username: 'bewohner.lina',
    role: 'resident',
    password: residentPassword
  };
  const admin = await createUser(pool, { username: 'adm.anna', role: 'administrator' });

  for (const user of [residentUser, admin]) {
    await t.test(`${user.role}`, async () => {
      const session = await login(app, user.username, user.password);
      const responses = [
        await get(app, '/check', session.cookies),
        await get(app, `/check/${DATE}`, session.cookies),
        await get(app, roomUrl(room.id), session.cookies),
        await mark(testApp, session, resident.id, { state: 'present', version: '0' })
      ];
      for (const response of responses) {
        assert.equal(response.statusCode, 403);
        assert.doesNotMatch(response.body, /Beispiel|Lina|Ahorn/);
      }
      assert.equal(await markCount(testApp), 0);

      const denied = await pool.query<{ route: string; method: string }>(
        `SELECT details->>'route' AS route, details->>'method' AS method FROM audit_log
         WHERE action = 'access.denied' AND actor_user_id = $1 ORDER BY id`,
        [user.id]
      );
      assert.deepEqual(denied.rows, [
        { method: 'GET', route: '/check' },
        { method: 'GET', route: '/check/:date' },
        { method: 'GET', route: '/check/:date/rooms/:roomId' },
        { method: 'POST', route: '/check/:date/residents/:residentId/mark' }
      ]);
    });
  }
});
