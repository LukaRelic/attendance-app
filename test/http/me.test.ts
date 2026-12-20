import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import type { LightMyRequestResponse } from 'fastify';
import type { Pool } from 'pg';
import { hashPassword } from '../../src/auth/passwords.ts';
import type { Resident } from '../../src/residents/repository.ts';
import { buildTestApp, createUser, get, login, postForm, responseCookies } from '../helpers/app.ts';
import type { LoggedIn, TestApp } from '../helpers/app.ts';
import { createTestResident, createTestRoom } from '../helpers/facility.ts';

// 20:04 Vienna time on Thursday 14 January 2027 (UTC+1).
const START = '2027-01-14T19:04:00Z';
const DATE = '2027-01-14';

interface ReportRow {
  state: string;
  reported_at: Date;
}

interface ResidentAccount {
  resident: Resident;
  username: string;
  password: string;
}

/** A resident with a room and a known, already changed password. */
async function createResidentAccount(
  pool: Pool,
  input: { roomId: string; username: string; firstName: string; familyName: string }
): Promise<ResidentAccount> {
  const resident = await createTestResident(pool, input);
  const password = `${input.username}-Passwort-2026`;
  await pool.query(
    `UPDATE users SET password_hash = $2, must_change_password = false,
       temp_password_expires_at = NULL WHERE id = $1`,
    [resident.userId, await hashPassword(password)]
  );
  return { resident, username: input.username, password };
}

async function reportRows(testApp: TestApp, residentId: string): Promise<ReportRow[]> {
  const result = await testApp.pool.query<ReportRow>(
    'SELECT state, reported_at FROM presence_reports WHERE resident_id = $1 ORDER BY reported_at, id',
    [residentId]
  );
  return result.rows;
}

async function reportCount(testApp: TestApp): Promise<number> {
  const result = await testApp.pool.query<{ count: string }>('SELECT count(*) FROM presence_reports');
  return Number(result.rows[0]?.count);
}

async function auditCount(testApp: TestApp, action: string): Promise<number> {
  const result = await testApp.pool.query<{ count: string }>(
    'SELECT count(*) FROM audit_log WHERE action = $1',
    [action]
  );
  return Number(result.rows[0]?.count);
}

function report(
  testApp: TestApp,
  session: LoggedIn,
  fields: Record<string, string>,
  url = '/me/report'
): Promise<LightMyRequestResponse> {
  return postForm(testApp.app, url, session.cookies, { _csrf: session.csrfToken, ...fields });
}

/** The status line at the top of the residents' page. */
function statusLine(html: string): string {
  const match = /<p class="me-status[^"]*">([\s\S]*?)<\/p>/.exec(html);
  assert.ok(match?.[1], 'no status line on the page');
  return match[1].replace(/<[^>]+>/g, '');
}

/** The items of the history list, as text. */
function historyItems(html: string): string[] {
  const list = /<ul class="report-history">([\s\S]*?)<\/ul>/.exec(html)?.[1] ?? '';
  return [...list.matchAll(/<li>([\s\S]*?)<\/li>/g)].map((match) => match[1]!.trim());
}

function assertRedirectToMe(response: LightMyRequestResponse): void {
  assert.equal(response.statusCode, 303);
  assert.equal(response.headers.location, '/me');
}

async function setup(start = START) {
  const clock = { now: new Date(start) };
  const testApp = await buildTestApp({ now: () => clock.now });
  const room = await createTestRoom(testApp.pool, 1, 'Ahorn');
  return { clock, testApp, room };
}

