import assert from 'node:assert/strict';
import test from 'node:test';
import type { LightMyRequestResponse } from 'fastify';
import { buildTestApp, createUser, get, login, postForm, responseCookies } from '../helpers/app.ts';
import type { LoggedIn } from '../helpers/app.ts';

// Design section 11 and "Personal data in logs": residents' reports, a refused
// report and the entry after a password reset must leave no name, room name,
// password or session token in the application log, an error page or the
// audit log. Audit details for reports hold internal IDs only.

const ROOMS = [
  { name: 'Kastanienhof', position: '1' },
  { name: 'Holunderweg', position: '2' }
];
const RESIDENTS = [
  { username: 'bew.eins', firstName: 'Zoë-Marie', familyName: 'Probestein', room: 0 },
  { username: 'bew.zwei', firstName: 'Timotheus', familyName: 'Musterholz', room: 1 }
];
const SEEDED_NAMES = [
  ...ROOMS.map((room) => room.name),
  ...RESIDENTS.flatMap((resident) => [resident.firstName, resident.familyName])
];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function temporaryPasswordFrom(response: LightMyRequestResponse): string {
  const match = /<strong class="temporary-password">([^<]+)<\/strong>/.exec(response.body);
  if (!match?.[1]) throw new Error('No temporary password on the page');
  return match[1];
}

function isErrorPage(response: LightMyRequestResponse): boolean {
  return response.statusCode >= 400 && response.body.includes('<h1>');
}

