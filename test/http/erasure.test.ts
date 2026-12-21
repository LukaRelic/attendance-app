import assert from 'node:assert/strict';
import test from 'node:test';
import type { Pool } from 'pg';
import { buildTestApp, createUser, get, login, postForm } from '../helpers/app.ts';
import type { LoggedIn, TestApp } from '../helpers/app.ts';
import { createTestResident, createTestRoom } from '../helpers/facility.ts';
import { RETENTION_LOCK_KEY } from '../helpers/retention.ts';

const NOW = new Date('2027-03-14T19:05:00.000Z');
const UNKNOWN_ID = '00000000-0000-4000-8000-000000000999';

function erase(testApp: TestApp, session: LoggedIn, id: string, username: string) {
  return postForm(testApp.app, `/accounts/${id}/erase`, session.cookies, { username, _csrf: session.csrfToken });
}

async function deactivate(pool: Pool, userId: string): Promise<void> {
  await pool.query("UPDATE users SET deactivated_at = '2027-03-01T10:00:00Z' WHERE id = $1", [userId]);
}

async function userRow(pool: Pool, id: string) {
  const result = await pool.query<{ username: string; deactivated_at: Date | null; erased_at: Date | null }>(
    'SELECT username, deactivated_at, erased_at FROM users WHERE id = $1',
    [id]
  );
  return result.rows[0] ?? null;
}

async function erasedCount(pool: Pool): Promise<number> {
  const result = await pool.query<{ count: string }>("SELECT count(*) FROM audit_log WHERE action = 'account.erased'");
  return Number(result.rows[0]?.count);
}

/** The table row of the account list that shows `username`. */
function rowOf(html: string, username: string): string {
  const row = html.split('<tr>').find((part) => part.includes(`<td>${username}</td>`));
  assert.ok(row, `row for ${username}`);
  return row.split('</tr>')[0] ?? '';
}