void test('the residents\' page and storing a report', async (t) => {
  const { clock, testApp, room } = await setup();
  t.after(() => testApp.close());
  const { app } = testApp;
  const lina = await createResidentAccount(testApp.pool, {
    roomId: room.id,
    username: 'lina.beispiel',
    firstName: 'Lina',
    familyName: 'Beispiel'
  });
  const session = await login(app, lina.username, lina.password);

  await t.test('a resident without reports sees "Noch keine Meldung" and both buttons', async () => {
    const response = await get(app, '/me', session.cookies);
    assert.equal(response.statusCode, 200);
    assert.equal(statusLine(response.body), 'Noch keine Meldung');
    const forms = [...response.body.matchAll(/<form class="report-form" method="post" action="\/me\/report">([\s\S]*?)<\/form>/g)];
    assert.equal(forms.length, 2);
    assert.match(forms[0]![1]!, /name="state" value="left"[\s\S]*class="report-button"[^>]*>Ich gehe</);
    assert.match(forms[1]![1]!, /name="state" value="returned"[\s\S]*class="report-button"[^>]*>Ich bin zurück</);
    for (const form of forms) assert.match(form[1]!, new RegExp(`name="_csrf" value="${session.csrfToken}"`));
    assert.match(response.body, /In den letzten 7 Tagen gibt es keine Meldungen\./);
  });

  await t.test('/me is not cached and contains no script', async () => {
    const response = await get(app, '/me', session.cookies);
    assert.equal(response.headers['cache-control'], 'no-store');
    assert.doesNotMatch(response.body, /<script/i);
  });

  await t.test('"Ich gehe" stores a report with the clock and redirects to /me', async () => {
    const response = await report(testApp, session, { state: 'left' });
    assertRedirectToMe(response);
    assert.deepEqual(await reportRows(testApp, lina.resident.id), [{ state: 'left', reported_at: clock.now }]);

    const page = await get(app, '/me', session.cookies);
    assert.equal(statusLine(page.body), 'außer Haus, selbst gemeldet, 20:04');
    assert.deepEqual(historyItems(page.body), ['Do., 14.01., 20:04: außer Haus, selbst gemeldet']);
    assert.doesNotMatch(page.body, /<script/i);
  });

  await t.test('an unknown, empty, missing or overlong state gets 400 and stores nothing', async () => {
    const before = await reportCount(testApp);
    const cases: Record<string, string>[] = [
      { state: 'present' },
      { state: 'absent' },
      { state: '' },
      {},
      { state: 'left'.repeat(5) }
    ];
    for (const fields of cases) {
      const response = await report(testApp, session, fields);
      assert.equal(response.statusCode, 400, JSON.stringify(fields));
      assert.match(response.body, /Diese Meldung ist ungültig/);
    }
    assert.equal(await reportCount(testApp), before);
  });

  await t.test('an extra text field is stored nowhere', async () => {
    const secret = 'Bin bei Tante Edeltraud im Gartenhaus';
    clock.now = new Date('2027-01-14T19:20:00Z');
    const response = await report(testApp, session, { state: 'returned', note: secret, comment: secret });
    assertRedirectToMe(response);
    assert.deepEqual((await reportRows(testApp, lina.resident.id)).map((row) => row.state), ['left', 'returned']);

    const stored = await testApp.pool.query<{ text: string }>(
      `SELECT coalesce(string_agg(row_to_json(p)::text, ''), '') AS text FROM presence_reports p
       UNION ALL SELECT coalesce(string_agg(row_to_json(a)::text, ''), '') FROM audit_log a
       UNION ALL SELECT coalesce(string_agg(row_to_json(u)::text, ''), '') FROM users u
       UNION ALL SELECT coalesce(string_agg(row_to_json(r)::text, ''), '') FROM residents r`
    );
    for (const row of stored.rows) assert.ok(!row.text.includes('Edeltraud'));
    assert.ok(!testApp.logs().some((line) => line.includes('Edeltraud')));
    assert.ok(!(await get(app, '/me', session.cookies)).body.includes('Edeltraud'));
  });
});

