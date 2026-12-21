import assert from 'node:assert/strict';
import test from 'node:test';
import { hashPassword } from '../../src/auth/passwords.ts';
import { DATABASE_ROLES } from '../../src/db/rights.ts';
import { buildTestApp, createUser, get, login, postForm } from '../helpers/app.ts';
import { withRole } from '../helpers/db.ts';
import { createTestResident, createTestRoom } from '../helpers/facility.ts';

const NOW = new Date('2027-03-15T19:00:00Z');

async function setPeriod(
  superPool: Parameters<typeof withRole>[0],
  kind: string,
  days: number | null
): Promise<void> {
  await withRole(superPool, DATABASE_ROLES.owner, (owner) =>
    days === null
      ? owner.query('DELETE FROM retention_periods WHERE kind = $1', [kind])
      : owner.query('UPDATE retention_periods SET days = $2, status = $3 WHERE kind = $1', [kind, days, 'approved']));
}

function residentRow(html: string, residentId: string): string {
  const match = new RegExp(`<li class="resident" id="resident-${residentId}">([\\s\\S]*?)</li>`).exec(html);
  if (!match?.[1]) throw new Error('Resident row not found');
  return match[1];
}

void test('history, corrections, ranges and reports respect their retention cut-offs', async (context) => {
  const testApp = await buildTestApp({ now: () => NOW });
  context.after(() => testApp.close());
  const { app, pool, superPool } = testApp;
  await setPeriod(superPool, 'marks', 30);
  await setPeriod(superPool, 'corrections', 3);
  await setPeriod(superPool, 'excuses', 3);
  await setPeriod(superPool, 'reports', 3);

  const educator = await createUser(pool, { username: 'erik.betreuer', role: 'educator' });
  const educatorSession = await login(app, educator.username, educator.password);
  const room = await createTestRoom(pool, 1, 'Ahorn');
  const markBoundary = await createTestResident(pool, {
    roomId: room.id, firstName: 'Lina', familyName: 'Beispiel'
  });
  await pool.query(
    `INSERT INTO attendance_marks (check_date, resident_id, state, version, marked_by, marked_at)
     VALUES ('2027-02-13', $1, 'present', 1, $2, $3)`,
    [markBoundary.id, educator.id, NOW]
  );

  const beforeViews = await pool.query<{ count: string }>(
    "SELECT count(*) FROM audit_log WHERE action = 'history.viewed'"
  );
  const tooOld = await get(app, '/history/2027-02-12', educatorSession.cookies);
  assert.equal(tooOld.statusCode, 404);
  const afterViews = await pool.query<{ count: string }>(
    "SELECT count(*) FROM audit_log WHERE action = 'history.viewed'"
  );
  assert.equal(afterViews.rows[0]?.count, beforeViews.rows[0]?.count);

  const boundaryPage = await get(app, '/history/2027-02-13', educatorSession.cookies);
  assert.equal(boundaryPage.statusCode, 200);
  assert.match(boundaryPage.body, /min="2027-02-13"/);
  assert.match(boundaryPage.body, /Beispiel, Lina/);

  const expiredCorrection = await createTestResident(pool, {
    roomId: room.id, firstName: 'Timo', familyName: 'Muster'
  });
  const currentCorrection = await createTestResident(pool, {
    roomId: room.id, firstName: 'Pia', familyName: 'Korrigiert'
  });
  const expiredRange = await createTestResident(pool, {
    roomId: room.id, firstName: 'Ole', familyName: 'Spaeter'
  });
  const currentRange = await createTestResident(pool, {
    roomId: room.id, firstName: 'Kim', familyName: 'Entschuldigt'
  });
  await pool.query(
    `INSERT INTO attendance_corrections
      (check_date, resident_id, from_state, to_state, reason, previous_marked_by, corrected_by, corrected_at)
     VALUES
      ('2027-03-11', $1, 'absent', 'present', 'mistap', $3, $3, $4),
      ('2027-03-12', $2, 'absent', 'present', 'returned_later', $3, $3, $4)`,
    [expiredCorrection.id, currentCorrection.id, educator.id, NOW]
  );
  await pool.query(
    `INSERT INTO excused_absences (resident_id, first_date, last_date, created_by, created_at)
     VALUES ($1, '2027-03-10', '2027-03-11', $3, $4),
            ($2, '2027-03-11', '2027-03-12', $3, $4)`,
    [expiredRange.id, currentRange.id, educator.id, NOW]
  );

  const outsideCorrections = await get(app, '/history/2027-03-11', educatorSession.cookies);
  assert.equal(outsideCorrections.statusCode, 200);
  assert.match(outsideCorrections.body, /An diesem Tag wurde nichts korrigiert/);
  assert.doesNotMatch(residentRow(outsideCorrections.body, expiredRange.id), /entschuldigt bis/);
  assert.match(residentRow(outsideCorrections.body, currentRange.id), /entschuldigt bis Fr\., 12\.03\.2027/);
  const insideCorrections = await get(app, '/history/2027-03-12', educatorSession.cookies);
  assert.equal(insideCorrections.statusCode, 200);
  assert.match(insideCorrections.body, /Korrigiert, Pia/);
  assert.match(insideCorrections.body, /entschuldigt bis Fr\., 12\.03\.2027/);
  const storedHistory = await pool.query<{ corrections: number; ranges: number }>(
    `SELECT
       (SELECT count(*)::int FROM attendance_corrections) AS corrections,
       (SELECT count(*)::int FROM excused_absences) AS ranges`
  );
  assert.deepEqual(storedHistory.rows[0], { corrections: 2, ranges: 2 });

  const boundaryResident = await createTestResident(pool, {
    roomId: room.id, username: 'boundary.beispiel', firstName: 'Mara', familyName: 'Grenze'
  });
  const expiredResident = await createTestResident(pool, {
    roomId: room.id, username: 'expired.beispiel', firstName: 'Noah', familyName: 'Alt'
  });
  const boundaryPassword = 'boundary-beispiel-Passwort-2026';
  const expiredPassword = 'expired-beispiel-Passwort-2026';
  await pool.query(
    `UPDATE users SET password_hash = $2, must_change_password = false,
       temp_password_expires_at = NULL WHERE id = $1`,
    [boundaryResident.userId, await hashPassword(boundaryPassword)]
  );
  await pool.query(
    `UPDATE users SET password_hash = $2, must_change_password = false,
       temp_password_expires_at = NULL WHERE id = $1`,
    [expiredResident.userId, await hashPassword(expiredPassword)]
  );
  const boundarySession = await login(app, boundaryResident.username, boundaryPassword);
  const expiredSession = await login(app, expiredResident.username, expiredPassword);
  await pool.query(
    `INSERT INTO presence_reports (resident_id, state, reported_at)
     VALUES ($1, 'left', '2027-03-12T04:59:00Z'),
            ($1, 'returned', '2027-03-12T05:00:00Z'),
            ($2, 'left', '2027-03-12T04:59:00Z')`,
    [boundaryResident.id, expiredResident.id]
  );
  await pool.query(
    `INSERT INTO attendance_marks (check_date, resident_id, state, version, marked_by, marked_at)
     VALUES ('2027-03-15', $1, 'absent', 1, $2, $3)`,
    [expiredResident.id, educator.id, NOW]
  );

  const boundaryMe = await get(app, '/me', boundarySession.cookies);
  assert.equal(boundaryMe.statusCode, 200);
  assert.match(boundaryMe.body, /12\.03\., 06:00/);
  assert.doesNotMatch(boundaryMe.body, /05:59/);

  const expiredMe = await get(app, '/me', expiredSession.cookies);
  assert.match(expiredMe.body, /Noch keine Meldung/);
  assert.doesNotMatch(expiredMe.body, /selbst gemeldet/);
  const roomPage = await get(app, `/check/2027-03-15/rooms/${room.id}`, educatorSession.cookies);
  assert.doesNotMatch(residentRow(roomPage.body, expiredResident.id), /selbst gemeldet/);
  const overview = await get(app, '/check/2027-03-15', educatorSession.cookies);
  assert.doesNotMatch(overview.body, /selbst gemeldet außer Haus[\s\S]*Alt, Noah/);

  const sameState = await postForm(app, '/me/report', expiredSession.cookies, {
    state: 'left',
    _csrf: expiredSession.csrfToken
  });
  assert.equal(sameState.statusCode, 303);
  const reports = await pool.query<{ state: string; reported_at: Date }>(
    'SELECT state, reported_at FROM presence_reports WHERE resident_id = $1 ORDER BY reported_at',
    [expiredResident.id]
  );
  assert.deepEqual(reports.rows, [
    { state: 'left', reported_at: new Date('2027-03-12T04:59:00Z') },
    { state: 'left', reported_at: NOW }
  ]);

  await setPeriod(superPool, 'marks', null);
  for (const date of ['2027-03-14', '2027-02-13']) {
    const beforeAnyCutoff = await get(app, `/history/${date}`, educatorSession.cookies);
    assert.equal(beforeAnyCutoff.statusCode, 404, date);
  }
  const noCutoffViews = await pool.query<{ count: string }>(
    "SELECT count(*) FROM audit_log WHERE action = 'history.viewed'"
  );
  assert.equal(
    Number(noCutoffViews.rows[0]?.count),
    Number(afterViews.rows[0]?.count) + 3
  );

  await setPeriod(superPool, 'reports', null);
  const missingReports = await get(app, '/me', boundarySession.cookies);
  assert.match(missingReports.body, /Noch keine Meldung/);
  assert.doesNotMatch(missingReports.body, /selbst gemeldet/);
  const missingReportsRoom = await get(app, `/check/2027-03-15/rooms/${room.id}`, educatorSession.cookies);
  assert.doesNotMatch(missingReportsRoom.body, /selbst gemeldet/);
});
