import assert from 'node:assert/strict';
import test from 'node:test';
import { buildTestApp, createUser, get, login, postForm } from '../helpers/app.ts';
import type { LoggedIn } from '../helpers/app.ts';
import { createTestResident, createTestRoom } from '../helpers/facility.ts';

const OPEN_DATE = '2027-01-14';

void test('absences page', async (t) => {
  const clock = { now: new Date('2027-01-14T19:04:00Z') };
  const testApp = await buildTestApp({ now: () => clock.now });
  t.after(() => testApp.close());
  const { app, pool } = testApp;
  const educator = await createUser(pool, { username: 'erik.betreuer', role: 'educator' });
  const admin = await createUser(pool, { username: 'anna.verwaltung', role: 'administrator' });
  const educatorSession = await login(app, educator.username, educator.password);
  const adminSession = await login(app, admin.username, admin.password);
  const room = await createTestRoom(pool, 1, 'Ahorn');

  async function countRanges(residentId: string): Promise<number> {
    const result = await pool.query<{ count: string }>(
      'SELECT count(*) FROM excused_absences WHERE resident_id = $1',
      [residentId]
    );
    return Number(result.rows[0]!.count);
  }

  function post(session: LoggedIn, url: string, fields: Record<string, string> = {}) {
    return postForm(app, url, session.cookies, { _csrf: session.csrfToken, ...fields });
  }

  await t.test('an educator and an administrator each record a range and see it listed', async () => {
    const resident = await createTestResident(pool, {
      roomId: room.id, firstName: 'Lina', familyName: 'Beispiel'
    });
    const url = `/absences/residents/${resident.id}`;

    const page = await get(app, url, educatorSession.cookies);
    assert.equal(page.statusCode, 200);
    assert.match(page.body, /Beispiel, Lina/);
    assert.match(page.body, /Zimmer Ahorn/);
    assert.match(page.body, /<input id="first-date" name="firstDate" type="date"/);
    assert.match(page.body, /<input id="last-date" name="lastDate" type="date"/);
    assert.doesNotMatch(page.body, /<script/i);

    const byEducator = await post(educatorSession, url, { firstDate: '2027-01-15', lastDate: '2027-01-17' });
    assert.equal(byEducator.statusCode, 303);
    assert.equal(byEducator.headers.location, url);
    const byAdmin = await post(adminSession, url, { firstDate: '2027-01-20', lastDate: '2027-01-21' });
    assert.equal(byAdmin.statusCode, 303);

    const rows = await pool.query<{ created_by: string; created_at: Date }>(
      'SELECT created_by, created_at FROM excused_absences WHERE resident_id = $1 ORDER BY first_date',
      [resident.id]
    );
    assert.deepEqual(rows.rows.map((row) => row.created_by), [educator.id, admin.id]);
    assert.equal(rows.rows[0]!.created_at.toISOString(), clock.now.toISOString());

    for (const session of [educatorSession, adminSession]) {
      const listed = await get(app, url, session.cookies);
      assert.match(listed.body, /Fr\., 15\.01\.2027 bis So\., 17\.01\.2027/);
      assert.match(listed.body, /Mi\., 20\.01\.2027 bis Do\., 21\.01\.2027/);
    }
  });

  await t.test('a running range has an end button and the others a cancel button', async () => {
    const resident = await createTestResident(pool, { roomId: room.id });
    const url = `/absences/residents/${resident.id}`;
    await pool.query(
      `INSERT INTO excused_absences (resident_id, first_date, last_date, created_by, created_at)
       VALUES ($1, '2027-01-12', '2027-01-16', $2, $3)`,
      [resident.id, educator.id, clock.now]
    );
    assert.equal((await post(educatorSession, url, { firstDate: '2027-01-18', lastDate: '2027-01-19' })).statusCode, 303);
    const ids = await pool.query<{ id: string }>(
      'SELECT id FROM excused_absences WHERE resident_id = $1 ORDER BY first_date',
      [resident.id]
    );
    const [current, upcoming] = ids.rows.map((row) => row.id);

    const page = await get(app, url, educatorSession.cookies);
    assert.match(page.body, /Di\., 12\.01\.2027 bis Sa\., 16\.01\.2027/);
    const form = (id: string) => page.body.split(`action="/absences/${id}/cancel"`)[1]!.split('</form>')[0]!;
    assert.match(form(current!), /Ab heutiger Kontrolle beenden/);
    assert.match(form(upcoming!), /Stornieren/);
    assert.equal([...page.body.matchAll(/class="cancel-form"/g)].length, 2);
  });

  await t.test('invalid and overlapping ranges get 400 with a German message and save nothing', async () => {
    const resident = await createTestResident(pool, { roomId: room.id });
    const url = `/absences/residents/${resident.id}`;
    assert.equal((await post(educatorSession, url, { firstDate: '2027-01-15', lastDate: '2027-01-17' })).statusCode, 303);

    const cases: [Record<string, string>, RegExp][] = [
      [{ firstDate: '2027-01-13', lastDate: '2027-01-14' }, /nicht vor der heutigen Kontrolle/],
      [{ firstDate: '2027-01-27', lastDate: '2027-01-25' }, /nicht vor dem ersten Tag/],
      [{ firstDate: '2027-02-01', lastDate: '2027-03-04' }, /höchstens 31 Tage/],
      [{ firstDate: '2027-02-30', lastDate: '2027-03-02' }, /zwei gültige Daten/],
      [{ firstDate: '2027-01-20', lastDate: 'morgen' }, /zwei gültige Daten/],
      [{ firstDate: '2027-01-20', lastDate: '2027-01-2000' }, /zwei gültige Daten/],
      [{ firstDate: '2027-01-20' }, /zwei gültige Daten/],
      [{ firstDate: '2027-01-17', lastDate: '2027-01-20' }, /bereits eine Abwesenheit eingetragen/]
    ];
    for (const [fields, message] of cases) {
      const response = await post(educatorSession, url, fields);
      assert.equal(response.statusCode, 400, JSON.stringify(fields));
      assert.match(response.body, message);
      assert.match(response.body, /Es wurde nichts gespeichert/);
    }
    assert.equal(await countRanges(resident.id), 1);

    // 31 dates are accepted.
    assert.equal((await post(educatorSession, url, { firstDate: '2027-02-01', lastDate: '2027-03-03' })).statusCode, 303);
    assert.equal(await countRanges(resident.id), 2);
  });

  await t.test('an extra reason field is stored nowhere', async () => {
    const resident = await createTestResident(pool, { roomId: room.id });
    const url = `/absences/residents/${resident.id}`;
    const reason = 'Familienbesuch-bei-Oma-Erfunden';
    const response = await post(educatorSession, url, {
      firstDate: '2027-01-22', lastDate: '2027-01-23', reason, note: reason
    });
    assert.equal(response.statusCode, 303);
    const stored = await pool.query<{ found: boolean }>(
      `SELECT EXISTS (SELECT 1 FROM excused_absences WHERE row_to_json(excused_absences)::text LIKE $1)
         OR EXISTS (SELECT 1 FROM audit_log WHERE row_to_json(audit_log)::text LIKE $1) AS found`,
      [`%${reason}%`]
    );
    assert.equal(stored.rows[0]!.found, false);
    assert.ok(!testApp.logs().some((line) => line.includes(reason)));
  });

  await t.test('cancelling: upcoming is cancelled, a running range ends, a past range gets 409', async () => {
    const resident = await createTestResident(pool, { roomId: room.id });
    const url = `/absences/residents/${resident.id}`;
    await pool.query(
      `INSERT INTO excused_absences (resident_id, first_date, last_date, created_by, created_at)
       VALUES ($1, '2027-01-05', '2027-01-06', $2, $3), ($1, '2027-01-12', '2027-01-15', $2, $3)`,
      [resident.id, educator.id, clock.now]
    );
    assert.equal((await post(educatorSession, url, { firstDate: '2027-01-17', lastDate: '2027-01-18' })).statusCode, 303);
    const ids = await pool.query<{ id: string }>(
      'SELECT id FROM excused_absences WHERE resident_id = $1 ORDER BY first_date',
      [resident.id]
    );
    const [past, running, upcoming] = ids.rows.map((row) => row.id);

    const refused = await post(educatorSession, `/absences/${past}/cancel`);
    assert.equal(refused.statusCode, 409);
    assert.match(refused.body, /bereits vorbei/);

    // The resident came back early: tonight they count as unexplained if missing.
    await postForm(app, `/check/${OPEN_DATE}/residents/${resident.id}/mark`, educatorSession.cookies, {
      _csrf: educatorSession.csrfToken, state: 'absent', version: '0'
    });
    const roomUrl = `/check/${OPEN_DATE}/rooms/${room.id}`;
    assert.match((await get(app, roomUrl, educatorSession.cookies)).body, /entschuldigt bis Fr\., 15\.01\.2027/);
    const ended = await post(educatorSession, `/absences/${running}/cancel`);
    assert.equal(ended.statusCode, 303);
    assert.equal(ended.headers.location, url);
    assert.doesNotMatch((await get(app, roomUrl, educatorSession.cookies)).body, /entschuldigt bis Fr\., 15\.01\.2027/);
    // The past days stay excused in the history.
    assert.match((await get(app, '/history/2027-01-13', educatorSession.cookies)).body, /entschuldigt bis Mi\., 13\.01\.2027/);

    const cancelled = await post(adminSession, `/absences/${upcoming}/cancel`);
    assert.equal(cancelled.statusCode, 303);
    assert.equal(cancelled.headers.location, url);
    const again = await post(educatorSession, `/absences/${upcoming}/cancel`);
    assert.equal(again.statusCode, 303);

    const rows = await pool.query<{ id: string; cancelled_by: string | null }>(
      'SELECT id, cancelled_by FROM excused_absences WHERE resident_id = $1 ORDER BY first_date',
      [resident.id]
    );
    assert.deepEqual(rows.rows.map((row) => row.cancelled_by), [null, null, admin.id]);
    const page = await get(app, url, educatorSession.cookies);
    assert.doesNotMatch(page.body, /So\., 17\.01\.2027/);
  });

  await t.test('unknown, malformed and deactivated IDs get 404 and save nothing', async () => {
    const deactivated = await createTestResident(pool, { roomId: room.id });
    const recorded = await post(educatorSession, `/absences/residents/${deactivated.id}`, {
      firstDate: '2027-01-25', lastDate: '2027-01-26'
    });
    assert.equal(recorded.statusCode, 303);
    const absenceId = (await pool.query<{ id: string }>(
      'SELECT id FROM excused_absences WHERE resident_id = $1',
      [deactivated.id]
    )).rows[0]!.id;
    await pool.query('UPDATE users SET deactivated_at = $2 WHERE id = $1', [deactivated.userId, clock.now]);

    const fields = { firstDate: '2027-02-10', lastDate: '2027-02-11' };
    for (const id of [deactivated.id, '00000000-0000-4000-8000-000000000000', 'not-a-uuid', '1']) {
      const url = `/absences/residents/${id}`;
      assert.equal((await get(app, url, educatorSession.cookies)).statusCode, 404, id);
      assert.equal((await post(educatorSession, url, fields)).statusCode, 404, id);
    }
    assert.equal(await countRanges(deactivated.id), 1);

    for (const id of [absenceId, '999999999', 'abc', '1234567890123456789', '-1']) {
      assert.equal((await post(educatorSession, `/absences/${id}/cancel`)).statusCode, 404, id);
    }
    const row = await pool.query<{ cancelled_at: Date | null }>(
      'SELECT cancelled_at FROM excused_absences WHERE id = $1',
      [absenceId]
    );
    assert.equal(row.rows[0]!.cancelled_at, null);
  });

  await t.test('the back link depends on the role', async () => {
    const resident = await createTestResident(pool, { roomId: room.id });
    const url = `/absences/residents/${resident.id}`;
    const forEducator = await get(app, url, educatorSession.cookies);
    assert.match(forEducator.body, new RegExp(`class="back-link" href="/check/${OPEN_DATE}/rooms/${room.id}"`));
    const forAdmin = await get(app, url, adminSession.cookies);
    assert.match(forAdmin.body, /class="back-link" href="\/rooms"/);
    assert.doesNotMatch(forAdmin.body, /href="\/check/);
    assert.doesNotMatch(forAdmin.body, /<script/i);
  });
});