void test('the status rule', async (t) => {
  const { clock, testApp, room } = await setup();
  t.after(() => testApp.close());
  const { app, pool } = testApp;
  const educator = await createUser(pool, { username: 'erik.betreuer', role: 'educator' });
  const educatorSession = await login(app, educator.username, educator.password);

  async function newResident(username: string): Promise<{ account: ResidentAccount; session: LoggedIn }> {
    const account = await createResidentAccount(pool, {
      roomId: room.id,
      username,
      firstName: 'Zoë',
      familyName: 'Probestein'
    });
    return { account, session: await login(app, account.username, account.password) };
  }

  async function markPresent(residentId: string): Promise<void> {
    const response = await postForm(app, `/check/${DATE}/residents/${residentId}/mark`, educatorSession.cookies, {
      _csrf: educatorSession.csrfToken,
      state: 'present',
      version: '0'
    });
    assert.equal(response.statusCode, 303);
  }

  await t.test('a newer report beats a mark', async () => {
    const { account, session } = await newResident('zoe.neuer');
    clock.now = new Date('2027-01-14T19:04:00Z'); // 20:04
    await markPresent(account.resident.id);
    clock.now = new Date('2027-01-14T19:30:00Z'); // 20:30
    assertRedirectToMe(await report(testApp, session, { state: 'left' }));

    const page = await get(app, '/me', session.cookies);
    assert.equal(statusLine(page.body), 'außer Haus, selbst gemeldet, 20:30');
    assert.doesNotMatch(page.body, /von Erzieher\/in bestätigt/);
    assert.doesNotMatch(page.body, /anwesend/i);
  });

  await t.test('a newer mark shows "anwesend" and "von Erzieher/in bestätigt" without the educator\'s username', async () => {
    const { account, session } = await newResident('zoe.markiert');
    clock.now = new Date('2027-01-14T18:50:00Z'); // 19:50
    assertRedirectToMe(await report(testApp, session, { state: 'returned' }));
    clock.now = new Date('2027-01-14T19:04:00Z'); // 20:04
    await markPresent(account.resident.id);

    const page = await get(app, '/me', session.cookies);
    assert.equal(statusLine(page.body), 'Anwesend, von Erzieher/in bestätigt, 20:04');
    assert.ok(!page.body.includes(educator.username));
    assert.ok(!page.body.includes('erik'));
    // The own report stays in the history, labelled as self-reported.
    assert.deepEqual(historyItems(page.body), ['Do., 14.01., 19:50: zurück im Haus, selbst gemeldet']);
  });

  await t.test('a mark at exactly the time of a report is shown', async () => {
    const { account, session } = await newResident('zoe.gleichzeitig');
    clock.now = new Date('2027-01-14T19:40:00Z');
    assertRedirectToMe(await report(testApp, session, { state: 'left' }));
    await markPresent(account.resident.id);
    const page = await get(app, '/me', session.cookies);
    assert.equal(statusLine(page.body), 'Anwesend, von Erzieher/in bestätigt, 20:40');
  });

  await t.test('"Ich bin zurück" is never shown as "anwesend" or as confirmed', async () => {
    const { session } = await newResident('zoe.zurueck');
    clock.now = new Date('2027-01-14T19:10:00Z'); // 20:10
    assertRedirectToMe(await report(testApp, session, { state: 'returned' }));

    const page = await get(app, '/me', session.cookies);
    assert.equal(statusLine(page.body), 'zurück im Haus, selbst gemeldet, 20:10');
    assert.doesNotMatch(page.body, /anwesend/i);
    assert.doesNotMatch(page.body, /bestätigt/);
  });

  await t.test('at 06:00 the next morning yesterday\'s mark is no longer shown', async () => {
    const { account, session } = await newResident('zoe.morgen');
    clock.now = new Date('2027-01-14T17:00:00Z'); // 18:00
    assertRedirectToMe(await report(testApp, session, { state: 'left' }));
    clock.now = new Date('2027-01-14T19:04:00Z'); // 20:04
    await markPresent(account.resident.id);

    clock.now = new Date('2027-01-15T04:59:00Z'); // 05:59, the check is still open
    assert.equal(statusLine((await get(app, '/me', session.cookies)).body), 'Anwesend, von Erzieher/in bestätigt, 20:04');

    clock.now = new Date('2027-01-15T05:00:00Z'); // 06:00
    const page = await get(app, '/me', session.cookies);
    assert.equal(statusLine(page.body), 'außer Haus, selbst gemeldet, Do., 14.01., 18:00');
    assert.doesNotMatch(page.body, /bestätigt/);
  });

  await t.test('reports at 23:50 and 06:10 are both stored and the page at 06:15 shows the 06:10 report', async () => {
    const { account, session } = await newResident('zoe.nacht');
    const late = new Date('2027-01-14T22:50:00Z'); // 23:50
    const early = new Date('2027-01-15T05:10:00Z'); // 06:10 next morning
    clock.now = late;
    assertRedirectToMe(await report(testApp, session, { state: 'left' }));
    clock.now = early;
    assertRedirectToMe(await report(testApp, session, { state: 'returned' }));
    assert.deepEqual(await reportRows(testApp, account.resident.id), [
      { state: 'left', reported_at: late },
      { state: 'returned', reported_at: early }
    ]);

    clock.now = new Date('2027-01-15T05:15:00Z'); // 06:15
    const page = await get(app, '/me', session.cookies);
    assert.equal(statusLine(page.body), 'zurück im Haus, selbst gemeldet, 06:10');
    assert.deepEqual(historyItems(page.body), [
      'Fr., 15.01., 06:10: zurück im Haus, selbst gemeldet',
      'Do., 14.01., 23:50: außer Haus, selbst gemeldet'
    ]);
  });
});

