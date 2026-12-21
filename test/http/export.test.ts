import assert from 'node:assert/strict';
import test from 'node:test';
import type { LightMyRequestResponse } from 'fastify';
import type { Pool } from 'pg';
import { recordAudit } from '../../src/audit/audit.ts';
import { hashPassword } from '../../src/auth/passwords.ts';
import { DATABASE_ROLES } from '../../src/db/rights.ts';
import { buildTestApp, createUser, login, postForm } from '../helpers/app.ts';
import type { LoggedIn, TestApp } from '../helpers/app.ts';
import { withRole } from '../helpers/db.ts';
import { createTestResident, createTestRoom } from '../helpers/facility.ts';

// 20:05 in Vienna on 14 March 2027.
const NOW = new Date('2027-03-14T19:05:00.000Z');
const UNKNOWN_ID = '00000000-0000-4000-8000-000000000999';

interface ExportData {
  format: string;
  erstellt_am: string;
  konto: { benutzername: string; rolle: string; angelegt_am: string; geaendert_am: string; deaktiviert_am: string | null };
  bewohnerdaten: { vorname: string; nachname: string; zimmer: string; angelegt_am: string } | null;
  kontrollen: { datum: string; status: string; quelle: string; zeit: string }[];
  korrekturen: { datum: string; vorher: string; nachher: string; grund: string; zeit: string }[];
  selbstmeldungen: { zeit: string; meldung: string; quelle: string }[];
  entschuldigte_abwesenheiten: {
    von: string; bis: string; eingetragen_am: string; storniert_am: string | null; beendet_am: string | null;
  }[];
  eigene_kontrollen: { datum: string; status: string; zeit: string }[];
  eigene_korrekturen: { datum: string; vorher: string; nachher: string; grund: string; zeit: string }[];
  eigene_abwesenheitseintraege: { von: string; bis: string; aktion: string; zeit: string }[];
  protokoll: { aktion: string; zeit: string; rolle: string }[];
}

async function setKnownPassword(pool: Pool, userId: string, password: string): Promise<void> {
  await pool.query(
    `UPDATE users SET password_hash = $2, must_change_password = false,
       temp_password_expires_at = NULL, temp_password_used_at = NULL
     WHERE id = $1`,
    [userId, await hashPassword(password)]
  );
}

function exportOf(testApp: TestApp, session: LoggedIn, id: string): Promise<LightMyRequestResponse> {
  return postForm(testApp.app, `/accounts/${id}/export`, session.cookies, { _csrf: session.csrfToken });
}

async function exportedCount(pool: Pool): Promise<number> {
  const result = await pool.query<{ count: string }>("SELECT count(*) FROM audit_log WHERE action = 'account.exported'");
  return Number(result.rows[0]?.count);
}