void test('stage 3 keeps names, passwords and tokens out of logs, error pages and the audit log', async (t) => {
  const clock = { now: new Date('2027-01-14T19:04:00Z') }; // 20:04 Vienna, check open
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
  secrets.add(admin.password);
  secrets.add(educator.password);
  const adminSession = remember(await login(app, admin.username, admin.password));
  const educatorSession = remember(await login(app, educator.username, educator.password));

  const errorPages: { label: string; response: LightMyRequestResponse }[] = [];

  // Set-up through the administrator's forms.
  for (const room of ROOMS) {
    const response = await postForm(app, '/rooms', adminSession.cookies, { ...room, _csrf: adminSession.csrfToken });
    assert.equal(response.statusCode, 303);
  }
  const roomIds = (await pool.query<{ id: string }>('SELECT id FROM rooms ORDER BY position')).rows.map((row) => row.id);
  const temporaryPasswords: string[] = [];
  for (const resident of RESIDENTS) {
    const response = await postForm(app, '/residents', adminSession.cookies, {
      username: resident.username,
      firstName: resident.firstName,
      familyName: resident.familyName,
      roomId: roomIds[resident.room]!,
      _csrf: adminSession.csrfToken
    });
    assert.equal(response.statusCode, 200);
    const temporary = temporaryPasswordFrom(response);
    secrets.add(temporary);
    temporaryPasswords.push(temporary);
  }
  const zoe = (await pool.query<{ id: string; user_id: string }>(
    'SELECT id, user_id FROM residents WHERE first_name = $1',
    [RESIDENTS[0]!.firstName]
  )).rows[0]!;

  /** First login with a temporary password, the forced change, then a fresh login. */
  async function setOwnPassword(username: string, temporary: string, newPassword: string): Promise<LoggedIn> {
    secrets.add(newPassword);
    const first = remember(await login(app, username, temporary));
    assert.equal(first.location, '/password');
    const changed = await postForm(app, '/password', first.cookies, { _csrf: first.csrfToken, new_password: newPassword });
    assert.equal(changed.statusCode, 200);
    for (const value of Object.values(responseCookies(changed))) if (value) secrets.add(value);
    const session = remember(await login(app, username, newPassword));
    assert.equal(session.location, '/');
    return session;
  }

  let zoeSession = await setOwnPassword(RESIDENTS[0]!.username, temporaryPasswords[0]!, 'Wolkenkratzer-am-Fluss-9');
  const timoSession = await setOwnPassword(RESIDENTS[1]!.username, temporaryPasswords[1]!, 'Leuchtturm-im-Nebel-47');

  const report = (session: LoggedIn, state: string) =>
    postForm(app, '/me/report', session.cookies, { _csrf: session.csrfToken, state });

  // Ordinary reports by both residents.
  assert.equal((await report(zoeSession, 'left')).statusCode, 303);
  assert.equal((await report(zoeSession, 'returned')).statusCode, 303);
  assert.equal((await report(timoSession, 'left')).statusCode, 303);
  // The pages that show them: the resident's own page and the educator's check.
  assert.equal((await get(app, '/me', zoeSession.cookies)).statusCode, 200);
  const overview = await get(app, '/check/2027-01-14', educatorSession.cookies);
  assert.equal(overview.statusCode, 200);
  // Control: staff pages show the names exactly as searched for below.
  assert.ok(overview.body.includes('Probestein, Zoë-Marie'));
  assert.ok(overview.body.includes('Holunderweg'));

  // A reset by the administrator, then the first report after it.
  clock.now = new Date('2027-01-14T19:10:00Z');
  const reset = await postForm(app, `/accounts/${zoe.user_id}/password-reset`, adminSession.cookies, {
    _csrf: adminSession.csrfToken
  });
  assert.equal(reset.statusCode, 200);
  const resetPassword = temporaryPasswordFrom(reset);
  secrets.add(resetPassword);
  zoeSession = await setOwnPassword(RESIDENTS[0]!.username, resetPassword, 'Sonnenblumen-hinter-Glas-3');
  assert.equal((await report(zoeSession, 'left')).statusCode, 303);

  // Refused requests with error pages.
  const invalid = await report(zoeSession, 'irgendwo');
  assert.equal(invalid.statusCode, 400);
  errorPages.push({ label: 'invalid state', response: invalid });
  const staffOnMe = await get(app, '/me', educatorSession.cookies);
  assert.equal(staffOnMe.statusCode, 403);
  errorPages.push({ label: 'educator on /me', response: staffOnMe });
  const staffReport = await report(adminSession, 'left');
  assert.equal(staffReport.statusCode, 403);
  errorPages.push({ label: 'administrator report', response: staffReport });

  // The rate limit: two hours later, 30 changes are stored and the next is refused.
  clock.now = new Date('2027-01-14T21:30:00Z');
  for (let index = 0; index < 30; index += 1) {
    assert.equal((await report(zoeSession, index % 2 === 0 ? 'returned' : 'left')).statusCode, 303);
  }
  const limited = await report(zoeSession, 'returned');
  assert.equal(limited.statusCode, 429);
  errorPages.push({ label: 'rate limit', response: limited });

  // A forced server error while storing a report, with names in the database error.
  clock.now = new Date('2027-01-14T23:00:00Z');
  await testApp.superPool.query(`
    CREATE FUNCTION force_report_failure() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      RAISE EXCEPTION 'erzwungen für %', (SELECT first_name || ' ' || family_name || ' in ' || rooms.name
        FROM residents JOIN rooms ON rooms.id = residents.room_id WHERE residents.id = NEW.resident_id);
    END $$`);
  await testApp.superPool.query(`CREATE TRIGGER force_report_failure BEFORE INSERT ON presence_reports
    FOR EACH ROW EXECUTE FUNCTION force_report_failure()`);
  const failure = await report(timoSession, 'returned');
  await testApp.superPool.query('DROP TRIGGER force_report_failure ON presence_reports');
  await testApp.superPool.query('DROP FUNCTION force_report_failure()');
  assert.equal(failure.statusCode, 500);
  assert.match(failure.body, /Ein unerwarteter Fehler ist aufgetreten/);
  errorPages.push({ label: 'server error', response: failure });

  await t.test('no captured log line contains a seeded name, password or session token', () => {
    const lines = testApp.logs();
    assert.ok(lines.length > 0);
    assert.ok(lines.some((line) => line.includes('"statusCode":500')), 'the forced error was logged');
    assert.ok(lines.some((line) => line.includes('"statusCode":429')), 'the refused report was logged');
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
    for (const action of ['password.reset', 'presence.reported_after_reset', 'presence.rate_limited', 'access.denied']) {
      assert.ok(actions.has(action), `the test wrote a ${action} entry`);
    }
    rows.forEach((row, index) => assertClean(row.entry, `audit entry ${index} (${row.action})`));
  });

  await t.test('audit details for reports hold only internal IDs', async () => {
    const rows = (await pool.query<{ action: string; details: Record<string, unknown> }>(
      `SELECT action, details FROM audit_log WHERE action LIKE 'presence.%' ORDER BY id`
    )).rows;
    assert.deepEqual(rows.map((row) => row.action), ['presence.reported_after_reset', 'presence.rate_limited']);
    const allowedKeys: Record<string, string[]> = {
      'presence.reported_after_reset': ['resetByUserId', 'residentId'],
      'presence.rate_limited': ['residentId']
    };
    for (const row of rows) {
      assert.deepEqual(Object.keys(row.details).sort(), allowedKeys[row.action], `${row.action} details`);
      for (const value of Object.values(row.details)) {
        assert.ok(typeof value === 'string' && UUID.test(value), `${row.action} holds a value that is not an ID`);
      }
    }
    assert.deepEqual(rows[0]!.details, { residentId: zoe.id, resetByUserId: admin.id });
    assert.deepEqual(rows[1]!.details, { residentId: zoe.id });
  });
});