void test('the 7-day history', async (t) => {
  // Monday 15 March 2027, 12:00 Vienna time (UTC+1, before the change to summer time).
  const { clock, testApp, room } = await setup('2027-03-15T11:00:00Z');
  t.after(() => testApp.close());
  const { app, pool } = testApp;
  const otherRoom = await createTestRoom(pool, 2, 'Birke');
  const lina = await createResidentAccount(pool, {
    roomId: room.id,
    username: 'lina.beispiel',
    firstName: 'Lina',
    familyName: 'Beispiel'
  });
  const timo = await createResidentAccount(pool, {
    roomId: otherRoom.id,
    username: 'timo.muster',
    firstName: 'Timo',
    familyName: 'Muster'
  });
  const linaSession = await login(app, lina.username, lina.password);
  const timoSession = await login(app, timo.username, timo.password);

  const tooOld = new Date('2027-03-08T22:59:00Z'); // 23:59 on 8 March
  const oldest = new Date('2027-03-08T23:00:00Z'); // 00:00 on 9 March
  const today = new Date('2027-03-15T09:00:00Z'); // 10:00 on 15 March
  for (const [at, state] of [[tooOld, 'left'], [oldest, 'returned'], [today, 'left']] as const) {
    clock.now = at;
    assertRedirectToMe(await report(testApp, linaSession, { state }));
  }
  clock.now = new Date('2027-03-15T10:11:00Z'); // 11:11
  assertRedirectToMe(await report(testApp, timoSession, { state: 'left' }));
  clock.now = new Date('2027-03-15T11:00:00Z');

  await t.test('reports from 00:00 on 9 March are listed newest first, 23:59 on 8 March is not', async () => {
    const page = await get(app, '/me', linaSession.cookies);
    assert.equal(page.statusCode, 200);
    assert.deepEqual(historyItems(page.body), [
      'Mo., 15.03., 10:00: außer Haus, selbst gemeldet',
      'Di., 09.03., 00:00: zurück im Haus, selbst gemeldet'
    ]);
    assert.ok(!page.body.includes('08.03.'));
    assert.ok(!page.body.includes('23:59'));
  });

  await t.test('both rows still exist in the database', async () => {
    assert.deepEqual(await reportRows(testApp, lina.resident.id), [
      { state: 'left', reported_at: tooOld },
      { state: 'returned', reported_at: oldest },
      { state: 'left', reported_at: today }
    ]);
  });

  await t.test('resident A\'s page shows no report, name or room of resident B', async () => {
    const page = await get(app, '/me', linaSession.cookies);
    for (const text of ['Timo', 'Muster', 'timo.muster', 'Birke', '11:11', timo.resident.id, timo.resident.userId]) {
      assert.ok(!page.body.includes(text), `page contains ${text}`);
    }
    const other = await get(app, '/me', timoSession.cookies);
    assert.deepEqual(historyItems(other.body), ['Mo., 15.03., 11:11: außer Haus, selbst gemeldet']);
  });
});

void test('forged fields are ignored', async (t) => {
  const { clock, testApp, room } = await setup();
  t.after(() => testApp.close());
  const { app, pool } = testApp;
  const lina = await createResidentAccount(pool, {
    roomId: room.id,
    username: 'lina.beispiel',
    firstName: 'Lina',
    familyName: 'Beispiel'
  });
  const timo = await createResidentAccount(pool, {
    roomId: room.id,
    username: 'timo.muster',
    firstName: 'Timo',
    familyName: 'Muster'
  });
  const linaSession = await login(app, lina.username, lina.password);
  const timoSession = await login(app, timo.username, timo.password);

  await t.test('forged residentId, userId and reportedAt in body and query store only the own report with the server time', async () => {
    const timoPageBefore = (await get(app, '/me', timoSession.cookies)).body;
    const forged = {
      residentId: timo.resident.id,
      userId: timo.resident.userId,
      reportedAt: '2020-01-01T00:00:00Z'
    };

    const viaBody = await report(testApp, linaSession, { state: 'left', ...forged });
    assertRedirectToMe(viaBody);
    const viaQuery = await report(
      testApp,
      linaSession,
      { state: 'returned' },
      `/me/report?${new URLSearchParams(forged).toString()}`
    );
    assertRedirectToMe(viaQuery);

    assert.deepEqual(await reportRows(testApp, lina.resident.id), [
      { state: 'left', reported_at: clock.now },
      { state: 'returned', reported_at: clock.now }
    ]);
    assert.deepEqual(await reportRows(testApp, timo.resident.id), []);
    assert.equal(await reportCount(testApp), 2);

    const timoPageAfter = (await get(app, '/me', timoSession.cookies)).body;
    assert.equal(timoPageAfter, timoPageBefore);
    assert.equal(statusLine(timoPageAfter), 'Noch keine Meldung');
  });

  await t.test('a forged query on GET /me shows only the own page', async () => {
    const page = await get(app, `/me?residentId=${timo.resident.id}&userId=${timo.resident.userId}`, linaSession.cookies);
    assert.equal(page.statusCode, 200);
    assert.equal(statusLine(page.body), 'zurück im Haus, selbst gemeldet, 20:04');
  });
});

