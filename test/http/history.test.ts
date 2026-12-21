import assert from 'node:assert/strict';
import test from 'node:test';
import type { Pool } from 'pg';
import { hashPassword } from '../../src/auth/passwords.ts';
import { buildTestApp, createUser, get, login } from '../helpers/app.ts';
import { createTestResident, createTestRoom } from '../helpers/facility.ts';

// 20:04 Vienna time on 14 January: the open check is 14 January, the last closed one 13 January.
const NOW = new Date('2027-01-14T19:04:00Z');
const DATE = '2027-01-07';
const SEEDED_NAMES = [
  'Beispiel', 'Lina', 'Muster', 'Timo', 'Korrigiert', 'Pia', 'Ehemalig', 'Mara',
  'Entschuldigt', 'Kim', 'Spaeter', 'Ole', 'Ahorn', 'Birke'
];

function main(html: string): string {
  const match = /<main>([\s\S]*)<\/main>/.exec(html);
  if (!match?.[1]) throw new Error('No main element');
  return match[1];
}

function residentRow(html: string, residentId: string): string {
  const match = new RegExp(`<li class="resident" id="resident-${residentId}">([\\s\\S]*?)</li>`).exec(html);
  if (!match?.[1]) throw new Error('Resident row not found');
  return match[1];
}

async function historyEntries(pool: Pool) {
  const result = await pool.query<{
    actor_user_id: string | null;
    target_user_id: string | null;
    details: Record<string, unknown>;
  }>("SELECT actor_user_id, target_user_id, details FROM audit_log WHERE action = 'history.viewed' ORDER BY id");
  return result.rows;
}

async function addMark(pool: Pool, residentId: string, state: string, by: string, at: Date, date = DATE) {
  await pool.query(
    `INSERT INTO attendance_marks (check_date, resident_id, state, version, marked_by, marked_at)
     VALUES ($1, $2, $3, 1, $4, $5)`,
    [date, residentId, state, by, at]
  );
}

