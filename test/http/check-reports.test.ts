import assert from 'node:assert/strict';
import test from 'node:test';
import { buildTestApp, createUser, get, login } from '../helpers/app.ts';
import { createTestResident, createTestRoom } from '../helpers/facility.ts';

const DATE = '2027-01-14';

function residentRow(html: string, residentId: string): string {
  const start = html.indexOf(`<li class="resident" id="resident-${residentId}">`);
  assert.notEqual(start, -1, 'resident row not on the page');
  return html.slice(start, html.indexOf('</li>', start));
}

void test('educator check pages show self-reports without treating them as marks', async (context) => {
  const clock = { now: new Date('2027-01-14T19:04:00Z') };
  const testApp = await buildTestApp({ now: () => clock.now });
  context.after(() => testApp.close());
  const { app, pool } = testApp;
  const educator = await createUser(pool, { username: 'erik.betreuer', role: 'educator' });
  const session = await login(app, educator.username, educator.password);
  const room = await createTestRoom(pool, 1, 'Ahorn');
  const reportOnlyRoom = await createTestRoom(pool, 2, 'Birke');
  const outside = await createTestResident(pool, {
    roomId: room.id, firstName: 'Lina', familyName: 'Beispiel'
  });
  const older = await createTestResident(pool, {
    roomId: room.id, firstName: 'Timo', familyName: 'Muster'
  });
  const noReport = await createTestResident(pool, {
    roomId: room.id, firstName: 'Zoë', familyName: 'Probestein'
  });
  const returned = await createTestResident(pool, {
    roomId: room.id, firstName: 'Aris', familyName: 'Erfundner'
  });
  const unchecked = await createTestResident(pool, {
    roomId: room.id, firstName: 'Mia', familyName: 'Neuling'
  });
  const absentReturned = await createTestResident(pool, {
    roomId: room.id, firstName: 'Jona', familyName: 'Erfundner'
  });
  const onlyReportedOne = await createTestResident(pool, {
    roomId: reportOnlyRoom.id, firstName: 'Nina', familyName: 'Ahorn'
  });
  const onlyReportedTwo = await createTestResident(pool, {
    roomId: reportOnlyRoom.id, firstName: 'Oskar', familyName: 'Birke'
  });

  await pool.query(
    `INSERT INTO presence_reports (resident_id, state, reported_at)
     VALUES ($1, 'left', '2027-01-14T18:30:00Z'),
       ($2, 'left', '2027-01-11T18:30:00Z'),
       ($3, 'returned', '2027-01-14T18:30:00Z'),
       ($4, 'left', '2027-01-14T18:30:00Z'),
       ($5, 'returned', '2027-01-14T18:30:00Z'),
       ($6, 'left', '2027-01-14T18:30:00Z'),
       ($7, 'returned', '2027-01-14T18:30:00Z')`,
    [outside.id, older.id, returned.id, unchecked.id, absentReturned.id, onlyReportedOne.id, onlyReportedTwo.id]
  );
  await pool.query(
    `INSERT INTO attendance_marks (check_date, resident_id, state, version, marked_by, marked_at)
     VALUES ($1, $2, 'absent', 1, $3, $4),
       ($1, $5, 'present', 1, $3, $4),
       ($1, $6, 'absent', 1, $3, $4),
     ($1, $7, 'absent', 1, $3, $4)`,
    [DATE, outside.id, educator.id, clock.now, older.id, noReport.id, absentReturned.id]
  );

  const roomPage = await get(app, `/check/${DATE}/rooms/${room.id}`, session.cookies);
  assert.equal(roomPage.statusCode, 200);
  assert.match(residentRow(roomPage.body, outside.id), /selbst gemeldet: außer Haus, 19:30/);
  assert.match(residentRow(roomPage.body, older.id), /selbst gemeldet: außer Haus, Mo\., 11\.01\., 19:30/);
  assert.doesNotMatch(residentRow(roomPage.body, noReport.id), /class="report"/);
  const returnedRow = residentRow(roomPage.body, returned.id);
  assert.match(returnedRow, /Noch nicht kontrolliert/);
  assert.match(returnedRow, /selbst gemeldet: zurück im Haus, 19:30/);
  assert.equal([...returnedRow.matchAll(/<form[^>]*action="[^"]+\/mark"/g)].length, 2);

  const overview = await get(app, `/check/${DATE}`, session.cookies);
  assert.equal(overview.statusCode, 200);
  const noReportGroupStart = overview.body.indexOf('abwesend, ohne Meldung');
  const reportedOutGroupStart = overview.body.indexOf('abwesend, selbst gemeldet außer Haus');
  assert.ok(noReportGroupStart >= 0 && noReportGroupStart < reportedOutGroupStart);
  const noReportGroup = overview.body.slice(noReportGroupStart, reportedOutGroupStart);
  assert.match(noReportGroup, /Probestein, Zoë/);
  assert.match(noReportGroup, /Erfundner, Jona/);
  assert.match(
    overview.body,
    /abwesend, selbst gemeldet außer Haus[\s\S]*Beispiel, Lina — Zimmer Ahorn <span class="report">selbst gemeldet: außer Haus, 19:30<\/span>/
  );
  assert.match(overview.body, /Noch nicht kontrolliert[\s\S]*Neuling, Mia — Zimmer Ahorn <span class="report">selbst gemeldet: außer Haus, 19:30/);
  assert.match(overview.body, /Abwesend[\s\S]*<dd>3<\/dd>/);
  assert.match(overview.body, /Zimmer Birke<\/a> — offen \(2\)/);

  clock.now = new Date('2027-01-15T06:00:00Z');
  const closed = await get(app, `/check/${DATE}/rooms/${room.id}`, session.cookies);
  assert.equal(closed.statusCode, 200);
  assert.match(residentRow(closed.body, outside.id), /selbst gemeldet: außer Haus, 19:30/);
  assert.doesNotMatch(closed.body, /\/mark"/);
  assert.doesNotMatch(closed.body, /name="state"/);
});