void test('reports at the same moment', async (t) => {
  const { testApp, room } = await setup();
  t.after(() => testApp.close());
  const { app, pool } = testApp;
  const lina = await createResidentAccount(pool, {
    roomId: room.id,
    username: 'lina.beispiel',
    firstName: 'Lina',
    familyName: 'Beispiel'
  });
  const educator = await createUser(pool, { username: 'erik.betreuer', role: 'educator' });
  const phone = await login(app, lina.username, lina.password);
  const tablet = await login(app, lina.username, lina.password);
  const educatorSession = await login(app, educator.username, educator.password);

  await t.test('two "Ich gehe" posts at the same moment store one report and both redirect to /me', async () => {
    const responses = await Promise.all([
      report(testApp, phone, { state: 'left' }),
      report(testApp, tablet, { state: 'left' })
    ]);
    for (const response of responses) assertRedirectToMe(response);
    assert.deepEqual((await reportRows(testApp, lina.resident.id)).map((row) => row.state), ['left']);
  });

  await t.test('a report and an educator\'s mark at the same moment are both saved', async () => {
    const [reported, marked] = await Promise.all([
      report(testApp, phone, { state: 'returned' }),
      postForm(app, `/check/${DATE}/residents/${lina.resident.id}/mark`, educatorSession.cookies, {
        _csrf: educatorSession.csrfToken,
        state: 'present',
        version: '0'
      })
    ]);
    assertRedirectToMe(reported);
    assert.equal(marked.statusCode, 303);

    assert.deepEqual((await reportRows(testApp, lina.resident.id)).map((row) => row.state), ['left', 'returned']);
    const mark = await pool.query<{ state: string; version: number; marked_by: string }>(
      'SELECT state, version, marked_by FROM attendance_marks WHERE resident_id = $1 AND check_date = $2',
      [lina.resident.id, DATE]
    );
    assert.deepEqual(mark.rows, [{ state: 'present', version: 1, marked_by: educator.id }]);

    const overview = await get(app, `/check/${DATE}`, educatorSession.cookies);
    assert.match(overview.body, /<dt>Anwesend<\/dt><dd>1<\/dd>/);
    assert.match(overview.body, /<dt>Noch nicht kontrolliert<\/dt><dd>0<\/dd>/);
  });
});

void test('the rate limit on reports', async (t) => {
  const { clock, testApp, room } = await setup();
  t.after(() => testApp.close());
  const { app, pool } = testApp;
  const lina = await createResidentAccount(pool, {
    roomId: room.id,
    username: 'lina.beispiel',
    firstName: 'Lina',
    familyName: 'Beispiel'
  });
  const session = await login(app, lina.username, lina.password);
  const start = clock.now.getTime();
  const stateAt = (index: number): string => (index % 2 === 0 ? 'left' : 'returned');

  await t.test('30 changes within an hour succeed', async () => {
    for (let index = 0; index < 30; index += 1) {
      clock.now = new Date(start + index * 60_000);
      assertRedirectToMe(await report(testApp, session, { state: stateAt(index) }));
    }
    assert.equal((await reportRows(testApp, lina.resident.id)).length, 30);
  });

  await t.test('the 31st gets 429 with the German message and stores nothing', async () => {
    clock.now = new Date(start + 30 * 60_000);
    const response = await report(testApp, session, { state: stateAt(30) });
    assert.equal(response.statusCode, 429);
    assert.match(response.body, /Zu viele Meldungen innerhalb einer Stunde\. Es wurde nichts gespeichert\./);
    assert.equal((await reportRows(testApp, lina.resident.id)).length, 30);
  });

  await t.test('many refused requests write one presence.rate_limited entry', async () => {
    for (let index = 0; index < 20; index += 1) {
      const response = await report(testApp, session, { state: stateAt(30) });
      assert.equal(response.statusCode, 429);
    }
    assert.equal((await reportRows(testApp, lina.resident.id)).length, 30);
    assert.equal(await auditCount(testApp, 'presence.rate_limited'), 1);
  });
});

