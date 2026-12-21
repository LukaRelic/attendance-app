import assert from 'node:assert/strict';
import test from 'node:test';
import { buildTestApp, createUser, get, login, postForm } from '../helpers/app.ts';
import { createTestResident, createTestRoom } from '../helpers/facility.ts';

const DATE = '2027-01-14';

void test('administrators update rooms and resident names', async (t) => {
  const testApp = await buildTestApp({ now: () => new Date('2027-01-14T19:04:00Z') });
  t.after(() => testApp.close());
  const { app, pool } = testApp;
  const admin = await createUser(pool, { username: 'admin.forms', role: 'administrator' });
  const educator = await createUser(pool, { username: 'educator.forms', role: 'educator' });
  const adminSession = await login(app, admin.username, admin.password);
  const educatorSession = await login(app, educator.username, educator.password);
  const targetRoom = await createTestRoom(pool, 20, 'Zimmer Alt');
  const otherRoom = await createTestRoom(pool, 8, 'Birke');
  const resident = await createTestResident(pool, {
    roomId: targetRoom.id,
    username: 'lina.edit',
    firstName: 'Lina',
    familyName: 'Beispeil'
  });
  await pool.query(
    `INSERT INTO attendance_marks (check_date, resident_id, state, version, marked_by, marked_at)
     VALUES ($1, $2, 'present', 1, $3, $4)`,
    [DATE, resident.id, educator.id, new Date('2027-01-14T19:10:00Z')]
  );

  await t.test('room edit form is prefilled and a changed room uses its new order', async () => {
    const form = await get(app, '/rooms', adminSession.cookies);
    assert.match(form.body, new RegExp(`action="/rooms/${targetRoom.id}"`));
    assert.match(form.body, /name="name"[^>]*value="Zimmer Alt"/);
    assert.match(form.body, /name="position"[^>]*value="20"/);

    const updated = await postForm(app, `/rooms/${targetRoom.id}`, adminSession.cookies, {
      name: 'Ahorn',
      position: '3',
      _csrf: adminSession.csrfToken
    });
    assert.equal(updated.statusCode, 303);
    const stored = await pool.query<{ name: string; position: number }>(
      'SELECT name, position FROM rooms WHERE id = $1',
      [targetRoom.id]
    );
    assert.deepEqual(stored.rows[0], { name: 'Ahorn', position: 3 });
    const residentRoom = await pool.query<{ room_id: string }>(
      'SELECT room_id FROM residents WHERE id = $1',
      [resident.id]
    );
    assert.equal(residentRoom.rows[0]?.room_id, targetRoom.id);
    const savedMark = await pool.query<{ state: string; version: number }>(
      'SELECT state, version FROM attendance_marks WHERE check_date = $1 AND resident_id = $2',
      [DATE, resident.id]
    );
    assert.deepEqual(savedMark.rows[0], { state: 'present', version: 1 });
    const audit = await pool.query<{
      actor_user_id: string;
      target_user_id: string | null;
      details: Record<string, unknown>;
    }>(
      `SELECT actor_user_id, target_user_id, details FROM audit_log
       WHERE action = 'room.updated'`
    );
    assert.deepEqual(audit.rows, [{
      actor_user_id: admin.id,
      target_user_id: null,
      details: { roomId: targetRoom.id }
    }]);

    const rooms = await get(app, '/rooms', adminSession.cookies);
    assert.ok(rooms.body.indexOf('Zimmer 3: Ahorn') < rooms.body.indexOf('Zimmer 8: Birke'));
    const check = await get(app, `/check/${DATE}`, educatorSession.cookies);
    assert.ok(check.body.indexOf('Zimmer Ahorn') < check.body.indexOf('Zimmer Birke'));
    const roomCheck = await get(app, `/check/${DATE}/rooms/${targetRoom.id}`, educatorSession.cookies);
    assert.match(roomCheck.body, /Beispeil, Lina/);
    assert.match(roomCheck.body, /Anwesend/);
  });

  await t.test('invalid and taken room values leave the room unchanged', async () => {
    const auditBefore = (await pool.query<{ count: string }>(
      `SELECT count(*) FROM audit_log WHERE action = 'room.updated'`
    )).rows[0]?.count;
    const cases = [
      { name: '', position: '4', expected: 'Zimmername' },
      { name: 'x'.repeat(41), position: '4', expected: 'Zimmername' },
      { name: 'Birke', position: '4', expected: 'Zimmername' },
      { name: 'Ahorn Neu', position: '8', expected: 'Position' },
      { name: 'Position Null', position: '0', expected: 'Position' },
      { name: 'Position Text', position: 'zwölf', expected: 'Position' }
    ];

    for (const fields of cases) {
      const response = await postForm(app, `/rooms/${targetRoom.id}`, adminSession.cookies, {
        name: fields.name,
        position: fields.position,
        _csrf: adminSession.csrfToken
      });
      assert.equal(response.statusCode, 400, JSON.stringify(fields));
      assert.match(response.body, /class="error"/);
      assert.match(response.body, new RegExp(fields.expected));
      const stored = await pool.query<{ name: string; position: number }>(
        'SELECT name, position FROM rooms WHERE id = $1',
        [targetRoom.id]
      );
      assert.deepEqual(stored.rows[0], { name: 'Ahorn', position: 3 });
    }

    const unchanged = await postForm(app, `/rooms/${targetRoom.id}`, adminSession.cookies, {
      name: 'Ahorn',
      position: '3',
      _csrf: adminSession.csrfToken
    });
    assert.equal(unchanged.statusCode, 303);
    assert.equal(
      (await pool.query<{ count: string }>(
        `SELECT count(*) FROM audit_log WHERE action = 'room.updated'`
      )).rows[0]?.count,
      auditBefore
    );

    const missing = await postForm(
      app,
      '/rooms/00000000-0000-4000-8000-000000000099',
      adminSession.cookies,
      { name: 'Unbekannt', position: '4', _csrf: adminSession.csrfToken }
    );
    assert.equal(missing.statusCode, 404);
  });

  await t.test('resident names update without changing the account or room', async () => {
    const form = await get(app, '/rooms', adminSession.cookies);
    assert.match(form.body, new RegExp(`action="/residents/${resident.id}/name"`));
    assert.match(form.body, /name="familyName"[^>]*value="Beispeil"/);

    const renamed = await postForm(app, `/residents/${resident.id}/name`, adminSession.cookies, {
      firstName: 'Lina',
      familyName: 'Beispiel',
      _csrf: adminSession.csrfToken
    });
    assert.equal(renamed.statusCode, 303);
    const stored = await pool.query<{
      first_name: string;
      family_name: string;
      room_id: string;
      username: string;
      user_id: string;
    }>(
      `SELECT residents.first_name, residents.family_name, residents.room_id,
         users.username, users.id AS user_id
       FROM residents JOIN users ON users.id = residents.user_id
       WHERE residents.id = $1`,
      [resident.id]
    );
    assert.deepEqual(stored.rows[0], {
      first_name: 'Lina',
      family_name: 'Beispiel',
      room_id: targetRoom.id,
      username: 'lina.edit',
      user_id: resident.userId
    });
    const rooms = await get(app, '/rooms', adminSession.cookies);
    assert.match(rooms.body, /Beispiel, Lina \(lina\.edit\)/);
    const check = await get(app, `/check/${DATE}/rooms/${targetRoom.id}`, educatorSession.cookies);
    assert.match(check.body, /Beispiel, Lina/);

    const audit = await pool.query<{
      actor_user_id: string;
      target_user_id: string;
      details: Record<string, unknown>;
    }>(
      `SELECT actor_user_id, target_user_id, details FROM audit_log
       WHERE action = 'resident.renamed'`
    );
    assert.deepEqual(audit.rows, [{
      actor_user_id: admin.id,
      target_user_id: resident.userId,
      details: { residentId: resident.id }
    }]);
  });

  await t.test('invalid and unchanged names do not write an audit entry', async () => {
    const auditBefore = (await pool.query<{ count: string }>(
      `SELECT count(*) FROM audit_log WHERE action = 'resident.renamed'`
    )).rows[0]?.count;
    for (const fields of [
      { firstName: '', familyName: 'Beispiel' },
      { firstName: '<script>', familyName: 'Beispiel' }
    ]) {
      const response = await postForm(app, `/residents/${resident.id}/name`, adminSession.cookies, {
        ...fields,
        _csrf: adminSession.csrfToken
      });
      assert.equal(response.statusCode, 400);
      assert.match(response.body, /gültige Namen/);
    }

    const unchanged = await postForm(app, `/residents/${resident.id}/name`, adminSession.cookies, {
      firstName: 'Lina',
      familyName: 'Beispiel',
      _csrf: adminSession.csrfToken
    });
    assert.equal(unchanged.statusCode, 303);
    assert.equal(
      (await pool.query<{ count: string }>(
        `SELECT count(*) FROM audit_log WHERE action = 'resident.renamed'`
      )).rows[0]?.count,
      auditBefore
    );

    const missing = await postForm(
      app,
      '/residents/00000000-0000-4000-8000-000000000099/name',
      adminSession.cookies,
      { firstName: 'Lina', familyName: 'Beispiel', _csrf: adminSession.csrfToken }
    );
    assert.equal(missing.statusCode, 404);
  });

  await t.test('deactivated residents are hidden and cannot be moved or renamed', async () => {
    const deactivated = await createTestResident(pool, {
      roomId: targetRoom.id,
      username: 'resident.inactive',
      firstName: 'Timo',
      familyName: 'Muster'
    });
    await pool.query('UPDATE users SET deactivated_at = now() WHERE id = $1', [deactivated.userId]);

    const list = await get(app, '/rooms', adminSession.cookies);
    assert.doesNotMatch(list.body, /Muster, Timo \(resident\.inactive\)/);
    assert.equal(
      (await pool.query<{ count: string }>('SELECT count(*) FROM residents WHERE id = $1', [deactivated.id]))
        .rows[0]?.count,
      '1'
    );

    const move = await postForm(app, `/residents/${deactivated.id}/room`, adminSession.cookies, {
      roomId: otherRoom.id,
      _csrf: adminSession.csrfToken
    });
    assert.equal(move.statusCode, 404);
    const rename = await postForm(app, `/residents/${deactivated.id}/name`, adminSession.cookies, {
      firstName: 'Timo',
      familyName: 'Muster Neu',
      _csrf: adminSession.csrfToken
    });
    assert.equal(rename.statusCode, 404);
    const stored = await pool.query<{ room_id: string; family_name: string }>(
      'SELECT room_id, family_name FROM residents WHERE id = $1',
      [deactivated.id]
    );
    assert.deepEqual(stored.rows[0], { room_id: targetRoom.id, family_name: 'Muster' });
  });
});
