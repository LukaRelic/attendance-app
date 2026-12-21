import assert from 'node:assert/strict';
import test from 'node:test';
import { buildTestApp, createUser, get, login } from '../helpers/app.ts';
import { createTestResident, createTestRoom } from '../helpers/facility.ts';

const DATE = '2027-01-14';
const CLOSED_DATE = '2027-01-13';

function residentRow(html: string, residentId: string): string {
  const match = new RegExp(`<li class="resident" id="resident-${residentId}">([\\s\\S]*?)</li>`).exec(html);
  if (!match?.[1]) throw new Error('Resident row not found');
  return match[1];
}

void test('excused absences in the check', async (t) => {
  const clock = { now: new Date('2027-01-14T19:04:00Z') };
  const testApp = await buildTestApp({ now: () => clock.now });
  t.after(() => testApp.close());
  const { app, pool } = testApp;
  const educator = await createUser(pool, { username: 'erik.betreuer', role: 'educator' });
  const admin = await createUser(pool, { username: 'anna.verwaltung', role: 'administrator' });
  const educatorSession = await login(app, educator.username, educator.password);
  const adminSession = await login(app, admin.username, admin.password);

  const ahorn = await createTestRoom(pool, 1, 'Ahorn');
  const birke = await createTestRoom(pool, 2, 'Birke');
  const unmarked = await createTestResident(pool, { roomId: ahorn.id, firstName: 'Lina', familyName: 'Beispiel' });
  const present = await createTestResident(pool, { roomId: ahorn.id, firstName: 'Timo', familyName: 'Muster' });
  const notCovered = await createTestResident(pool, { roomId: ahorn.id, firstName: 'Zoë', familyName: 'Probestein' });
  const cancelled = await createTestResident(pool, { roomId: ahorn.id, firstName: 'Aris', familyName: 'Erfundner' });
  // Birke: every resident excused but unmarked.
  const birkeOne = await createTestResident(pool, { roomId: birke.id, firstName: 'Mara', familyName: 'Beispiel' });
  const birkeTwo = await createTestResident(pool, { roomId: birke.id, firstName: 'Noah', familyName: 'Muster' });

  async function addRange(residentId: string, first: string, last: string, cancelledAt: Date | null = null) {
    await pool.query(
      `INSERT INTO excused_absences (resident_id, first_date, last_date, created_by, created_at)
       VALUES ($1, $2, $3, $4, $5)`,
      [residentId, first, last, educator.id, clock.now]
    );
    if (cancelledAt) {
      await pool.query(
        'UPDATE excused_absences SET cancelled_by = $2, cancelled_at = $3 WHERE resident_id = $1',
        [residentId, educator.id, cancelledAt]
      );
    }
  }

  await addRange(unmarked.id, '2027-01-13', '2027-01-17');
  await addRange(present.id, '2027-01-14', '2027-01-14');
  await addRange(notCovered.id, '2027-01-15', '2027-01-17');
  await addRange(cancelled.id, '2027-01-14', '2027-01-16', clock.now);
  await addRange(birkeOne.id, '2027-01-14', '2027-01-20');
  await addRange(birkeTwo.id, '2027-01-10', '2027-01-14');
  await pool.query(
    `INSERT INTO attendance_marks (check_date, resident_id, state, version, marked_by, marked_at)
     VALUES ($1, $2, 'present', 1, $3, $4)`,
    [DATE, present.id, educator.id, clock.now]
  );

  await t.test('the room page shows "entschuldigt bis" for covering ranges whatever the state', async () => {
    const page = await get(app, `/check/${DATE}/rooms/${ahorn.id}`, educatorSession.cookies);
    assert.equal(page.statusCode, 200);

    const unmarkedRow = residentRow(page.body, unmarked.id);
    assert.match(unmarkedRow, /entschuldigt bis So\., 17\.01\.2027/);
    assert.match(unmarkedRow, /Noch nicht kontrolliert/);
    assert.match(unmarkedRow, /name="state" value="present"[\s\S]*name="state" value="absent"/);

    const presentRow = residentRow(page.body, present.id);
    assert.match(presentRow, /entschuldigt bis Do\., 14\.01\.2027/);
    assert.match(presentRow, /resident-state-present/);

    assert.doesNotMatch(residentRow(page.body, notCovered.id), /entschuldigt/);
    assert.doesNotMatch(residentRow(page.body, cancelled.id), /entschuldigt/);
  });

  await t.test('the open check links each row to the absences page, the closed check does not', async () => {
    const open = await get(app, `/check/${DATE}/rooms/${ahorn.id}`, educatorSession.cookies);
    for (const resident of [unmarked, present, notCovered, cancelled]) {
      assert.match(
        residentRow(open.body, resident.id),
        new RegExp(`<a class="absences-link" href="/absences/residents/${resident.id}">Abwesenheit eintragen</a>`)
      );
    }

    const closed = await get(app, `/check/${CLOSED_DATE}/rooms/${ahorn.id}`, educatorSession.cookies);
    assert.equal(closed.statusCode, 200);
    assert.doesNotMatch(closed.body, /\/absences\/|Abwesenheit eintragen/);
    // The range from 13 to 17 January covers the closed check as well.
    assert.match(residentRow(closed.body, unmarked.id), /entschuldigt bis So\., 17\.01\.2027/);
    assert.doesNotMatch(residentRow(closed.body, present.id), /entschuldigt/);
  });

  await t.test('the room list links each resident to their absences page', async () => {
    const page = await get(app, '/rooms', adminSession.cookies);
    assert.equal(page.statusCode, 200);
    for (const resident of [unmarked, present, notCovered, cancelled, birkeOne, birkeTwo]) {
      assert.match(
        page.body,
        new RegExp(`<a class="absences-link" href="/absences/residents/${resident.id}">Abwesenheiten</a>`)
      );
    }
  });

  await t.test('unchecked excused residents show the line and still count as not yet checked', async () => {
    const overview = await get(app, `/check/${DATE}`, educatorSession.cookies);
    assert.equal(overview.statusCode, 200);
    assert.match(overview.body, /Noch nicht kontrolliert<\/dt><dd>5<\/dd>/);
    assert.match(overview.body, /Anwesend<\/dt><dd>1<\/dd>/);
    assert.match(overview.body, /Beispiel, Lina — Zimmer Ahorn <span class="excused">entschuldigt bis So\., 17\.01\.2027<\/span>/);
    assert.match(overview.body, /Beispiel, Mara — Zimmer Birke <span class="excused">entschuldigt bis Mi\., 20\.01\.2027<\/span>/);
    assert.match(overview.body, /Probestein, Zoë — Zimmer Ahorn<\/li>/);
    assert.match(overview.body, /Zimmer Birke<\/a> — offen \(2\)/);
  });

  await t.test('absent excused residents are listed only in the third group, after the others', async () => {
    const unreported = await createTestResident(pool, { roomId: birke.id, firstName: 'Ida', familyName: 'Ohnemeldung' });
    const reportedOut = await createTestResident(pool, { roomId: birke.id, firstName: 'Jan', familyName: 'Gegangen' });
    const excused = await createTestResident(pool, { roomId: birke.id, firstName: 'Kim', familyName: 'Entschuldigt' });
    await addRange(excused.id, '2027-01-12', '2027-01-17');
    await pool.query(
      `INSERT INTO presence_reports (resident_id, state, reported_at)
       VALUES ($1, 'left', $3), ($2, 'left', $3)`,
      [reportedOut.id, excused.id, new Date('2027-01-14T18:30:00Z')]
    );
    await pool.query(
      `INSERT INTO attendance_marks (check_date, resident_id, state, version, marked_by, marked_at)
       VALUES ($1, $2, 'absent', 1, $5, $6), ($1, $3, 'absent', 1, $5, $6), ($1, $4, 'absent', 1, $5, $6)`,
      [DATE, unreported.id, reportedOut.id, excused.id, educator.id, clock.now]
    );

    const overview = await get(app, `/check/${DATE}`, educatorSession.cookies);
    const body = overview.body;
    assert.match(body, /Abwesend<\/dt><dd>3<\/dd>/);
    const unreportedAt = body.indexOf('abwesend, ohne Meldung');
    const reportedOutAt = body.indexOf('abwesend, selbst gemeldet außer Haus');
    const excusedAt = body.indexOf('abwesend, entschuldigt');
    assert.ok(unreportedAt > 0 && unreportedAt < reportedOutAt && reportedOutAt < excusedAt);

    const sections = {
      unreported: body.slice(unreportedAt, reportedOutAt),
      reportedOut: body.slice(reportedOutAt, excusedAt),
      excused: body.slice(excusedAt)
    };
    assert.match(sections.unreported, /Ohnemeldung, Ida/);
    assert.match(sections.reportedOut, /Gegangen, Jan/);
    assert.doesNotMatch(sections.unreported, /Entschuldigt, Kim/);
    assert.doesNotMatch(sections.reportedOut, /Entschuldigt, Kim/);
    assert.match(
      sections.excused,
      /Entschuldigt, Kim — Zimmer Birke <span class="excused">entschuldigt bis So\., 17\.01\.2027<\/span>/
    );
    assert.doesNotMatch(sections.excused, /Ohnemeldung|Gegangen/);
  });
});
