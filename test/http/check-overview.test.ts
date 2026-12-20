import assert from 'node:assert/strict';
import test from 'node:test';
import { buildTestApp, createUser, get, login } from '../helpers/app.ts';
import { createTestResident, createTestRoom } from '../helpers/facility.ts';

const DATE = '2027-01-14';

void test('attendance overview', async (t) => {
  const clock = { now: new Date('2027-01-14T19:04:00Z') };
  const testApp = await buildTestApp({ now: () => clock.now });
  t.after(() => testApp.close());
  const { app, pool } = testApp;
  const educator = await createUser(pool, { username: 'erik.betreuer', role: 'educator' });
  const admin = await createUser(pool, { username: 'anna.admin', role: 'administrator' });
  const residentUser = await createUser(pool, { username: 'lina.bewohnerin', role: 'resident' });
  const educatorSession = await login(app, educator.username, educator.password);
  const adminSession = await login(app, admin.username, admin.password);
  const residentSession = await login(app, residentUser.username, residentUser.password);

  const firstRoom = await createTestRoom(pool, 1, 'Ahorn');
  const secondRoom = await createTestRoom(pool, 3, 'Birke');
  const thirdRoom = await createTestRoom(pool, 5, 'Linde');
  const emptyRoom = await createTestRoom(pool, 8, 'Pappel');
  const moved = await createTestResident(pool, {
    roomId: firstRoom.id,
    firstName: 'Timo',
    familyName: 'Muster'
  });
  const firstRoomResident = await createTestResident(pool, {
    roomId: firstRoom.id,
    firstName: 'Lina',
    familyName: 'Beispiel'
  });
  const completeResident = await createTestResident(pool, {
    roomId: secondRoom.id,
    firstName: 'Aris',
    familyName: 'Erfundner'
  });
  await createTestResident(pool, {
    roomId: thirdRoom.id,
    firstName: 'Zoë',
    familyName: 'Probestein'
  });

  await pool.query(
    `INSERT INTO attendance_marks (check_date, resident_id, state, version, marked_by, marked_at)
     VALUES ($1, $2, 'absent', 1, $3, $4),
       ($1, $5, 'present', 1, $3, $4),
       ($1, $6, 'present', 1, $3, $4)`,
    [DATE, moved.id, educator.id, clock.now, firstRoomResident.id, completeResident.id]
  );
  await pool.query('UPDATE residents SET room_id = $2 WHERE id = $1', [moved.id, thirdRoom.id]);

  await t.test('educators see the start-page link and room pages link to the overview', async () => {
    const home = await get(app, '/', educatorSession.cookies);
    assert.match(home.body, /<a href="\/check">Anwesenheitskontrolle<\/a>/);

    for (const session of [adminSession, residentSession]) {
      const roleHome = await get(app, '/', session.cookies);
      assert.doesNotMatch(roleHome.body, /Anwesenheitskontrolle|href="\/check"/);
    }

    for (const room of [firstRoom, secondRoom, thirdRoom, emptyRoom]) {
      const page = await get(app, `/check/${DATE}/rooms/${room.id}`, educatorSession.cookies);
      assert.equal(page.statusCode, 200);
      assert.match(page.body, new RegExp(`class="room-overview" href="/check/${DATE}"`));
    }
  });

  await t.test('overview groups current residents by room, state, and position with correct counts', async () => {
    const response = await get(app, `/check/${DATE}`, educatorSession.cookies);
    assert.equal(response.statusCode, 200);
    assert.match(response.body, /Kontrolle vom Do\., 14\.01\.2027/);
    assert.match(response.body, /Anwesend[\s\S]*<dd>2<\/dd>/);
    assert.match(response.body, /Abwesend[\s\S]*<dd>1<\/dd>/);
    assert.match(response.body, /Noch nicht kontrolliert[\s\S]*<dd>1<\/dd>/);
    assert.match(response.body, /Bewohner insgesamt[\s\S]*<dd>4<\/dd>/);

    const roomLinks = [...response.body.matchAll(/<a href="([^"]+)">Zimmer ([^<]+)<\/a> — ([^<]+)/g)];
    assert.deepEqual(roomLinks.map((match) => [match[2], match[3]]), [
      ['Ahorn', 'vollständig'],
      ['Birke', 'vollständig'],
      ['Linde', 'offen (1)'],
      ['Pappel', 'keine Bewohner']
    ]);
    assert.deepEqual(
      roomLinks.map((match) => match[1]),
      [firstRoom, secondRoom, thirdRoom, emptyRoom].map((room) => `/check/${DATE}/rooms/${room.id}`)
    );

    assert.match(response.body, /Noch nicht kontrolliert[\s\S]*Probestein, Zoë — Zimmer Linde/);
    assert.match(response.body, /Abwesend[\s\S]*Muster, Timo — Zimmer Linde/);
    assert.doesNotMatch(response.body, /Muster, Timo — Zimmer Ahorn/);

    const completed = await get(app, `/check/${DATE}?done=${secondRoom.id}`, educatorSession.cookies);
    assert.match(completed.body, /Zimmer Birke ist vollständig\./);
    assert.match(completed.body, new RegExp(`<a href="/check/${DATE}/rooms/${secondRoom.id}">Zurück zu Zimmer Birke</a>`));
  });

  await t.test('the last closed overview is read-only and older dates are not visible', async () => {
    clock.now = new Date('2027-01-15T05:00:00Z');
    const closed = await get(app, `/check/${DATE}`, educatorSession.cookies);
    assert.equal(closed.statusCode, 200);
    assert.match(closed.body, /abgeschlossen/);
    assert.doesNotMatch(closed.body, /name="state"|\/mark"/);
    assert.equal((await get(app, `/check/2027-01-13`, educatorSession.cookies)).statusCode, 404);
  });

  await t.test('administrators and residents are refused', async () => {
    for (const session of [adminSession, residentSession]) {
      const response = await get(app, `/check/${DATE}`, session.cookies);
      assert.equal(response.statusCode, 403);
      assert.doesNotMatch(response.body, /Muster|Ahorn|Linde/);
    }
  });
});
