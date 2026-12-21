import assert from 'node:assert/strict';
import test from 'node:test';
import type { LightMyRequestResponse } from 'fastify';
import { buildTestApp, createUser, get, login, postForm, startLogin, postLogin } from '../helpers/app.ts';
import type { LoggedIn } from '../helpers/app.ts';
import type { Resident } from '../../src/residents/repository.ts';
import type { Room } from '../../src/rooms/repository.ts';
import { createTestResident, createTestRoom } from '../helpers/facility.ts';

// Design section 12 and the risk "Names in logs": deactivation, a role change,
// recording and cancelling a range, a correction and history views must leave
// no name, room name, password or session token in the application log, an
// error page or the audit log. The new audit entries hold only IDs, roles,
// dates and codes.

const PAST_DATE = '2027-01-07';
const ROOMS = ['Kastanienhof', 'Holunderweg'];
const RESIDENTS = [
  { firstName: 'Zoë-Marie', familyName: 'Probestein', room: 0 },
  { firstName: 'Timotheus', familyName: 'Musterholz', room: 1 }
];
const SEEDED_NAMES = [...ROOMS, ...RESIDENTS.flatMap((resident) => [resident.firstName, resident.familyName])];

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const RANGE_ID = /^\d{1,18}$/;
const CODES = new Set(['educator', 'administrator', 'resident', 'present', 'absent', 'mistap', 'returned_later', 'other', 'deactivated']);

/** The keys each audited action may hold, and what kind of value each key holds. */
const DETAIL_KINDS: Record<string, Record<string, RegExp | Set<string>>> = {
  'account.deactivated': { role: CODES },
  'account.reactivated': { role: CODES },
  'account.role_changed': { from: CODES, to: CODES },
  'absence.excused': { residentId: UUID, absenceId: RANGE_ID, firstDate: DATE, lastDate: DATE },
  'absence.cancelled': { residentId: UUID, absenceId: RANGE_ID },
  'absence.ended': { residentId: UUID, absenceId: RANGE_ID, lastDate: DATE },
  'history.viewed': { checkDate: DATE },
  'attendance.corrected': {
    residentId: UUID,
    checkDate: DATE,
    from: CODES,
    to: CODES,
    reason: CODES,
    previousMarkedBy: UUID
  },
  'login.failed': { reason: CODES }
};

function isErrorPage(response: LightMyRequestResponse): boolean {
  return response.statusCode >= 400 && response.body.includes('<h1>');
}