void test('erasing a deactivated account', async (t) => {
  const testApp = await buildTestApp({ now: () => NOW });
  t.after(() => testApp.close());
  const { app, pool, superPool } = testApp;

  const anna = await createUser(pool, { username: 'anna.verwaltung', role: 'administrator' });
  const erik = await createUser(pool, { username: 'erik.betreuer', role: 'educator' });
  const dora = await createUser(pool, { username: 'dora.betreuerin', role: 'educator' });
  const nele = await createUser(pool, { username: 'nele.betreuerin', role: 'educator' });
  const room = await createTestRoom(pool, 1, 'Ahorn');
  const lina = await createTestResident(pool, { roomId: room.id, username: 'lina.beispiel' });
  const max = await createTestResident(pool, {
    roomId: room.id, username: 'max.muster', firstName: 'Maxim', familyName: 'Mustermann'
  });
  await pool.query(
    `INSERT INTO attendance_marks (check_date, resident_id, state, version, marked_by, marked_at) VALUES
       ('2027-03-12', $1, 'present', 1, $3, '2027-03-12T19:10:00Z'),
       ('2027-03-12', $2, 'absent', 1, $3, '2027-03-12T19:11:00Z')`,
    [lina.id, max.id, dora.id]
  );
  await pool.query(
    "INSERT INTO presence_reports (resident_id, state, reported_at) VALUES ($1, 'left', '2027-03-12T17:00:00Z'), ($2, 'left', '2027-03-12T17:00:00Z')",
    [lina.id, max.id]
  );
  for (const id of [lina.userId, dora.id, nele.id]) await deactivate(pool, id);
  const admin = await login(app, anna.username, anna.password);

  await t.test('the page shows the username, the warning, the export button and an empty field', async () => {
    const page = await get(app, `/accounts/${lina.userId}/erase`, admin.cookies);
    assert.equal(page.statusCode, 200);
    assert.match(page.body, /lina\.beispiel/);
    assert.match(page.body, /Bewohner\/in/);
    assert.match(page.body, /Deaktiviert seit/);
    assert.match(page.body, /nicht rückgängig/);
    assert.match(page.body, /Datensicherungen/);
    assert.ok(page.body.includes(`action="/accounts/${lina.userId}/export"`));
    assert.ok(page.body.includes(`action="/accounts/${lina.userId}/erase"`));
    assert.match(page.body, /<input id="username" name="username"[^>]* value="" required>/);
    assert.match(page.body, /Endgültig löschen/);
  });

  await t.test('a wrong username gets 400, the page again and nothing erased', async () => {
    const before = await erasedCount(pool);
    const response = await erase(testApp, admin, lina.userId, 'lina.beispie');
    assert.equal(response.statusCode, 400);
    assert.match(response.body, /stimmt nicht überein/);
    assert.match(response.body, /<input id="username" name="username"[^>]* value="" required>/);
    assert.ok(await userRow(pool, lina.userId));
    const marks = await pool.query('SELECT 1 FROM attendance_marks WHERE resident_id = $1', [lina.id]);
    assert.equal(marks.rowCount, 1);
    assert.equal(await erasedCount(pool), before);
  });

  await t.test('an active account gets 409 on both routes and nothing erased', async () => {
    const page = await get(app, `/accounts/${max.userId}/erase`, admin.cookies);
    assert.equal(page.statusCode, 409);
    assert.doesNotMatch(page.body, /name="username"/);
    const before = await erasedCount(pool);
    const response = await erase(testApp, admin, max.userId, 'max.muster');
    assert.equal(response.statusCode, 409);
    assert.match(response.body, /Nur deaktivierte Konten/);
    assert.ok(await userRow(pool, max.userId));
    assert.equal(await erasedCount(pool), before);
  });

  await t.test('the own account gets 403 on both routes with access.denied recorded', async () => {
    for (const { method, send } of [
      { method: 'GET', send: () => get(app, `/accounts/${anna.id}/erase`, admin.cookies) },
      { method: 'POST', send: () => erase(testApp, admin, anna.id, 'anna.verwaltung') }
    ]) {
      const response = await send();
      assert.equal(response.statusCode, 403, method);
      assert.match(response.body, /Zugriff verweigert/);
      const denied = await pool.query(
        `SELECT 1 FROM audit_log WHERE action = 'access.denied'
           AND actor_user_id = $1 AND target_user_id = $1 AND details = $2::jsonb`,
        [anna.id, { method, route: '/accounts/:id/erase' }]
      );
      assert.equal(denied.rowCount, 1, method);
    }
    const row = await userRow(pool, anna.id);
    assert.equal(row?.deactivated_at, null);
    assert.equal(row?.erased_at, null);
  });

  await t.test('a retention lock held by another session gets 409 with nothing erased', async () => {
    const holder = await superPool.connect();
    try {
      await holder.query(`SELECT pg_advisory_lock(${RETENTION_LOCK_KEY})`);
      const before = await erasedCount(pool);
      const response = await erase(testApp, admin, nele.id, 'nele.betreuerin');
      assert.equal(response.statusCode, 409);
      assert.match(response.body, /später erneut/);
      const row = await userRow(pool, nele.id);
      assert.equal(row?.username, 'nele.betreuerin');
      assert.equal(row?.erased_at, null);
      assert.equal(await erasedCount(pool), before);
    } finally {
      await holder.query(`SELECT pg_advisory_unlock(${RETENTION_LOCK_KEY})`);
      holder.release();
    }
  });

  await t.test('the typed username erases the resident and sends the administrator to /accounts', async () => {
    const response = await erase(testApp, admin, lina.userId, '  lina.beispiel ');
    assert.equal(response.statusCode, 303);
    assert.equal(response.headers.location, '/accounts');
    assert.equal(await userRow(pool, lina.userId), null);
    for (const table of ['residents', 'attendance_marks', 'presence_reports']) {
      const column = table === 'residents' ? 'id' : 'resident_id';
      const rows = await pool.query(`SELECT 1 FROM ${table} WHERE ${column} = $1`, [lina.id]);
      assert.equal(rows.rowCount, 0, table);
    }
    const maxMarks = await pool.query('SELECT 1 FROM attendance_marks WHERE resident_id = $1', [max.id]);
    assert.equal(maxMarks.rowCount, 1);
    const entry = await pool.query<{ actor_user_id: string; target_user_id: string; details: object }>(
      "SELECT actor_user_id, target_user_id, details FROM audit_log WHERE action = 'account.erased'"
    );
    assert.deepEqual(entry.rows, [{ actor_user_id: anna.id, target_user_id: lina.userId, details: { role: 'resident' } }]);
  });

  await t.test('an educator becomes a placeholder, and the list shows it as "gelöscht" without buttons', async () => {
    const response = await erase(testApp, admin, dora.id, 'dora.betreuerin');
    assert.equal(response.statusCode, 303);
    const row = await userRow(pool, dora.id);
    assert.match(row?.username ?? '', /^geloescht-[0-9a-f]{8}$/);
    assert.ok(row?.erased_at);

    const list = await get(app, '/accounts', admin.cookies);
    assert.equal(list.statusCode, 200);
    assert.doesNotMatch(list.body, /dora\.betreuerin|lina\.beispiel/);
    const placeholder = rowOf(list.body, row?.username ?? '');
    assert.match(placeholder, /<td>gelöscht<\/td>/);
    assert.doesNotMatch(placeholder, /<form|<button|<a /);
  });

  await t.test('an unknown, malformed or erased account gets 404 on both routes', async () => {
    for (const id of [UNKNOWN_ID, 'not-a-uuid', dora.id, lina.userId]) {
      assert.equal((await get(app, `/accounts/${id}/erase`, admin.cookies)).statusCode, 404, id);
      assert.equal((await erase(testApp, admin, id, 'dora.betreuerin')).statusCode, 404, id);
    }
  });

  await t.test('the list gives the export button to every account that is not erased, and the link only to deactivated ones', async () => {
    const list = await get(app, '/accounts', admin.cookies);
    const active = rowOf(list.body, 'erik.betreuer');
    assert.ok(active.includes(`action="/accounts/${erik.id}/export"`));
    assert.doesNotMatch(active, /\/erase"/);

    const deactivated = rowOf(list.body, 'nele.betreuerin');
    assert.ok(deactivated.includes(`action="/accounts/${nele.id}/export"`));
    assert.ok(deactivated.includes(`href="/accounts/${nele.id}/erase"`));
    assert.match(deactivated, /Löschen …/);

    const own = rowOf(list.body, 'anna.verwaltung');
    assert.ok(own.includes(`action="/accounts/${anna.id}/export"`));
    assert.doesNotMatch(own, /\/erase"/);

    const resident = rowOf(list.body, 'max.muster');
    assert.ok(resident.includes(`action="/accounts/${max.userId}/export"`));
    assert.doesNotMatch(resident, /\/erase"/);
  });
});
