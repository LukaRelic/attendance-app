import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import type { LightMyRequestResponse } from 'fastify';
import { hashPassword } from '../../src/auth/passwords.ts';
import { RETENTION_KINDS } from '../../src/retention/run.ts';
import type { Room } from '../../src/rooms/repository.ts';
import { buildTestApp, createUser, get, login, postForm } from '../helpers/app.ts';
import type { LoggedIn } from '../helpers/app.ts';
import { createTestResident, createTestRoom } from '../helpers/facility.ts';
import { setPeriod } from '../helpers/retention.ts';

// Task 6.2 and the risk "Names in logs": an export, an erasure and a retention
// run must leave no seeded name, room name, username of an erased account,
// password, hash or session token in the application log, an error page, the
// command's output or the audit log. The new audit entries hold only IDs, the
// role, the kind, the cut-off and a count.

// 20:05 Vienna time on 14 March 2027.
const NOW = new Date('2027-03-14T19:05:00Z');
const UNKNOWN_ID = '00000000-0000-4000-8000-000000000999';
const ROOMS = ['Kastanienhof', 'Holunderweg'];
const RESIDENTS = {
  zoe: { firstName: 'Zoë-Marie', familyName: 'Probestein', username: 'zoe.bleibt', room: 0 },
  timo: { firstName: 'Timotheus', familyName: 'Musterholz', username: 'timo.geloescht', room: 1 },
  quirin: { firstName: 'Quirinus', familyName: 'Altbestand', username: 'quirin.abgelaufen', room: 1 }
};
const SEEDED_NAMES = [
  ...ROOMS,
  ...Object.values(RESIDENTS).flatMap((resident) => [resident.firstName, resident.familyName])
];
/** Erased by hand (timo, ella) or by the retention run (quirin, udo). */
const ERASED_USERNAMES = [
  RESIDENTS.timo.username, 'ella.ausgeschieden', RESIDENTS.quirin.username, 'udo.abgelaufen'
];

const commandPath = fileURLToPath(new URL('../../src/cli/retention.ts', import.meta.url));

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const ROLES = new Set(['resident', 'educator', 'administrator']);

function isErrorPage(response: LightMyRequestResponse): boolean {
  return response.statusCode >= 400 && response.body.includes('<h1>');
}

