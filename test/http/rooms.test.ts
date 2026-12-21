import assert from 'node:assert/strict';
import test from 'node:test';
import { createAccount } from '../../src/accounts/repository.ts';
import { buildTestApp, createUser, get, login, postForm, postLogin, startLogin } from '../helpers/app.ts';
import type { TestApp } from '../helpers/app.ts';
import { createTestResident, createTestRoom } from '../helpers/facility.ts';

interface AuditRow {
  action: string;
  actor_user_id: string | null;
  target_user_id: string | null;
  details: Record<string, unknown>;
}

async function auditRows(testApp: TestApp, action: string): Promise<AuditRow[]> {
  const result = await testApp.pool.query<AuditRow>(
    `SELECT action, actor_user_id, target_user_id, details FROM audit_log
     WHERE action = $1 ORDER BY id`,
    [action]
  );
  return result.rows;
}

async function tableCounts(testApp: TestApp): Promise<{ users: number; rooms: number; residents: number }> {
  const result = await testApp.pool.query<{
    users: string;
    rooms: string;
    residents: string;
  }>(
    `SELECT (SELECT count(*) FROM users) AS users,
       (SELECT count(*) FROM rooms) AS rooms,
       (SELECT count(*) FROM residents) AS residents`
  );
  return {
    users: Number(result.rows[0]?.users),
    rooms: Number(result.rows[0]?.rooms),
    residents: Number(result.rows[0]?.residents)
  };
}

function temporaryPasswordFrom(html: string): string {
  const match = /<strong class="temporary-password">([^<]+)<\/strong>/.exec(html);
  if (!match?.[1]) throw new Error('No temporary password on the page');
  return match[1];
}

