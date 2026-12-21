import assert from 'node:assert/strict';
import test from 'node:test';
import type { LightMyRequestResponse } from 'fastify';
import { buildTestApp, createUser, get, login, postForm } from '../helpers/app.ts';

// Names of residents and rooms are shown to staff on their pages only. They must
// never reach the application log, an error page or the audit log, and a
// resident must not see any of them.

const DATE = '2027-01-14';

const ROOMS = [
  { name: 'Kastanienhof', position: '1' },
  { name: 'Holunderweg', position: '2' }
];
const RESIDENTS = [
  { username: 'bew.eins', firstName: 'Zoë-Marie', familyName: 'Probestein', room: 0 },
  { username: 'bew.zwei', firstName: 'Aristide', familyName: 'Erfundnerin', room: 0 },
  { username: 'bew.drei', firstName: 'Timotheus', familyName: 'Musterholz', room: 1 }
];
const RENAMED_NAMES = [
  'Kastanienhof',
  'Ahornzimmer',
  'ZimmerFehler',
  'Zoë-Marie',
  'VornameNeu',
  'VornameFehler',
  'Probestein',
  'FamiliennameNeu',
  'FamiliennameFehler'
];
const SEEDED_NAMES = [
  ...ROOMS.map((room) => room.name),
  ...RESIDENTS.flatMap((resident) => [resident.firstName, resident.familyName]),
  ...RENAMED_NAMES
];

function assertNoName(text: string, where: string): void {
  for (const name of SEEDED_NAMES) {
    assert.ok(!text.includes(name), `${where} contains a seeded name`);
  }
}

function isErrorPage(response: LightMyRequestResponse): boolean {
  return response.statusCode >= 400 && response.body.includes('<h1>');
}