void test('history of past check dates', async (t) => {
  const testApp = await buildTestApp({ now: () => NOW });
  t.after(() => testApp.close());
  const { app, pool } = testApp;

  const erik = await createUser(pool, { username: 'erik.betreuer', role: 'educator' });
  const mara = await createUser(pool, { username: 'mara.betreuerin', role: 'educator' });
  const anna = await createUser(pool, { username: 'anna.verwaltung', role: 'administrator' });

  const ahorn = await createTestRoom(pool, 1, 'Ahorn');
  const birke = await createTestRoom(pool, 2, 'Birke');
  const absent = await createTestResident(pool, {
    roomId: ahorn.id, username: 'lina.beispiel', firstName: 'Lina', familyName: 'Beispiel'
  });
  const unchecked = await createTestResident(pool, { roomId: ahorn.id, firstName: 'Timo', familyName: 'Muster' });
  const corrected = await createTestResident(pool, { roomId: birke.id, firstName: 'Pia', familyName: 'Korrigiert' });
  const deactivated = await createTestResident(pool, { roomId: birke.id, firstName: 'Mara', familyName: 'Ehemalig' });
  const excused = await createTestResident(pool, { roomId: birke.id, firstName: 'Kim', familyName: 'Entschuldigt' });
  const createdLater = await createTestResident(pool, { roomId: ahorn.id, firstName: 'Ole', familyName: 'Spaeter' });

  // Lina was marked absent by erik at 20:10.
  await addMark(pool, absent.id, 'absent', erik.id, new Date('2027-01-07T19:10:00Z'));
  // Pia: mara marked her absent at 20:05, erik corrected her to present at 21:30.
  await addMark(pool, corrected.id, 'present', erik.id, new Date('2027-01-07T20:30:00Z'));
  await pool.query(
    `INSERT INTO attendance_corrections
      (check_date, resident_id, from_state, to_state, reason, previous_marked_by, corrected_by, corrected_at)
     VALUES ($1, $2, 'absent', 'present', 'returned_later', $3, $4, $5)`,
    [DATE, corrected.id, mara.id, erik.id, new Date('2027-01-07T20:30:00Z')]
  );
  // Mara Ehemalig was marked present and deactivated two days later.
  await addMark(pool, deactivated.id, 'present', mara.id, new Date('2027-01-07T19:20:00Z'));
  await pool.query('UPDATE users SET deactivated_at = $2 WHERE id = $1', [deactivated.userId, new Date('2027-01-09T10:00:00Z')]);
  // Kim had an excused range from 6 to 8 January.
  await pool.query(
    `INSERT INTO excused_absences (resident_id, first_date, last_date, created_by, created_at)
     VALUES ($1, '2027-01-06', '2027-01-08', $2, $3)`,
    [excused.id, erik.id, new Date('2027-01-05T10:00:00Z')]
  );
  await pool.query('UPDATE residents SET created_at = $2 WHERE id = $1', [createdLater.id, new Date('2027-01-10T09:00:00Z')]);

  const residentPassword = 'lina.beispiel-Passwort-2026';
  await pool.query(
    `UPDATE users SET password_hash = $2, must_change_password = false,
       temp_password_expires_at = NULL WHERE id = $1`,
    [absent.userId, await hashPassword(residentPassword)]
  );

  const erikSession = await login(app, erik.username, erik.password);
  const maraSession = await login(app, mara.username, mara.password);
  const adminSession = await login(app, anna.username, anna.password);
  const residentSession = await login(app, 'lina.beispiel', residentPassword);

  await t.test('a past date shows marks, states, labels, corrections and counts', async () => {
    const page = await get(app, `/history/${DATE}`, erikSession.cookies);
    assert.equal(page.statusCode, 200);
    const body = main(page.body);
    assert.match(body, /Verlauf: Kontrolle vom Do\., 07\.01\.2027/);
    assert.match(body, /abgeschlossen/);
    assert.match(body, /nach aktuellem Zimmer/);

    assert.match(residentRow(body, absent.id), /Abwesend <span class="marked-by">erik\.betreuer, 20:10<\/span>/);
    assert.match(residentRow(body, unchecked.id), /Noch nicht kontrolliert/);
    assert.match(residentRow(body, corrected.id), /Anwesend <span class="marked-by">erik\.betreuer, 21:30<\/span>/);
    const deactivatedRow = residentRow(body, deactivated.id);
    assert.match(deactivatedRow, /<span class="deactivated">deaktiviert<\/span>/);
    assert.match(deactivatedRow, /Anwesend <span class="marked-by">mara\.betreuerin, 20:20<\/span>/);
    assert.match(residentRow(body, excused.id), /entschuldigt bis Fr\., 08\.01\.2027/);
    assert.doesNotMatch(residentRow(body, absent.id), /deaktiviert|entschuldigt/);
    assert.doesNotMatch(body, /Spaeter/);

    assert.match(
      body,
      /<li class="correction">21:30: Korrigiert, Pia, abwesend → anwesend, Grund: später zurückgekommen, zuvor erfasst von mara\.betreuerin, korrigiert von erik\.betreuer<\/li>/
    );

    assert.match(body, /Anwesend<\/dt><dd>2<\/dd>/);
    assert.match(body, /Abwesend<\/dt><dd>1<\/dd>/);
    assert.match(body, /Noch nicht kontrolliert<\/dt><dd>2<\/dd>/);
    assert.match(body, /Bewohner insgesamt<\/dt><dd>5<\/dd>/);
    // Rooms by position.
    assert.ok(body.indexOf('Zimmer Ahorn') < body.indexOf('Zimmer Birke'));
  });

  await t.test('the page has only the date form and no script', async () => {
    const page = await get(app, `/history/${DATE}`, erikSession.cookies);
    const body = main(page.body);
    const forms = [...body.matchAll(/<form[^>]*>/g)].map((match) => match[0]);
    assert.deepEqual(forms, ['<form class="history-date-form" method="get" action="/history">']);
    assert.doesNotMatch(body, /method="post"|_csrf|\/mark/);
    assert.doesNotMatch(page.body, /<script/i);
    assert.match(body, /<input id="history-date" name="date" type="date" min="2026-01-14" max="2027-01-13" value="2027-01-07" required>/);
  });

  await t.test('previous and next day links stop before the open check', async () => {
    const page = await get(app, `/history/${DATE}`, erikSession.cookies);
    assert.match(page.body, /href="\/history\/2027-01-06"/);
    assert.match(page.body, /href="\/history\/2027-01-08"/);
    const last = await get(app, '/history/2027-01-13', erikSession.cookies);
    assert.equal(last.statusCode, 200);
    assert.match(last.body, /href="\/history\/2027-01-12"/);
    assert.doesNotMatch(last.body, /href="\/history\/2027-01-14"/);
    assert.match(main(last.body), /An diesem Tag wurde nichts korrigiert\./);
  });

  await t.test('GET /history redirects to the last closed check, and with a date to that date', async () => {
    const plain = await get(app, '/history', erikSession.cookies);
    assert.equal(plain.statusCode, 303);
    assert.equal(plain.headers.location, '/history/2027-01-13');

    const chosen = await get(app, `/history?date=${DATE}`, erikSession.cookies);
    assert.equal(chosen.statusCode, 303);
    assert.equal(chosen.headers.location, `/history/${DATE}`);
  });

  await t.test('two views write two entries with the educator and the date, and no names', async () => {
    const before = (await historyEntries(pool)).length;
    for (let view = 0; view < 2; view += 1) {
      const page = await get(app, `/history/${DATE}`, maraSession.cookies);
      assert.equal(page.statusCode, 200);
    }
    const added = (await historyEntries(pool)).slice(before);
    assert.equal(added.length, 2);
    for (const entry of added) {
      assert.equal(entry.actor_user_id, mara.id);
      assert.equal(entry.target_user_id, null);
      assert.deepEqual(entry.details, { checkDate: DATE });
      const text = JSON.stringify(entry);
      for (const name of SEEDED_NAMES) assert.ok(!text.includes(name), `audit entry contains ${name}`);
    }
  });

  await t.test('the open check, a future date, 2027-02-30 and abc get 404 and write no entry', async () => {
    const before = (await historyEntries(pool)).length;
    for (const date of ['2027-01-14', '2027-01-15', '2028-01-01', '2027-02-30', 'abc', '2027-1-07']) {
      const page = await get(app, `/history/${date}`, erikSession.cookies);
      assert.equal(page.statusCode, 404, date);
      assert.doesNotMatch(page.body, /Beispiel|Ahorn/);
    }
    for (const query of ['date=2027-01-14', 'date=2027-01-15', 'date=2027-02-30', 'date=abc', 'date=', 'date=2027-01-07&date=2027-01-08']) {
      const page = await get(app, `/history?${query}`, erikSession.cookies);
      assert.equal(page.statusCode, 404, query);
    }
    assert.equal((await historyEntries(pool)).length, before);
  });

  await t.test('administrators and residents are refused and write no entry', async () => {
    const before = (await historyEntries(pool)).length;
    for (const session of [adminSession, residentSession]) {
      for (const url of ['/history', `/history/${DATE}`]) {
        const page = await get(app, url, session.cookies);
        assert.equal(page.statusCode, 403, url);
        for (const name of SEEDED_NAMES) assert.ok(!page.body.includes(name), `403 page contains ${name}`);
      }
    }
    assert.equal((await historyEntries(pool)).length, before);
    const denied = await pool.query(
      "SELECT 1 FROM audit_log WHERE action = 'access.denied' AND actor_user_id = ANY($1::uuid[])",
      [[anna.id, absent.userId]]
    );
    assert.ok((denied.rowCount ?? 0) >= 2);
  });

  await t.test('without a session the history redirects to the login and writes no entry', async () => {
    const before = (await historyEntries(pool)).length;
    const page = await get(app, `/history/${DATE}`);
    assert.equal(page.statusCode, 303);
    assert.equal(page.headers.location, '/login');
    assert.equal((await historyEntries(pool)).length, before);
  });

  await t.test('educators see the history link on the start page and the overview', async () => {
    const home = await get(app, '/', erikSession.cookies);
    assert.match(home.body, /<a href="\/history">Verlauf<\/a>/);
    const overview = await get(app, '/check/2027-01-14', erikSession.cookies);
    assert.equal(overview.statusCode, 200);
    assert.match(overview.body, /<a class="history-link" href="\/history">Verlauf<\/a>/);
  });

  await t.test('administrators and residents see no history link', async () => {
    for (const session of [adminSession, residentSession]) {
      const home = await get(app, '/', session.cookies);
      assert.equal(home.statusCode, 200);
      assert.doesNotMatch(home.body, /href="\/history|Verlauf/);
    }
    const me = await get(app, '/me', residentSession.cookies);
    assert.equal(me.statusCode, 200);
    assert.doesNotMatch(me.body, /href="\/history|Verlauf/);
  });
});