void test('stage 4a keeps names, passwords and tokens out of logs, error pages and the audit log', async (t) => {
  // 20:04 Vienna time on the past date, so its check is open for the marks.
  const clock = { now: new Date('2027-01-07T19:04:00Z') };
  const testApp = await buildTestApp({ now: () => clock.now });
  t.after(() => testApp.close());
  const { app, pool } = testApp;

  /** Passwords and session tokens; none may appear anywhere checked below. */
  const secrets = new Set<string>();
  function remember(session: LoggedIn): LoggedIn {
    secrets.add(session.sessionToken);
    return session;
  }
  function assertClean(text: string, where: string): void {
    for (const name of SEEDED_NAMES) assert.ok(!text.includes(name), `${where} contains a seeded name`);
    for (const secret of secrets) assert.ok(!text.includes(secret), `${where} contains a password or session token`);
  }

  const admin = await createUser(pool, { username: 'anna.verwaltung', role: 'administrator' });
  const educator = await createUser(pool, { username: 'erik.betreuer', role: 'educator' });
  const target = await createUser(pool, { username: 'ella.betreuerin', role: 'educator' });
  for (const user of [admin, educator, target]) secrets.add(user.password);
  const adminSession = remember(await login(app, admin.username, admin.password));
  const educatorSession = remember(await login(app, educator.username, educator.password));
  const targetSession = remember(await login(app, target.username, target.password));

  const rooms: Room[] = [];
  for (const [index, name] of ROOMS.entries()) rooms.push(await createTestRoom(pool, index + 1, name));
  const residents: Resident[] = [];
  for (const resident of RESIDENTS) {
    residents.push(await createTestResident(pool, {
      roomId: rooms[resident.room]!.id,
      firstName: resident.firstName,
      familyName: resident.familyName
    }));
  }
  const zoe = residents[0]!;

  const errorPages: { label: string; response: LightMyRequestResponse }[] = [];

  // A mark by one educator and a correction by another on the past date.
  const markUrl = `/check/${PAST_DATE}/residents/${zoe.id}/mark`;
  const first = await postForm(app, markUrl, targetSession.cookies, {
    state: 'absent', version: '0', _csrf: targetSession.csrfToken
  });
  assert.equal(first.statusCode, 303);
  clock.now = new Date('2027-01-07T19:30:00Z');
  const correction = await postForm(app, markUrl, educatorSession.cookies, {
    state: 'present', version: '1', reason: 'returned_later', _csrf: educatorSession.csrfToken
  });
  assert.equal(correction.statusCode, 303);

  // A week later, 20:04 Vienna time on 14 January.
  clock.now = new Date('2027-01-14T19:04:00Z');

  // Deactivation: the open session stops working and the login fails.
  const deactivate = await postForm(app, `/accounts/${target.id}/deactivate`, adminSession.cookies, {
    _csrf: adminSession.csrfToken
  });
  assert.equal(deactivate.statusCode, 303);
  const leftover = await get(app, '/', targetSession.cookies);
  assert.equal(leftover.statusCode, 303);
  assert.equal(leftover.headers.location, '/login');
  const start = await startLogin(app);
  const refusedLogin = await postLogin(app, start.cookies, {
    username: target.username, password: target.password, _csrf: start.csrfToken
  });
  assert.equal(refusedLogin.statusCode, 401);
  errorPages.push({ label: 'deactivated login', response: refusedLogin });
  const roleOfDeactivated = await postForm(app, `/accounts/${target.id}/role`, adminSession.cookies, {
    role: 'administrator', _csrf: adminSession.csrfToken
  });
  assert.equal(roleOfDeactivated.statusCode, 409);
  errorPages.push({ label: 'role change of a deactivated account', response: roleOfDeactivated });
  const own = await postForm(app, `/accounts/${admin.id}/deactivate`, adminSession.cookies, {
    _csrf: adminSession.csrfToken
  });
  assert.equal(own.statusCode, 403);
  errorPages.push({ label: 'own account', response: own });

  // Reactivation and a role change.
  const reactivate = await postForm(app, `/accounts/${target.id}/reactivate`, adminSession.cookies, {
    _csrf: adminSession.csrfToken
  });
  assert.equal(reactivate.statusCode, 303);
  const promote = await postForm(app, `/accounts/${target.id}/role`, adminSession.cookies, {
    role: 'administrator', _csrf: adminSession.csrfToken
  });
  assert.equal(promote.statusCode, 303);
  const residentRole = await postForm(app, `/accounts/${zoe.userId}/role`, adminSession.cookies, {
    role: 'educator', _csrf: adminSession.csrfToken
  });
  assert.equal(residentRole.statusCode, 400);
  errorPages.push({ label: 'role change of a resident', response: residentRole });

  // Recording and cancelling ranges.
  const absencesUrl = `/absences/residents/${zoe.id}`;
  const record = (session: LoggedIn, firstDate: string, lastDate: string) =>
    postForm(app, absencesUrl, session.cookies, { firstDate, lastDate, _csrf: session.csrfToken });
  assert.equal((await record(educatorSession, '2027-01-20', '2027-01-22')).statusCode, 303);
  assert.equal((await record(adminSession, '2027-01-14', '2027-01-15')).statusCode, 303);
  const ranges = (await pool.query<{ id: string; first_date: string }>(
    "SELECT id, to_char(first_date, 'YYYY-MM-DD') AS first_date FROM excused_absences ORDER BY first_date"
  )).rows;
  const started = ranges.find((range) => range.first_date === '2027-01-14')!;
  const upcoming = ranges.find((range) => range.first_date === '2027-01-20')!;
  const cancel = (id: string) => postForm(app, `/absences/${id}/cancel`, educatorSession.cookies, {
    _csrf: educatorSession.csrfToken
  });
  assert.equal((await cancel(upcoming.id)).statusCode, 303);
  // The next evening the range is running: it can be ended once, then it is over.
  const sameEvening = clock.now;
  clock.now = new Date('2027-01-15T19:04:00Z');
  assert.equal((await cancel(started.id)).statusCode, 303);
  const overCancel = await cancel(started.id);
  assert.equal(overCancel.statusCode, 409);
  errorPages.push({ label: 'cancelling a range that is over', response: overCancel });
  clock.now = sameEvening;
  const unknownRange = await cancel('999999');
  assert.equal(unknownRange.statusCode, 404);
  errorPages.push({ label: 'unknown range', response: unknownRange });
  // Control: the staff pages show the names exactly as searched for below.
  const absencesPage = await get(app, absencesUrl, educatorSession.cookies);
  assert.equal(absencesPage.statusCode, 200);
  assert.ok(absencesPage.body.includes('Probestein, Zoë-Marie'));
  assert.ok(absencesPage.body.includes('Kastanienhof'));

  // History views, refused ones and one that does not exist.
  const history = await get(app, `/history/${PAST_DATE}`, educatorSession.cookies);
  assert.equal(history.statusCode, 200);
  assert.ok(history.body.includes('Probestein, Zoë-Marie'));
  assert.ok(history.body.includes('Holunderweg'));
  assert.equal((await get(app, '/history', educatorSession.cookies)).statusCode, 303);
  const future = await get(app, '/history/2027-01-20', educatorSession.cookies);
  assert.equal(future.statusCode, 404);
  errorPages.push({ label: 'future history date', response: future });
  const adminHistory = await get(app, `/history/${PAST_DATE}`, adminSession.cookies);
  assert.equal(adminHistory.statusCode, 403);
  errorPages.push({ label: 'administrator on history', response: adminHistory });

  // A forced server error while recording a range, with names in the database error.
  await testApp.superPool.query(`
    CREATE FUNCTION force_absence_failure() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      RAISE EXCEPTION 'erzwungen für %', (SELECT first_name || ' ' || family_name || ' in ' || rooms.name
        FROM residents JOIN rooms ON rooms.id = residents.room_id WHERE residents.id = NEW.resident_id);
    END $$`);
  await testApp.superPool.query(`CREATE TRIGGER force_absence_failure BEFORE INSERT ON excused_absences
    FOR EACH ROW EXECUTE FUNCTION force_absence_failure()`);
  const failure = await record(educatorSession, '2027-02-01', '2027-02-02');
  await testApp.superPool.query('DROP TRIGGER force_absence_failure ON excused_absences');
  await testApp.superPool.query('DROP FUNCTION force_absence_failure()');
  assert.equal(failure.statusCode, 500);
  assert.match(failure.body, /Ein unerwarteter Fehler ist aufgetreten/);
  errorPages.push({ label: 'server error', response: failure });

  await t.test('no captured log line contains a seeded name, password or session token', () => {
    const lines = testApp.logs();
    assert.ok(lines.length > 0);
    assert.ok(lines.some((line) => line.includes('"statusCode":500')), 'the forced error was logged');
    lines.forEach((line, index) => assertClean(line, `log line ${index}`));
  });

  await t.test('no error page contains a seeded name, password or session token', () => {
    for (const { label, response } of errorPages) {
      assert.ok(isErrorPage(response), `${label} rendered an error page`);
      assertClean(response.body, `error page "${label}"`);
    }
  });

  await t.test('no audit entry contains a seeded name, password or session token', async () => {
    const rows = (await pool.query<{ entry: string; action: string }>(
      'SELECT action, row_to_json(audit_log)::text AS entry FROM audit_log ORDER BY id'
    )).rows;
    const actions = new Set(rows.map((row) => row.action));
    for (const action of Object.keys(DETAIL_KINDS)) {
      assert.ok(actions.has(action), `the test wrote a ${action} entry`);
    }
    rows.forEach((row, index) => assertClean(row.entry, `audit entry ${index} (${row.action})`));
  });

  await t.test('the new audit entries hold only IDs, roles, dates and codes', async () => {
    const rows = (await pool.query<{ action: string; details: Record<string, unknown> }>(
      'SELECT action, details FROM audit_log WHERE action = ANY($1) ORDER BY id',
      [Object.keys(DETAIL_KINDS)]
    )).rows;
    for (const row of rows) {
      const kinds = DETAIL_KINDS[row.action]!;
      assert.deepEqual(Object.keys(row.details).sort(), Object.keys(kinds).sort(), `${row.action} details`);
      for (const [key, value] of Object.entries(row.details)) {
        const kind = kinds[key]!;
        assert.ok(typeof value === 'string', `${row.action}.${key} is not a string`);
        assert.ok(kind instanceof Set ? kind.has(value) : kind.test(value), `${row.action}.${key} holds an unexpected value`);
      }
    }

    const details = (action: string) => rows.filter((row) => row.action === action).map((row) => row.details);
    assert.deepEqual(details('account.deactivated'), [{ role: 'educator' }]);
    assert.deepEqual(details('account.reactivated'), [{ role: 'educator' }]);
    assert.deepEqual(details('account.role_changed'), [{ from: 'educator', to: 'administrator' }]);
    assert.deepEqual(details('absence.excused'), [
      { residentId: zoe.id, absenceId: upcoming.id, firstDate: '2027-01-20', lastDate: '2027-01-22' },
      { residentId: zoe.id, absenceId: started.id, firstDate: '2027-01-14', lastDate: '2027-01-15' }
    ]);
    assert.deepEqual(details('absence.cancelled'), [{ residentId: zoe.id, absenceId: upcoming.id }]);
    assert.deepEqual(details('absence.ended'), [
      { residentId: zoe.id, absenceId: started.id, lastDate: '2027-01-14' }
    ]);
    assert.deepEqual(details('history.viewed'), [{ checkDate: PAST_DATE }]);
    assert.deepEqual(details('attendance.corrected'), [{
      residentId: zoe.id,
      checkDate: PAST_DATE,
      from: 'absent',
      to: 'present',
      reason: 'returned_later',
      previousMarkedBy: target.id
    }]);
    assert.deepEqual(details('login.failed'), [{ reason: 'deactivated' }]);
  });
});