void test('stage 2 keeps names out of logs, error pages and the audit log', async (t) => {
  const clock = { now: new Date('2027-01-14T19:04:00Z') }; // 20:04 Vienna, check open
  const testApp = await buildTestApp({ now: () => clock.now });
  t.after(() => testApp.close());
  const { app, pool } = testApp;

  const admin = await createUser(pool, { username: 'anna.verwaltung', role: 'administrator' });
  const educator = await createUser(pool, { username: 'erik.betreuer', role: 'educator' });
  const secondEducator = await createUser(pool, { username: 'ella.betreuerin', role: 'educator' });
  const residentUser = await createUser(pool, { username: 'rafi.bewohner', role: 'resident' });
  const adminSession = await login(app, admin.username, admin.password);
  const educatorSession = await login(app, educator.username, educator.password);
  const secondSession = await login(app, secondEducator.username, secondEducator.password);
  const residentSession = await login(app, residentUser.username, residentUser.password);

  const errorPages: { label: string; response: LightMyRequestResponse }[] = [];

  // Set-up through the administrator's forms.
  for (const room of ROOMS) {
    const response = await postForm(app, '/rooms', adminSession.cookies, { ...room, _csrf: adminSession.csrfToken });
    assert.equal(response.statusCode, 303);
  }
  const roomIds = (await pool.query<{ id: string }>('SELECT id FROM rooms ORDER BY position')).rows.map((row) => row.id);
  assert.equal(roomIds.length, 2);
  // A taken room name is refused with an error message.
  const takenRoom = await postForm(app, '/rooms', adminSession.cookies, {
    name: ROOMS[0]!.name,
    position: '9',
    _csrf: adminSession.csrfToken
  });
  assert.equal(takenRoom.statusCode, 400);

  for (const resident of RESIDENTS) {
    const response = await postForm(app, '/residents', adminSession.cookies, {
      username: resident.username,
      firstName: resident.firstName,
      familyName: resident.familyName,
      roomId: roomIds[resident.room]!,
      _csrf: adminSession.csrfToken
    });
    assert.equal(response.statusCode, 200);
  }
  const residents = (await pool.query<{ id: string; first_name: string; room_id: string }>(
    'SELECT id, first_name, room_id FROM residents'
  )).rows;
  const residentId = (firstName: string) => residents.find((row) => row.first_name === firstName)!.id;
  const [zoe, aristide, timotheus] = RESIDENTS.map((resident) => residentId(resident.firstName)) as [string, string, string];

  const renamedRoom = await postForm(app, `/rooms/${roomIds[0]}`, adminSession.cookies, {
    name: 'Ahornzimmer',
    position: '1',
    _csrf: adminSession.csrfToken
  });
  assert.equal(renamedRoom.statusCode, 303);
  const renamedResident = await postForm(app, `/residents/${zoe}/name`, adminSession.cookies, {
    firstName: 'VornameNeu',
    familyName: 'FamiliennameNeu',
    _csrf: adminSession.csrfToken
  });
  assert.equal(renamedResident.statusCode, 303);

  await testApp.superPool.query(`
    CREATE FUNCTION force_room_update_failure() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      RAISE EXCEPTION 'Zimmer: % %', OLD.name, NEW.name;
    END $$;
    CREATE TRIGGER force_room_update_failure BEFORE UPDATE OF name ON rooms
      FOR EACH ROW EXECUTE FUNCTION force_room_update_failure();
    CREATE FUNCTION force_resident_rename_failure() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      RAISE EXCEPTION 'Bewohner: % % % %', OLD.first_name, OLD.family_name, NEW.first_name, NEW.family_name;
    END $$;
    CREATE TRIGGER force_resident_rename_failure BEFORE UPDATE OF first_name, family_name ON residents
      FOR EACH ROW EXECUTE FUNCTION force_resident_rename_failure()
  `);
  try {
    const roomFailure = await postForm(app, `/rooms/${roomIds[0]}`, adminSession.cookies, {
      name: 'ZimmerFehler',
      position: '1',
      _csrf: adminSession.csrfToken
    });
    assert.equal(roomFailure.statusCode, 500);
    errorPages.push({ label: 'room update server error', response: roomFailure });
    const residentFailure = await postForm(app, `/residents/${zoe}/name`, adminSession.cookies, {
      firstName: 'VornameFehler',
      familyName: 'FamiliennameFehler',
      _csrf: adminSession.csrfToken
    });
    assert.equal(residentFailure.statusCode, 500);
    errorPages.push({ label: 'resident rename server error', response: residentFailure });
  } finally {
    await testApp.superPool.query('DROP TRIGGER force_room_update_failure ON rooms');
    await testApp.superPool.query('DROP FUNCTION force_room_update_failure()');
    await testApp.superPool.query('DROP TRIGGER force_resident_rename_failure ON residents');
    await testApp.superPool.query('DROP FUNCTION force_resident_rename_failure()');
  }

  // A move and a move back.
  for (const target of [roomIds[1]!, roomIds[0]!]) {
    const moved = await postForm(app, `/residents/${aristide}/room`, adminSession.cookies, {
      roomId: target,
      _csrf: adminSession.csrfToken
    });
    assert.equal(moved.statusCode, 303);
  }

  // Marks.
  const mark = (session: typeof educatorSession, id: string, fields: Record<string, string>) =>
    postForm(app, `/check/${DATE}/residents/${id}/mark`, session.cookies, { _csrf: session.csrfToken, ...fields });
  assert.equal((await mark(educatorSession, zoe, { state: 'present', version: '0' })).statusCode, 303);
  assert.equal((await mark(educatorSession, aristide, { state: 'absent', version: '0' })).statusCode, 303);

  // A conflict: the second educator still sees "not yet checked".
  const conflict = await mark(secondSession, aristide, { state: 'present', version: '0' });
  assert.equal(conflict.statusCode, 409);
  // Control: staff pages show the names exactly as searched for below.
  assert.ok(conflict.body.includes('Erfundnerin, Aristide'));
  assert.ok(conflict.body.includes('FamiliennameNeu, VornameNeu'));
  assert.ok(conflict.body.includes('Ahornzimmer'));

  // A correction.
  const corrected = await mark(educatorSession, aristide, { state: 'present', version: '1', reason: 'returned_later' });
  assert.equal(corrected.statusCode, 303);

  // Refused requests with error pages.
  const invalid = await mark(educatorSession, timotheus, { state: 'unchecked', version: '0' });
  assert.equal(invalid.statusCode, 400);
  errorPages.push({ label: 'invalid state', response: invalid });
  const noReason = await mark(educatorSession, zoe, { state: 'absent', version: '1' });
  assert.equal(noReason.statusCode, 400);
  errorPages.push({ label: 'missing reason', response: noReason });
  assert.equal((await mark(educatorSession, timotheus, { state: 'present', version: '0' })).statusCode, 303);
  const oldDate = await postForm(app, `/check/2027-01-10/residents/${timotheus}/mark`, educatorSession.cookies, {
    _csrf: educatorSession.csrfToken,
    state: 'absent',
    version: '1',
    reason: 'other'
  });
  assert.equal(oldDate.statusCode, 404);
  errorPages.push({ label: 'old date', response: oldDate });
  const badMove = await postForm(app, `/residents/${zoe}/room`, adminSession.cookies, {
    roomId: '00000000-0000-4000-8000-000000000099',
    _csrf: adminSession.csrfToken
  });
  assert.equal(badMove.statusCode, 400);
  errorPages.push({ label: 'unknown room in a move', response: badMove });

  // A forced server error inside a stage 2 route, with names in the database error.
  await testApp.superPool.query(`
    CREATE FUNCTION force_mark_failure() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      RAISE EXCEPTION 'erzwungen für %', (SELECT first_name || ' ' || family_name || ' in ' || rooms.name
        FROM residents JOIN rooms ON rooms.id = residents.room_id WHERE residents.id = NEW.resident_id);
    END $$`);
  await testApp.superPool.query(`CREATE TRIGGER force_mark_failure BEFORE UPDATE ON attendance_marks
    FOR EACH ROW EXECUTE FUNCTION force_mark_failure()`);
  const failure = await mark(educatorSession, zoe, { state: 'absent', version: '1', reason: 'mistap' });
  await testApp.superPool.query('DROP TRIGGER force_mark_failure ON attendance_marks');
  await testApp.superPool.query('DROP FUNCTION force_mark_failure()');
  assert.equal(failure.statusCode, 500);
  assert.match(failure.body, /Ein unerwarteter Fehler ist aufgetreten/);
  errorPages.push({ label: 'server error', response: failure });

  await t.test('no captured log line contains a seeded name', () => {
    const lines = testApp.logs();
    assert.ok(lines.length > 0);
    assert.ok(lines.some((line) => line.includes('"statusCode":500')), 'the forced error was logged');
    lines.forEach((line, index) => assertNoName(line, `log line ${index}`));
  });

  await t.test('no error page contains a seeded name', () => {
    for (const { label, response } of errorPages) {
      assert.ok(isErrorPage(response), `${label} rendered an error page`);
      assertNoName(response.body, `error page "${label}"`);
    }
  });

  await t.test('no audit entry contains a seeded name', async () => {
    const rows = (await pool.query<{ entry: string; action: string }>(
      'SELECT action, row_to_json(audit_log)::text AS entry FROM audit_log ORDER BY id'
    )).rows;
    const actions = new Set(rows.map((row) => row.action));
    for (const action of [
      'room.created',
      'resident.created',
      'resident.moved',
      'attendance.corrected',
      'room.updated',
      'resident.renamed'
    ]) {
      assert.ok(actions.has(action), `the test wrote a ${action} entry`);
    }
    rows.forEach((row, index) => assertNoName(row.entry, `audit entry ${index} (${row.action})`));
  });

  await t.test("a resident's 403 pages contain no seeded name", async () => {
    const requests = [
      () => get(app, '/rooms', residentSession.cookies),
      () => postForm(app, '/rooms', residentSession.cookies, { name: 'Neu', position: '30', _csrf: residentSession.csrfToken }),
      () => get(app, '/residents/new', residentSession.cookies),
      () => postForm(app, '/residents', residentSession.cookies, {
        username: 'bew.vier',
        firstName: 'Lina',
        familyName: 'Beispiel',
        roomId: roomIds[0]!,
        _csrf: residentSession.csrfToken
      }),
      () => postForm(app, `/residents/${zoe}/room`, residentSession.cookies, { roomId: roomIds[1]!, _csrf: residentSession.csrfToken }),
      () => get(app, '/check', residentSession.cookies),
      () => get(app, `/check/${DATE}`, residentSession.cookies),
      () => get(app, `/check/${DATE}/rooms/${roomIds[0]!}`, residentSession.cookies),
      () => get(app, `/check/${DATE}/rooms/${roomIds[0]!}?done=${roomIds[1]!}`, residentSession.cookies),
      () => postForm(app, `/check/${DATE}/residents/${zoe}/mark`, residentSession.cookies, {
        state: 'present',
        version: '0',
        _csrf: residentSession.csrfToken
      })
    ];
    for (const request of requests) {
      const response = await request();
      assert.equal(response.statusCode, 403);
      assertNoName(response.body, 'a resident 403 page');
    }
  });
});