void test('export of one account as a JSON file', async (t) => {
  const testApp = await buildTestApp({ now: () => NOW });
  t.after(() => testApp.close());
  const { app, pool, superPool } = testApp;

  // Seeded people. Every value that must not leak is collected per person.
  const anna = await createUser(pool, { username: 'anna.verwaltung', role: 'administrator' });
  const erik = await createUser(pool, { username: 'erik.betreuer', role: 'educator' });
  const nora = await createUser(pool, { username: 'nora.betreuerin', role: 'educator' });
  const room = await createTestRoom(pool, 1, 'Ahorn');
  const lina = await createTestResident(pool, {
    roomId: room.id, username: 'lina.beispiel', firstName: 'Lina', familyName: 'Beispiel'
  });
  const max = await createTestResident(pool, {
    roomId: room.id, username: 'max.muster', firstName: 'Maxim', familyName: 'Mustermann'
  });
  const linaPassword = 'lina.beispiel-Passwort-2027';
  const maxPassword = 'max.muster-Passwort-2027';
  await setKnownPassword(pool, lina.userId, linaPassword);
  await setKnownPassword(pool, max.userId, maxPassword);

  // Marks: Erik marks both residents on 12 March and corrects Lina's mark; Nora marks Lina on 13 March.
  await pool.query(
    `INSERT INTO attendance_marks (check_date, resident_id, state, version, marked_by, marked_at) VALUES
       ('2027-03-12', $1, 'present', 2, $3, '2027-03-12T19:10:00Z'),
       ('2027-03-12', $2, 'absent', 1, $3, '2027-03-12T19:11:00Z'),
       ('2027-03-13', $1, 'present', 1, $4, '2027-03-13T19:10:00Z')`,
    [lina.id, max.id, erik.id, nora.id]
  );
  await pool.query(
    `INSERT INTO attendance_corrections
       (check_date, resident_id, from_state, to_state, reason, previous_marked_by, corrected_by, corrected_at)
     VALUES ('2027-03-12', $1, 'absent', 'present', 'mistap', $2, $2, '2027-03-12T19:30:00Z')`,
    [lina.id, erik.id]
  );
  await recordAudit(pool, {
    action: 'attendance.corrected',
    actorUserId: erik.id,
    targetUserId: lina.userId,
    details: { residentId: lina.id, checkDate: '2027-03-12', reason: 'mistap' }
  });

  // Reports: one far older than the reports period, which the job hasn't deleted.
  await withRole(superPool, DATABASE_ROLES.owner, (owner) =>
    owner.query("UPDATE retention_periods SET days = 3, status = 'approved' WHERE kind = 'reports'"));
  await pool.query(
    `INSERT INTO presence_reports (resident_id, state, reported_at) VALUES
       ($1, 'left', '2027-01-02T10:00:00Z'),
       ($1, 'returned', '2027-03-14T17:00:00Z'),
       ($2, 'left', '2027-03-14T17:30:00Z')`,
    [lina.id, max.id]
  );

  // Ranges: Erik records one for Lina that Nora cancels; Nora records one for Max that Erik ends.
  const linaRange = await pool.query<{ id: string }>(
    `INSERT INTO excused_absences (resident_id, first_date, last_date, created_by, created_at)
     VALUES ($1, '2027-03-20', '2027-03-22', $2, '2027-03-10T09:00:00Z') RETURNING id`,
    [lina.id, erik.id]
  );
  await pool.query(
    `UPDATE excused_absences SET cancelled_by = $2, cancelled_at = '2027-03-11T09:00:00Z' WHERE id = $1`,
    [linaRange.rows[0]!.id, nora.id]
  );
  const maxRange = await pool.query<{ id: string }>(
    `INSERT INTO excused_absences (resident_id, first_date, last_date, created_by, created_at)
     VALUES ($1, '2027-03-10', '2027-03-20', $2, '2027-03-09T09:00:00Z') RETURNING id`,
    [max.id, nora.id]
  );
  await pool.query(
    `UPDATE excused_absences SET last_date = '2027-03-13', ended_by = $2, ended_at = '2027-03-13T08:00:00Z'
     WHERE id = $1`,
    [maxRange.rows[0]!.id, erik.id]
  );

  // The administrator resets Lina's password (an entry where Lina is only the target).
  await recordAudit(pool, {
    action: 'password.reset',
    actorUserId: anna.id,
    targetUserId: lina.userId,
    details: { targetRole: 'resident' }
  });

  // Logins: Lina and Max on two devices each, Erik once, which also writes login.succeeded.
  const linaPhone = await login(app, lina.username, linaPassword);
  const linaTablet = await login(app, lina.username, linaPassword);
  const maxSession = await login(app, max.username, maxPassword);
  const erikSession = await login(app, erik.username, erik.password);
  const admin = await login(app, anna.username, anna.password);

  const tokens: string[] = [];
  for (const session of [linaPhone, linaTablet, maxSession, erikSession, admin]) {
    tokens.push(session.sessionToken, session.csrfToken, ...Object.values(session.cookies).filter(Boolean));
  }
  const hashes = await pool.query<{ password_hash: string }>('SELECT password_hash FROM users');
  const sessionRows = await pool.query<{ id_hash: string; csrf_token: string }>(
    "SELECT encode(id_hash, 'hex') AS id_hash, csrf_token FROM sessions"
  );
  const devices = await pool.query<{ token_hash: string }>("SELECT encode(token_hash, 'hex') AS token_hash FROM known_devices");
  assert.ok(devices.rows.length >= 2, 'logins stored known devices');
  const secrets = [
    ...tokens,
    ...hashes.rows.map((row) => row.password_hash),
    ...sessionRows.rows.flatMap((row) => [row.id_hash, row.csrf_token]),
    ...devices.rows.map((row) => row.token_hash),
    '$argon2', linaPassword, maxPassword
  ];

  const linaResponse = await exportOf(testApp, admin, lina.userId);
  const linaBody = linaResponse.body;

  await t.test('the response is a JSON attachment named after the Vienna date, never cached', () => {
    assert.equal(linaResponse.statusCode, 200);
    assert.match(String(linaResponse.headers['content-type']), /^application\/json; charset=utf-8$/);
    assert.equal(linaResponse.headers['content-disposition'], 'attachment; filename="auskunft-2027-03-14.json"');
    assert.equal(linaResponse.headers['cache-control'], 'no-store');
  });

  const linaFile = JSON.parse(linaBody) as ExportData;

  await t.test('a resident export holds the account, record, marks, corrections, reports, ranges and audit entries', () => {
    assert.equal(linaFile.format, 'auskunft-1');
    assert.equal(linaFile.erstellt_am, NOW.toISOString());
    assert.equal(linaFile.konto.benutzername, 'lina.beispiel');
    assert.equal(linaFile.konto.rolle, 'Bewohner/in');
    assert.equal(linaFile.konto.deaktiviert_am, null);
    assert.deepEqual(
      { ...linaFile.bewohnerdaten, angelegt_am: undefined },
      { vorname: 'Lina', nachname: 'Beispiel', zimmer: 'Ahorn', angelegt_am: undefined }
    );
    assert.deepEqual(linaFile.kontrollen, [
      { datum: '2027-03-12', status: 'anwesend', quelle: 'von Erzieher/in bestätigt', zeit: '2027-03-12T19:10:00.000Z' },
      { datum: '2027-03-13', status: 'anwesend', quelle: 'von Erzieher/in bestätigt', zeit: '2027-03-13T19:10:00.000Z' }
    ]);
    assert.deepEqual(linaFile.korrekturen, [
      { datum: '2027-03-12', vorher: 'abwesend', nachher: 'anwesend', grund: 'falsch angetippt', zeit: '2027-03-12T19:30:00.000Z' }
    ]);
    assert.deepEqual(linaFile.entschuldigte_abwesenheiten, [{
      von: '2027-03-20', bis: '2027-03-22', eingetragen_am: '2027-03-10T09:00:00.000Z',
      storniert_am: '2027-03-11T09:00:00.000Z', beendet_am: null
    }]);
    assert.deepEqual(linaFile.eigene_kontrollen, []);
    assert.deepEqual(linaFile.eigene_korrekturen, []);
    assert.deepEqual(linaFile.eigene_abwesenheitseintraege, []);
  });

  await t.test('reports are marked "selbst gemeldet", including one past its period', async () => {
    assert.deepEqual(linaFile.selbstmeldungen, [
      { zeit: '2027-01-02T10:00:00.000Z', meldung: 'außer Haus', quelle: 'selbst gemeldet' },
      { zeit: '2027-03-14T17:00:00.000Z', meldung: 'zurück im Haus', quelle: 'selbst gemeldet' }
    ]);
    // The expired report is still stored; the export shows what is held.
    const stored = await pool.query(
      "SELECT 1 FROM presence_reports WHERE resident_id = $1 AND reported_at = '2027-01-02T10:00:00Z'",
      [lina.id]
    );
    assert.equal(stored.rowCount, 1);
  });

  await t.test('audit entries appear only as action, time and "selbst" or "betroffen"', () => {
    for (const entry of linaFile.protokoll) {
      assert.deepEqual(Object.keys(entry).sort(), ['aktion', 'rolle', 'zeit']);
    }
    const summary = linaFile.protokoll.map((entry) => `${entry.aktion}:${entry.rolle}`);
    assert.ok(summary.includes('password.reset:betroffen'));
    assert.ok(summary.includes('attendance.corrected:betroffen'));
    assert.equal(summary.filter((entry) => entry === 'login.succeeded:selbst').length, 2);
    assert.ok(!summary.includes('account.exported:betroffen'), 'the export being built is not in its own file');
  });

  await t.test("a resident's file holds no other resident, no staff identity and no secret", () => {
    const forbidden = [
      'Maxim', 'Mustermann', 'max.muster', max.userId, max.id,
      'erik.betreuer', erik.id, 'nora.betreuerin', nora.id, 'anna.verwaltung', anna.id,
      ...secrets
    ];
    for (const value of forbidden) assert.ok(!linaBody.includes(value), `Lina's export contains ${value}`);
    assert.doesNotMatch(linaBody, /session|csrf|token|hash|passwort|password_|geraet|device/i);
  });

  await t.test("an educator's file lists their marks, corrections and range actions and no resident", async () => {
    const response = await exportOf(testApp, admin, erik.id);
    assert.equal(response.statusCode, 200);
    const file = JSON.parse(response.body) as ExportData;
    assert.equal(file.konto.benutzername, 'erik.betreuer');
    assert.equal(file.konto.rolle, 'Erzieher/in');
    assert.equal(file.bewohnerdaten, null);
    assert.deepEqual(file.kontrollen, []);
    assert.deepEqual(file.korrekturen, []);
    assert.deepEqual(file.selbstmeldungen, []);
    assert.deepEqual(file.entschuldigte_abwesenheiten, []);
    assert.deepEqual(file.eigene_kontrollen, [
      { datum: '2027-03-12', status: 'anwesend', zeit: '2027-03-12T19:10:00.000Z' },
      { datum: '2027-03-12', status: 'abwesend', zeit: '2027-03-12T19:11:00.000Z' }
    ]);
    assert.deepEqual(file.eigene_korrekturen, [
      { datum: '2027-03-12', vorher: 'abwesend', nachher: 'anwesend', grund: 'falsch angetippt', zeit: '2027-03-12T19:30:00.000Z' }
    ]);
    assert.deepEqual(file.eigene_abwesenheitseintraege, [
      { von: '2027-03-20', bis: '2027-03-22', aktion: 'eingetragen', zeit: '2027-03-10T09:00:00.000Z' },
      { von: '2027-03-10', bis: '2027-03-13', aktion: 'beendet', zeit: '2027-03-13T08:00:00.000Z' }
    ]);
    const summary = file.protokoll.map((entry) => `${entry.aktion}:${entry.rolle}`);
    assert.ok(summary.includes('attendance.corrected:selbst'));
    assert.ok(summary.includes('login.succeeded:selbst'));

    const forbidden = [
      'Lina', 'Beispiel', 'lina.beispiel', lina.userId, lina.id,
      'Maxim', 'Mustermann', 'max.muster', max.userId, max.id,
      'nora.betreuerin', nora.id, anna.id, ...secrets
    ];
    for (const value of forbidden) assert.ok(!response.body.includes(value), `Erik's export contains ${value}`);
  });

  await t.test('a range cancelled by an educator is listed as "storniert" in their file', async () => {
    const file = JSON.parse((await exportOf(testApp, admin, nora.id)).body) as ExportData;
    assert.deepEqual(file.eigene_abwesenheitseintraege.map((entry) => entry.aktion), ['eingetragen', 'storniert']);
    assert.deepEqual(file.eigene_kontrollen.map((entry) => entry.datum), ['2027-03-13']);
  });

  await t.test('every export writes one account.exported entry with only the actor and target', async () => {
    const before = await exportedCount(pool);
    assert.equal((await exportOf(testApp, admin, lina.userId)).statusCode, 200);
    assert.equal((await exportOf(testApp, admin, lina.userId)).statusCode, 200);
    assert.equal(await exportedCount(pool), before + 2);
    const entries = await pool.query<{ actor_user_id: string; target_user_id: string; details: object; actor_label: string | null }>(
      "SELECT actor_user_id, target_user_id, details, actor_label FROM audit_log WHERE action = 'account.exported' ORDER BY id DESC LIMIT 2"
    );
    for (const entry of entries.rows) {
      assert.deepEqual(entry, { actor_user_id: anna.id, target_user_id: lina.userId, details: {}, actor_label: null });
    }
  });

  await t.test('the own account and a deactivated account can be exported', async () => {
    assert.equal((await exportOf(testApp, admin, anna.id)).statusCode, 200);
    await pool.query("UPDATE users SET deactivated_at = '2027-03-01T10:00:00Z' WHERE id = $1", [max.userId]);
    const response = await exportOf(testApp, admin, max.userId);
    assert.equal(response.statusCode, 200);
    const file = JSON.parse(response.body) as ExportData;
    assert.equal(file.konto.deaktiviert_am, '2027-03-01T10:00:00.000Z');
    assert.ok(!response.body.includes('lina.beispiel'));
  });

  await t.test('a failed audit write sends no file', async () => {
    await superPool.query(`
      CREATE FUNCTION force_export_audit_failure() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.action = 'account.exported' THEN RAISE EXCEPTION 'erzwungen'; END IF;
        RETURN NEW;
      END $$`);
    await superPool.query(`CREATE TRIGGER force_export_audit_failure BEFORE INSERT ON audit_log
      FOR EACH ROW EXECUTE FUNCTION force_export_audit_failure()`);
    const before = await exportedCount(pool);
    let response: LightMyRequestResponse;
    try {
      response = await exportOf(testApp, admin, lina.userId);
    } finally {
      await superPool.query('DROP TRIGGER force_export_audit_failure ON audit_log');
      await superPool.query('DROP FUNCTION force_export_audit_failure()');
    }
    assert.equal(response.statusCode, 500);
    assert.equal(response.headers['content-disposition'], undefined);
    assert.match(String(response.headers['content-type']), /^text\/html/);
    assert.ok(!response.body.includes('lina.beispiel'));
    assert.ok(!response.body.includes('Beispiel'));
    assert.equal(await exportedCount(pool), before);
  });

  await t.test('unknown, malformed and erased IDs get 404 and write no entry', async () => {
    const dora = await createUser(pool, { username: 'dora.betreuerin', role: 'educator' });
    await pool.query("UPDATE users SET deactivated_at = '2027-03-01T10:00:00Z' WHERE id = $1", [dora.id]);
    const erased = await pool.query<{ result: string }>(
      'SELECT erase_person($1, $2, $3) AS result', [dora.id, anna.id, 'dora.betreuerin']
    );
    assert.equal(erased.rows[0]?.result, 'erased');

    const before = await exportedCount(pool);
    for (const id of [UNKNOWN_ID, 'not-a-uuid', dora.id]) {
      const response = await exportOf(testApp, admin, id);
      assert.equal(response.statusCode, 404, id);
      assert.equal(response.headers['content-disposition'], undefined, id);
    }
    assert.equal(await exportedCount(pool), before);
  });

  await t.test('no captured log line contains the content of a file', () => {
    const lines = testApp.logs();
    assert.ok(lines.length > 0);
    for (const line of lines) {
      for (const value of ['auskunft-1', 'bewohnerdaten', 'Beispiel', 'lina.beispiel', 'erik.betreuer', 'Ahorn', 'selbst gemeldet']) {
        assert.ok(!line.includes(value), `a log line contains ${value}`);
      }
    }
  });
});