void test('administrator room and resident setup', async (t) => {
  const testApp = await buildTestApp();
  t.after(() => testApp.close());
  const { app, pool } = testApp;

  const admin = await createUser(pool, { username: 'admin.anna', role: 'administrator' });
  const educator = await createUser(pool, { username: 'educator.emil', role: 'educator' });
  const residentUser = await createUser(pool, { username: 'resident.rosa', role: 'resident' });
  const adminSession = await login(app, admin.username, admin.password);
  const educatorSession = await login(app, educator.username, educator.password);
  const residentSession = await login(app, residentUser.username, residentUser.password);

  await t.test('only administrators see the setup link on the start page', async () => {
    const adminHome = await get(app, '/', adminSession.cookies);
    assert.match(adminHome.body, /<a href="\/rooms">Zimmer und Bewohner<\/a>/);

    for (const session of [educatorSession, residentSession]) {
      const home = await get(app, '/', session.cookies);
      assert.doesNotMatch(home.body, /href="\/rooms"/);
      assert.doesNotMatch(home.body, /Zimmer und Bewohner/);
    }
  });

  await t.test('rooms are created, listed in position order, and rendered with escaped names', async () => {
    const second = await createTestRoom(pool, 20, 'Zimmer Zwei');
    const first = await createTestRoom(pool, 2, 'Zimmer Eins');
    await createTestResident(pool, {
      roomId: second.id,
      username: 'lina.zwei',
      firstName: 'Lina',
      familyName: 'Beispiel'
    });

    const created = await postForm(app, '/rooms', adminSession.cookies, {
      name: '<b>x</b>',
      position: '7',
      _csrf: adminSession.csrfToken
    });
    assert.equal(created.statusCode, 303);
    assert.equal(created.headers.location, '/rooms');
    const storedRoom = await pool.query<{ id: string }>(
      'SELECT id FROM rooms WHERE name = $1',
      ['<b>x</b>']
    );
    const audit = await auditRows(testApp, 'room.created');
    assert.equal(audit.length, 1);
    assert.equal(audit[0]?.actor_user_id, admin.id);
    assert.deepEqual(audit[0]?.details, { roomId: storedRoom.rows[0]?.id });

    const list = await get(app, '/rooms', adminSession.cookies);
    assert.equal(list.statusCode, 200);
    assert.ok(list.body.indexOf('Zimmer 2: Zimmer Eins') < list.body.indexOf('Zimmer 7: &lt;b&gt;x&lt;/b&gt;'));
    assert.ok(list.body.indexOf('Zimmer 7: &lt;b&gt;x&lt;/b&gt;') < list.body.indexOf('Zimmer 20: Zimmer Zwei'));
    assert.match(list.body, /Beispiel, Lina \(lina\.zwei\)/);
    assert.doesNotMatch(list.body, /<h3>Zimmer 7: <b>x<\/b><\/h3>/);
    assert.ok(first.id);
  });

  await t.test('invalid and taken room names and positions create nothing', async () => {
    const roomsBefore = await pool.query<{ count: string }>('SELECT count(*) FROM rooms');
    const auditsBefore = (await auditRows(testApp, 'room.created')).length;
    const cases: { name: string; position: string }[] = [
      { name: '', position: '40' },
      { name: 'x'.repeat(41), position: '41' },
      { name: 'Position Null', position: '0' },
      { name: 'Position Obergrenze', position: '10000' },
      { name: 'Position Text', position: 'zwölf' },
      { name: 'Zimmer Eins', position: '42' },
      { name: 'Noch frei', position: '20' }
    ];

    for (const values of cases) {
      const response = await postForm(app, '/rooms', adminSession.cookies, {
        ...values,
        _csrf: adminSession.csrfToken
      });
      assert.equal(response.statusCode, 400, JSON.stringify(values));
      assert.match(response.body, /class="error"/);
      assert.match(response.body, /Zimmer|Position/);
    }

    assert.equal(
      Number((await pool.query<{ count: string }>('SELECT count(*) FROM rooms')).rows[0]?.count),
      Number(roomsBefore.rows[0]?.count)
    );
    assert.equal((await auditRows(testApp, 'room.created')).length, auditsBefore);
  });

  await t.test('resident creation shows a one-time temporary password and audits both records', async () => {
    const room = await createTestRoom(pool, 30, 'Zimmer Drei');
    const form = await get(app, '/residents/new', adminSession.cookies);
    assert.equal(form.statusCode, 200);
    assert.match(form.body, /<form method="post" action="\/residents">/);

    const response = await postForm(app, '/residents', adminSession.cookies, {
      username: 'LINA.Beispiel',
      firstName: ' Zoë-Marie ',
      familyName: "O'Beispiel",
      roomId: room.id,
      _csrf: adminSession.csrfToken
    });
    assert.equal(response.statusCode, 200);
    assert.equal(response.headers['cache-control'], 'no-store');
    const temporaryPassword = temporaryPasswordFrom(response.body);
    assert.equal(response.body.split(temporaryPassword).length - 1, 1);

    const accountResult = await pool.query<{
      id: string;
      username: string;
      role: string;
      must_change_password: boolean;
    }>(
      'SELECT id, username, role, must_change_password FROM users WHERE username = $1',
      ['lina.beispiel']
    );
    const account = accountResult.rows[0];
    assert.ok(account);
    assert.equal(account.role, 'resident');
    assert.equal(account.must_change_password, true);
    const residentResult = await pool.query<{
      id: string;
      first_name: string;
      family_name: string;
      room_id: string;
      user_id: string;
    }>('SELECT id, first_name, family_name, room_id, user_id FROM residents WHERE user_id = $1', [account.id]);
    const resident = residentResult.rows[0];
    assert.ok(resident);
    assert.equal(resident.first_name, 'Zoë-Marie');
    assert.equal(resident.family_name, "O'Beispiel");
    assert.equal(resident.room_id, room.id);
    assert.equal(resident.user_id, account.id);
    const accountAudits = (await auditRows(testApp, 'account.created'))
      .filter((entry) => entry.target_user_id === account.id);
    const residentAudits = (await auditRows(testApp, 'resident.created'))
      .filter((entry) => entry.target_user_id === account.id);
    assert.deepEqual(accountAudits.map((entry) => entry.details), [{ role: 'resident' }]);
    assert.deepEqual(residentAudits.map((entry) => entry.details), [{
      residentId: resident.id,
      roomId: room.id
    }]);

    const loginStart = await startLogin(app);
    const firstLogin = await postLogin(app, loginStart.cookies, {
      username: account.username,
      password: temporaryPassword,
      _csrf: loginStart.csrfToken
    });
    assert.equal(firstLogin.statusCode, 303);
    assert.equal(firstLogin.headers.location, '/password');
  });

  await t.test('resident, account, and audit writes roll back together', async () => {
    const room = await createTestRoom(pool, 32, 'Zimmer Fünf');
    const before = await tableCounts(testApp);
    const accountAuditsBefore = (await auditRows(testApp, 'account.created')).length;
    const residentAuditsBefore = (await auditRows(testApp, 'resident.created')).length;
    await testApp.superPool.query(`
      CREATE FUNCTION reject_resident_audit_for_test() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.action = 'resident.created' THEN
          RAISE EXCEPTION 'test audit failure';
        END IF;
        RETURN NEW;
      END
      $$;
      CREATE TRIGGER reject_resident_audit_for_test
      BEFORE INSERT ON audit_log FOR EACH ROW
      EXECUTE FUNCTION reject_resident_audit_for_test()
    `);

    try {
      const response = await postForm(app, '/residents', adminSession.cookies, {
        username: 'atomic.failure',
        firstName: 'Lina',
        familyName: 'Beispiel',
        roomId: room.id,
        _csrf: adminSession.csrfToken
      });
      assert.equal(response.statusCode, 500);
      assert.deepEqual(await tableCounts(testApp), before);
      assert.equal((await auditRows(testApp, 'account.created')).length, accountAuditsBefore);
      assert.equal((await auditRows(testApp, 'resident.created')).length, residentAuditsBefore);
    } finally {
      await testApp.superPool.query('DROP TRIGGER reject_resident_audit_for_test ON audit_log');
      await testApp.superPool.query('DROP FUNCTION reject_resident_audit_for_test()');
    }
  });

  await t.test('invalid resident names, a taken username, and malformed or unknown rooms create nothing', async () => {
    const room = await createTestRoom(pool, 31, 'Zimmer Vier');
    await createAccount(pool, { username: 'taken.user', role: 'educator' });
    const before = await tableCounts(testApp);
    const accountAuditBefore = (await auditRows(testApp, 'account.created')).length;
    const residentAuditBefore = (await auditRows(testApp, 'resident.created')).length;
    const cases = [
      { username: 'valid.name', firstName: '', familyName: 'Muster', roomId: room.id },
      { username: 'valid.name', firstName: '<script>', familyName: 'Muster', roomId: room.id },
      { username: 'valid.name', firstName: 'Lina', familyName: 'x'.repeat(61), roomId: room.id },
      { username: 'taken.user', firstName: 'Lina', familyName: 'Muster', roomId: room.id },
      { username: 'valid.name', firstName: 'Lina', familyName: 'Muster', roomId: 'not-a-uuid' },
      {
        username: 'valid.name',
        firstName: 'Lina',
        familyName: 'Muster',
        roomId: '00000000-0000-4000-8000-000000000099'
      }
    ];

    for (const fields of cases) {
      const response = await postForm(app, '/residents', adminSession.cookies, {
        ...fields,
        _csrf: adminSession.csrfToken
      });
      assert.equal(response.statusCode, 400);
      assert.match(response.body, /class="error"/);
    }
    assert.deepEqual(await tableCounts(testApp), before);
    assert.equal((await auditRows(testApp, 'account.created')).length, accountAuditBefore);
    assert.equal((await auditRows(testApp, 'resident.created')).length, residentAuditBefore);
  });

  await t.test('moving a resident records both rooms and preserves the attendance mark', async () => {
    const from = await createTestRoom(pool, 40, 'Zimmer Neun');
    const to = await createTestRoom(pool, 41, 'Zimmer Zehn');
    const resident = await createTestResident(pool, {
      roomId: from.id,
      username: 'move.resident',
      firstName: 'Timo',
      familyName: 'Muster'
    });
    const checkDate = new Date().toISOString().slice(0, 10);
    const markedAt = new Date('2026-12-20T19:58:00.000Z');
    await pool.query(
      `INSERT INTO attendance_marks (check_date, resident_id, state, version, marked_by, marked_at)
       VALUES ($1, $2, 'present', 1, $3, $4)`,
      [checkDate, resident.id, educator.id, markedAt]
    );

    const response = await postForm(app, `/residents/${resident.id}/room`, adminSession.cookies, {
      roomId: to.id,
      _csrf: adminSession.csrfToken
    });
    assert.equal(response.statusCode, 303);
    assert.equal(response.headers.location, '/rooms');
    const moved = await pool.query<{ room_id: string }>('SELECT room_id FROM residents WHERE id = $1', [resident.id]);
    assert.equal(moved.rows[0]?.room_id, to.id);
    const mark = await pool.query<{
      state: string;
      version: number;
      marked_by: string;
      marked_at: Date;
    }>(
      `SELECT state, version, marked_by, marked_at FROM attendance_marks
       WHERE check_date = $1 AND resident_id = $2`,
      [checkDate, resident.id]
    );
    assert.deepEqual(mark.rows, [{
      state: 'present',
      version: 1,
      marked_by: educator.id,
      marked_at: markedAt
    }]);
    const movedAudit = (await auditRows(testApp, 'resident.moved'))
      .filter((entry) => entry.target_user_id === resident.userId);
    assert.deepEqual(movedAudit.map((entry) => entry.details), [{
      residentId: resident.id,
      fromRoomId: from.id,
      toRoomId: to.id
    }]);

    const auditCount = (await auditRows(testApp, 'resident.moved')).length;
    const unchanged = await postForm(app, `/residents/${resident.id}/room`, adminSession.cookies, {
      roomId: to.id,
      _csrf: adminSession.csrfToken
    });
    assert.equal(unchanged.statusCode, 303);
    assert.equal((await auditRows(testApp, 'resident.moved')).length, auditCount);

    const unknownResident = await postForm(
      app,
      '/residents/00000000-0000-4000-8000-000000000099/room',
      adminSession.cookies,
      { roomId: from.id, _csrf: adminSession.csrfToken }
    );
    assert.equal(unknownResident.statusCode, 404);
    const unknownRoom = await postForm(app, `/residents/${resident.id}/room`, adminSession.cookies, {
      roomId: '00000000-0000-4000-8000-000000000099',
      _csrf: adminSession.csrfToken
    });
    assert.equal(unknownRoom.statusCode, 400);
  });

  await t.test('educators and residents are refused every setup route without changes', async () => {
    const first = await createTestRoom(pool, 50, 'Zimmer Sieben');
    const second = await createTestRoom(pool, 51, 'Zimmer Acht');
    const resident = await createTestResident(pool, {
      roomId: first.id,
      username: 'protected.resident',
      firstName: 'Aris',
      familyName: 'Probestein'
    });
    const routes = [
      { method: 'GET', url: '/rooms' },
      { method: 'POST', url: '/rooms', fields: { name: 'Verboten', position: '60' } },
      { method: 'GET', url: '/residents/new' },
      {
        method: 'POST',
        url: '/residents',
        fields: {
          username: 'blocked.user',
          firstName: 'Lina',
          familyName: 'Beispiel',
          roomId: second.id
        }
      },
      {
        method: 'POST',
        url: `/residents/${resident.id}/room`,
        fields: { roomId: second.id }
      }
    ] as const;

    for (const session of [educatorSession, residentSession]) {
      for (const route of routes) {
        const before = await tableCounts(testApp);
        const deniedBefore = (await auditRows(testApp, 'access.denied')).length;
        const response = route.method === 'GET'
          ? await get(app, route.url, session.cookies)
          : await postForm(app, route.url, session.cookies, {
            ...route.fields,
            _csrf: session.csrfToken
          });
        assert.equal(response.statusCode, 403, `${route.method} ${route.url}`);
        assert.deepEqual(await tableCounts(testApp), before);
        assert.equal((await auditRows(testApp, 'access.denied')).length, deniedBefore + 1);
      }
    }
    assert.equal(
      (await pool.query<{ room_id: string }>('SELECT room_id FROM residents WHERE id = $1', [resident.id])).rows[0]?.room_id,
      first.id
    );
  });
});