void test('stage 4b keeps names, usernames of erased accounts and secrets out of logs, pages, output and the audit log', async (t) => {
  const testApp = await buildTestApp({ now: () => NOW });
  t.after(() => testApp.close());
  const { app, pool, superPool, database } = testApp;

  /** Passwords, hashes and session tokens; none may appear anywhere checked below. */
  const secrets = new Set<string>();
  function remember(session: LoggedIn): LoggedIn {
    secrets.add(session.sessionToken);
    return session;
  }
  function assertClean(text: string, where: string): void {
    for (const name of SEEDED_NAMES) assert.ok(!text.includes(name), `${where} contains a seeded name`);
    for (const username of ERASED_USERNAMES) {
      assert.ok(!text.includes(username), `${where} contains the username of an erased account`);
    }
    for (const secret of secrets) {
      assert.ok(!text.includes(secret), `${where} contains a password, hash or session token`);
    }
  }

  // Staff.
  const anna = await createUser(pool, { username: 'anna.verwaltung', role: 'administrator' });
  const erik = await createUser(pool, { username: 'erik.betreuer', role: 'educator' });
  const ella = await createUser(pool, { username: 'ella.ausgeschieden', role: 'educator' });
  const olga = await createUser(pool, { username: 'olga.pausiert', role: 'educator' });
  const udo = await createUser(pool, { username: 'udo.abgelaufen', role: 'educator' });
  for (const user of [anna, erik, ella, olga, udo]) secrets.add(user.password);

  // Residents in two rooms.
  const rooms: Room[] = [];
  for (const [index, name] of ROOMS.entries()) rooms.push(await createTestRoom(pool, index + 1, name));
  const residents = {} as Record<keyof typeof RESIDENTS, Awaited<ReturnType<typeof createTestResident>>>;
  for (const [key, resident] of Object.entries(RESIDENTS) as [keyof typeof RESIDENTS, typeof RESIDENTS.zoe][]) {
    residents[key] = await createTestResident(pool, {
      roomId: rooms[resident.room]!.id,
      username: resident.username,
      firstName: resident.firstName,
      familyName: resident.familyName
    });
  }
  const { zoe, timo, quirin } = residents;
  const timoPassword = 'timo.geloescht-Passwort-2026';
  secrets.add(timoPassword);
  await pool.query(
    `UPDATE users SET password_hash = $2, must_change_password = false,
       temp_password_expires_at = NULL WHERE id = $1`,
    [timo.userId, await hashPassword(timoPassword)]
  );

  // Marks, a correction and reports. The 2020 mark is past every period below.
  await pool.query(
    `INSERT INTO attendance_marks (check_date, resident_id, state, version, marked_by, marked_at) VALUES
       ('2027-03-12', $1, 'present', 1, $3, '2027-03-12T19:10:00Z'),
       ('2027-03-12', $2, 'absent', 1, $4, '2027-03-12T19:11:00Z'),
       ('2020-01-05', $1, 'present', 1, $3, '2020-01-05T19:10:00Z')`,
    [zoe.id, timo.id, erik.id, ella.id]
  );
  await pool.query(
    `INSERT INTO presence_reports (resident_id, state, reported_at) VALUES
       ($1, 'left', '2027-03-12T17:00:00Z'), ($2, 'left', '2027-03-12T17:00:00Z')`,
    [zoe.id, timo.id]
  );

  // Every password hash, before any account is erased.
  const hashes = await superPool.query<{ password_hash: string }>(
    "SELECT password_hash FROM users WHERE password_hash LIKE '$argon2%'"
  );
  assert.ok(hashes.rows.length >= 5);
  for (const row of hashes.rows) secrets.add(row.password_hash);

  const adminSession = remember(await login(app, anna.username, anna.password));
  remember(await login(app, ella.username, ella.password));
  remember(await login(app, timo.username, timoPassword));
  remember(await login(app, erik.username, erik.password));

  const errorPages: { label: string; response: LightMyRequestResponse }[] = [];
  const exportOf = (id: string) => postForm(app, `/accounts/${id}/export`, adminSession.cookies, {
    _csrf: adminSession.csrfToken
  });
  const eraseOf = (id: string, username: string) => postForm(app, `/accounts/${id}/erase`, adminSession.cookies, {
    username, _csrf: adminSession.csrfToken
  });

  // Deactivation through the account list ends the open sessions.
  for (const id of [ella.id, olga.id, timo.userId]) {
    const response = await postForm(app, `/accounts/${id}/deactivate`, adminSession.cookies, {
      _csrf: adminSession.csrfToken
    });
    assert.equal(response.statusCode, 303);
  }
  // Deactivated long ago, so the retention run erases them.
  await pool.query(
    "UPDATE users SET deactivated_at = '2020-01-10T10:00:00Z' WHERE id = ANY($1::uuid[])",
    [[quirin.userId, udo.id]]
  );

  // Exports of a resident and an educator. Control: the files hold the names.
  const residentExport = await exportOf(zoe.userId);
  assert.equal(residentExport.statusCode, 200);
  assert.ok(residentExport.body.includes(RESIDENTS.zoe.firstName));
  assert.ok(residentExport.body.includes(ROOMS[0]!));
  const staffExport = await exportOf(ella.id);
  assert.equal(staffExport.statusCode, 200);
  assert.ok(staffExport.body.includes(ella.username));

  // Refused exports and erasure pages.
  const unknownExport = await exportOf(UNKNOWN_ID);
  assert.equal(unknownExport.statusCode, 404);
  errorPages.push({ label: 'export of an unknown account', response: unknownExport });
  const malformedExport = await exportOf('not-a-uuid');
  assert.equal(malformedExport.statusCode, 404);
  errorPages.push({ label: 'export with a malformed ID', response: malformedExport });
  const activePage = await get(app, `/accounts/${zoe.userId}/erase`, adminSession.cookies);
  assert.equal(activePage.statusCode, 409);
  errorPages.push({ label: 'erasure page of an active account', response: activePage });
  const activeErase = await eraseOf(zoe.userId, RESIDENTS.zoe.username);
  assert.equal(activeErase.statusCode, 409);
  errorPages.push({ label: 'erasure of an active account', response: activeErase });
  const ownErase = await eraseOf(anna.id, anna.username);
  assert.equal(ownErase.statusCode, 403);
  errorPages.push({ label: 'erasure of the own account', response: ownErase });
  // The confirmation page names its own account by design. This one stays.
  const wrongUsername = await eraseOf(olga.id, 'olga.pausier');
  assert.equal(wrongUsername.statusCode, 400);
  errorPages.push({ label: 'erasure with a wrong username', response: wrongUsername });

  // A failed audit write, with names in the database error: no file is sent.
  await superPool.query(`
    CREATE FUNCTION force_export_failure() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $$
    BEGIN
      RAISE EXCEPTION 'erzwungen für %', (SELECT string_agg(first_name || ' ' || family_name || ' in ' || rooms.name, ', ')
        FROM residents JOIN rooms ON rooms.id = residents.room_id);
    END $$`);
  await superPool.query(`CREATE TRIGGER force_export_failure BEFORE INSERT ON audit_log
    FOR EACH ROW WHEN (NEW.action = 'account.exported') EXECUTE FUNCTION force_export_failure()`);
  const failedExport = await exportOf(zoe.userId);
  await superPool.query('DROP TRIGGER force_export_failure ON audit_log');
  await superPool.query('DROP FUNCTION force_export_failure()');
  assert.equal(failedExport.statusCode, 500);
  assert.equal(failedExport.headers['content-disposition'], undefined);
  assert.match(failedExport.body, /Ein unerwarteter Fehler ist aufgetreten/);
  errorPages.push({ label: 'export with a failed audit write', response: failedExport });

  // A failed erasure, with names and the username in the database error.
  await superPool.query(`
    CREATE FUNCTION force_erasure_failure() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $$
    BEGIN
      RAISE EXCEPTION 'erzwungen für %', (SELECT users.username || ' ' || first_name || ' ' || family_name
        || ' in ' || rooms.name FROM residents JOIN rooms ON rooms.id = residents.room_id
        JOIN users ON users.id = residents.user_id WHERE residents.id = OLD.resident_id);
    END $$`);
  await superPool.query(`CREATE TRIGGER force_erasure_failure BEFORE DELETE ON presence_reports
    FOR EACH ROW EXECUTE FUNCTION force_erasure_failure()`);
  const failedErase = await eraseOf(timo.userId, RESIDENTS.timo.username);
  await superPool.query('DROP TRIGGER force_erasure_failure ON presence_reports');
  await superPool.query('DROP FUNCTION force_erasure_failure()');
  assert.equal(failedErase.statusCode, 500);
  assert.match(failedErase.body, /Ein unerwarteter Fehler ist aufgetreten/);
  errorPages.push({ label: 'erasure with a database error', response: failedErase });
  assert.equal((await pool.query('SELECT 1 FROM users WHERE id = $1', [timo.userId])).rowCount, 1);

  // The erasures, and the pages of the erased accounts afterwards.
  assert.equal((await eraseOf(timo.userId, RESIDENTS.timo.username)).statusCode, 303);
  assert.equal((await eraseOf(ella.id, ella.username)).statusCode, 303);
  const erasedPage = await get(app, `/accounts/${timo.userId}/erase`, adminSession.cookies);
  assert.equal(erasedPage.statusCode, 404);
  errorPages.push({ label: 'erasure page of an erased resident', response: erasedPage });
  const erasedExport = await exportOf(ella.id);
  assert.equal(erasedExport.statusCode, 404);
  errorPages.push({ label: 'export of an erased educator', response: erasedExport });
  const erasedAgain = await eraseOf(ella.id, ella.username);
  assert.equal(erasedAgain.statusCode, 404);
  errorPages.push({ label: 'erasure of an erased educator', response: erasedAgain });

  // The retention run, with approved 30-day periods and the real clock.
  for (const kind of RETENTION_KINDS) await setPeriod(database, kind, 30);
  const env = { ...process.env };
  delete env.RETENTION_ALLOW_PLACEHOLDER;
  const run = spawnSync(process.execPath, [commandPath], {
    encoding: 'utf8',
    env: { ...env, RETENTION_DATABASE_URL: database.retentionConnectionString }
  });
  assert.equal(run.status, 0, run.stderr);
  const output = `${run.stdout}${run.stderr}`;
  // Control: it erased the two expired accounts and deleted the old mark.
  assert.equal((await pool.query('SELECT 1 FROM users WHERE id = $1', [quirin.userId])).rowCount, 0);
  const udoRow = await pool.query<{ username: string; erased_at: Date | null }>(
    'SELECT username, erased_at FROM users WHERE id = $1',
    [udo.id]
  );
  assert.match(udoRow.rows[0]?.username ?? '', /^geloescht-[0-9a-f]{8}$/);
  assert.ok(udoRow.rows[0]?.erased_at);
  assert.equal((await pool.query("SELECT 1 FROM attendance_marks WHERE check_date = '2020-01-05'")).rowCount, 0);

  await t.test('no captured log line contains a seeded name, erased username or secret', () => {
    const lines = testApp.logs();
    assert.ok(lines.length > 0);
    assert.equal(lines.filter((line) => line.includes('"statusCode":500')).length, 2, 'the forced errors were logged');
    lines.forEach((line, index) => assertClean(line, `log line ${index}`));
  });

  await t.test('no error page contains a seeded name, erased username or secret', () => {
    for (const { label, response } of errorPages) {
      assert.ok(isErrorPage(response), `${label} rendered an error page`);
      assertClean(response.body, `error page "${label}"`);
    }
  });

  await t.test('the retention command prints no name, erased username, secret or connection URL', () => {
    assert.equal(run.stdout.trim().split('\n').length, RETENTION_KINDS.length + 1);
    assertClean(output, 'retention output');
    assert.ok(!output.includes(database.retentionConnectionString), 'retention output contains the connection URL');
  });

  await t.test('no audit entry contains a seeded name, erased username or secret', async () => {
    const rows = (await pool.query<{ entry: string; action: string }>(
      'SELECT action, row_to_json(audit_log)::text AS entry FROM audit_log ORDER BY id'
    )).rows;
    const actions = new Set(rows.map((row) => row.action));
    for (const action of ['account.exported', 'account.erased', 'retention.purged']) {
      assert.ok(actions.has(action), `the test wrote a ${action} entry`);
    }
    rows.forEach((row, index) => assertClean(row.entry, `audit entry ${index} (${row.action})`));
  });

  await t.test('the new audit entries hold only IDs, the role, the kind, the cut-off and a count', async () => {
    const rows = (await pool.query<{
      action: string;
      actor_user_id: string | null;
      actor_label: string | null;
      target_user_id: string | null;
      details: Record<string, unknown>;
    }>(
      `SELECT action, actor_user_id, actor_label, target_user_id, details FROM audit_log
       WHERE action IN ('account.exported', 'account.erased', 'retention.purged') ORDER BY id`
    )).rows;

    for (const row of rows) {
      for (const id of [row.actor_user_id, row.target_user_id]) {
        assert.ok(id === null || UUID.test(id), `${row.action} holds something other than an ID`);
      }
      assert.ok(row.actor_label === null || row.actor_label === 'cli:retention', `${row.action} actor label`);
      if (row.action === 'account.exported') {
        assert.deepEqual(row.details, {});
      } else if (row.action === 'account.erased') {
        assert.deepEqual(Object.keys(row.details), ['role']);
        assert.ok(ROLES.has(String(row.details.role)), 'account.erased.role');
      } else {
        assert.deepEqual(Object.keys(row.details).sort(), ['count', 'cutoff', 'kind']);
        assert.ok((RETENTION_KINDS as readonly unknown[]).includes(row.details.kind), 'retention.purged.kind');
        assert.match(String(row.details.cutoff), DATE);
        assert.ok(Number.isInteger(row.details.count), 'retention.purged.count');
      }
    }

    const pick = (action: string) => rows
      .filter((row) => row.action === action)
      .map(({ actor_user_id, actor_label, target_user_id, details }) =>
        ({ actor_user_id, actor_label, target_user_id, details }));
    assert.deepEqual(pick('account.exported'), [
      { actor_user_id: anna.id, actor_label: null, target_user_id: zoe.userId, details: {} },
      { actor_user_id: anna.id, actor_label: null, target_user_id: ella.id, details: {} }
    ]);
    assert.deepEqual(pick('account.erased'), [
      { actor_user_id: anna.id, actor_label: null, target_user_id: timo.userId, details: { role: 'resident' } },
      { actor_user_id: anna.id, actor_label: null, target_user_id: ella.id, details: { role: 'educator' } },
      { actor_user_id: null, actor_label: 'cli:retention', target_user_id: quirin.userId, details: { role: 'resident' } },
      { actor_user_id: null, actor_label: 'cli:retention', target_user_id: udo.id, details: { role: 'educator' } }
    ]);
    const purged = rows.filter((row) => row.action === 'retention.purged');
    assert.deepEqual(purged.map((row) => row.details.kind), [...RETENTION_KINDS]);
    const countOf = (kind: string) => purged.find((row) => row.details.kind === kind)?.details.count;
    assert.equal(countOf('marks'), 1);
    assert.equal(countOf('deactivated_residents'), 1);
    assert.equal(countOf('deactivated_staff'), 1);
  });
});