void test('the first reports after an administrator\'s password reset', async (t) => {
  const { testApp, room } = await setup();
  t.after(() => testApp.close());
  const { app, pool } = testApp;
  const admin = await createUser(pool, { username: 'anna.verwaltung', role: 'administrator' });
  const adminSession = await login(app, admin.username, admin.password);
  const resident = await createTestResident(pool, {
    roomId: room.id,
    username: 'lina.beispiel',
    firstName: 'Lina',
    familyName: 'Beispiel'
  });

  await t.test('three reports after reset and password change give exactly one entry', async () => {
    const reset = await postForm(app, `/accounts/${resident.userId}/password-reset`, adminSession.cookies, {
      _csrf: adminSession.csrfToken
    });
    assert.equal(reset.statusCode, 200);
    const temporaryPassword = /<strong class="temporary-password">([^<]+)<\/strong>/.exec(reset.body)?.[1];
    assert.ok(temporaryPassword);

    const first = await login(app, 'lina.beispiel', temporaryPassword);
    assert.equal(first.location, '/password');
    const newPassword = 'Wolkenkratzer-am-Fluss-9';
    const changed = await postForm(app, '/password', first.cookies, {
      _csrf: first.csrfToken,
      new_password: newPassword
    });
    assert.equal(changed.statusCode, 200);
    assert.ok(responseCookies(changed).session);

    const session = await login(app, 'lina.beispiel', newPassword);
    assert.equal(session.location, '/');
    for (const state of ['left', 'returned', 'left']) {
      assertRedirectToMe(await report(testApp, session, { state }));
    }
    assert.equal((await reportRows(testApp, resident.id)).length, 3);

    const entries = await pool.query<{ actor_user_id: string; target_user_id: string; details: Record<string, unknown> }>(
      `SELECT actor_user_id, target_user_id, details FROM audit_log
       WHERE action = 'presence.reported_after_reset'`
    );
    assert.deepEqual(entries.rows, [{
      actor_user_id: resident.userId,
      target_user_id: resident.userId,
      details: { residentId: resident.id, resetByUserId: admin.id }
    }]);
    const text = JSON.stringify(entries.rows);
    for (const secret of ['Lina', 'Beispiel', 'lina.beispiel', 'anna.verwaltung', temporaryPassword, newPassword]) {
      assert.ok(!text.includes(secret), 'the entry contains a name or password');
    }
  });
});

void test('the start page links residents to "Mein Status"', async (t) => {
  const { testApp, room } = await setup();
  t.after(() => testApp.close());
  const { app, pool } = testApp;
  const lina = await createResidentAccount(pool, {
    roomId: room.id,
    username: 'lina.beispiel',
    firstName: 'Lina',
    familyName: 'Beispiel'
  });
  const educator = await createUser(pool, { username: 'erik.betreuer', role: 'educator' });
  const admin = await createUser(pool, { username: 'anna.verwaltung', role: 'administrator' });

  await t.test('residents see the link', async () => {
    const session = await login(app, lina.username, lina.password);
    const home = await get(app, '/', session.cookies);
    assert.equal(home.statusCode, 200);
    assert.match(home.body, /<a href="\/me">Mein Status<\/a>/);
  });

  await t.test('educators and administrators don\'t', async () => {
    for (const user of [educator, admin]) {
      const session = await login(app, user.username, user.password);
      const home = await get(app, '/', session.cookies);
      assert.equal(home.statusCode, 200);
      assert.doesNotMatch(home.body, /href="\/me"/);
      assert.doesNotMatch(home.body, /Mein Status/);
    }
  });
});

void test('the stylesheet makes report buttons at least 44px in both directions', async () => {
  const css = await readFile(new URL('../../src/public/app.css', import.meta.url), 'utf8');
  const rule = /(?:^|\n)\.report-button\s*\{([^}]*)\}/.exec(css)?.[1];
  assert.ok(rule, 'no .report-button rule');
  for (const property of ['min-height', 'min-width']) {
    const value = new RegExp(`${property}:\\s*(\\d+)px`).exec(rule)?.[1];
    assert.ok(value && Number(value) >= 44, `${property} is at least 44px`);
  }
});
