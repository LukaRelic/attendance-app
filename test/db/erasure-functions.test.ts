import assert from 'node:assert/strict';
import test from 'node:test';
import { verifyPassword } from '../../src/auth/passwords.ts';
import { createUser } from '../helpers/app.ts';
import { createTestDatabase } from '../helpers/db.ts';
import type { TestDatabase } from '../helpers/db.ts';
import { insertResident, insertRoom, insertUser, snapshotAll } from '../helpers/retention.ts';

async function erasePerson(database: TestDatabase, target: string, actor: string, username: string): Promise<string> {
  const result = await database.pool.query<{ result: string }>(
    'SELECT erase_person($1, $2, $3) AS result',
    [target, actor, username]
  );
  return result.rows[0]!.result;
}

async function deactivate(database: TestDatabase, userId: string): Promise<void> {
  await database.pool.query(`UPDATE users SET deactivated_at = '2027-01-10T12:00:00Z' WHERE id = $1`, [userId]);
}

/** Marks, a correction, a report, a range, a session and a device for one resident. */
async function seedResidentData(
  database: TestDatabase,
  resident: { userId: string; residentId: string },
  educatorId: string,
  tag: number
): Promise<void> {
  const db = database.superPool;
  await db.query(
    `INSERT INTO attendance_marks (check_date, resident_id, state, version, marked_by, marked_at)
     VALUES ('2027-01-05', $1, 'present', 1, $2, '2027-01-05T19:00:00Z')`,
    [resident.residentId, educatorId]
  );
  await db.query(
    `INSERT INTO attendance_corrections
      (check_date, resident_id, from_state, to_state, reason, previous_marked_by, corrected_by, corrected_at)
     VALUES ('2027-01-05', $1, 'absent', 'present', 'returned_later', $2, $2, '2027-01-05T20:00:00Z')`,
    [resident.residentId, educatorId]
  );
  await db.query(
    `INSERT INTO presence_reports (resident_id, state, reported_at) VALUES ($1, 'left', '2027-01-05T18:00:00Z')`,
    [resident.residentId]
  );
  await db.query(
    `INSERT INTO excused_absences (resident_id, first_date, last_date, created_by, created_at)
     VALUES ($1, '2027-01-06', '2027-01-07', $2, '2027-01-05T18:00:00Z')`,
    [resident.residentId, educatorId]
  );
  await db.query(
    `INSERT INTO sessions (id_hash, user_id, csrf_token, expires_at)
     VALUES ($1, $2, 'invented-csrf', now() + interval '1 day')`,
    [Buffer.from([1, tag]), resident.userId]
  );
  await db.query(
    'INSERT INTO known_devices (token_hash, user_id) VALUES ($1, $2)',
    [Buffer.from([2, tag]), resident.userId]
  );
  await db.query(
    `INSERT INTO audit_log (action, actor_user_id, target_user_id) VALUES ('login.succeeded', $1, $1)`,
    [resident.userId]
  );
}

async function setup(database: TestDatabase) {
  const db = database.superPool;
  const roomId = await insertRoom(db, 'Ahorn', 1);
  const adminId = await insertUser(db, { username: 'anna.verwaltung', role: 'administrator' });
  const secondAdminId = await insertUser(db, { username: 'olga.verwaltung', role: 'administrator' });
  const educator = await createUser(database.pool, { username: 'erik.betreuer', role: 'educator' });
  const otherEducatorId = await insertUser(db, { username: 'ute.betreuer', role: 'educator' });
  const lina = await insertResident(db, { username: 'lina.beispiel', firstName: 'Lina', familyName: 'Beispiel', roomId });
  const max = await insertResident(db, { username: 'max.muster', firstName: 'Max', familyName: 'Muster', roomId });
  await seedResidentData(database, lina, educator.id, 1);
  await seedResidentData(database, max, educator.id, 2);
  return { adminId, secondAdminId, educator, otherEducatorId, lina, max };
}

async function auditRows(database: TestDatabase, filter = "action <> 'account.erased'"): Promise<string[]> {
  const result = await database.superPool.query<{ row: string }>(
    `SELECT t::text AS row FROM audit_log t WHERE ${filter} ORDER BY id`
  );
  return result.rows.map((entry) => entry.row);
}

void test('erasing a resident deletes all of their data and nothing of another resident', async (context) => {
  const database = await createTestDatabase();
  context.after(database.close);
  const { adminId, lina, max } = await setup(database);
  await deactivate(database, lina.userId);

  const maxRows = async () => {
    const result = await database.superPool.query<{ count: string }>(
      `SELECT (SELECT count(*) FROM attendance_marks WHERE resident_id = $1)
            + (SELECT count(*) FROM attendance_corrections WHERE resident_id = $1)
            + (SELECT count(*) FROM presence_reports WHERE resident_id = $1)
            + (SELECT count(*) FROM excused_absences WHERE resident_id = $1)
            + (SELECT count(*) FROM residents WHERE id = $1)
            + (SELECT count(*) FROM users WHERE id = $2)
            + (SELECT count(*) FROM sessions WHERE user_id = $2)
            + (SELECT count(*) FROM known_devices WHERE user_id = $2) AS count`,
      [max.residentId, max.userId]
    );
    return Number(result.rows[0]!.count);
  };
  assert.equal(await maxRows(), 8);
  const auditBefore = await auditRows(database);

  assert.equal(await erasePerson(database, lina.userId, adminId, 'lina.beispiel'), 'erased');

  const linaRows = await database.superPool.query<{ name: string; count: string }>(
    `SELECT 'marks' AS name, count(*) FROM attendance_marks WHERE resident_id = $1
     UNION ALL SELECT 'corrections', count(*) FROM attendance_corrections WHERE resident_id = $1
     UNION ALL SELECT 'reports', count(*) FROM presence_reports WHERE resident_id = $1
     UNION ALL SELECT 'ranges', count(*) FROM excused_absences WHERE resident_id = $1
     UNION ALL SELECT 'record', count(*) FROM residents WHERE id = $1
     UNION ALL SELECT 'account', count(*) FROM users WHERE id = $2 OR username = 'lina.beispiel'
     UNION ALL SELECT 'sessions', count(*) FROM sessions WHERE user_id = $2
     UNION ALL SELECT 'devices', count(*) FROM known_devices WHERE user_id = $2`,
    [lina.residentId, lina.userId]
  );
  for (const row of linaRows.rows) assert.equal(Number(row.count), 0, row.name);
  assert.equal(await maxRows(), 8);

  // Earlier entries, including Lina's own logins, stay unchanged.
  assert.deepEqual(await auditRows(database), auditBefore);
  const erased = await database.superPool.query(
    `SELECT actor_user_id, actor_label, target_user_id, details FROM audit_log WHERE action = 'account.erased'`
  );
  assert.deepEqual(erased.rows, [
    { actor_user_id: adminId, actor_label: null, target_user_id: lina.userId, details: { role: 'resident' } }
  ]);
});

void test('erasing an educator leaves a placeholder that keeps their marks and can not log in', async (context) => {
  const database = await createTestDatabase();
  context.after(database.close);
  const { adminId, educator, lina } = await setup(database);
  await database.superPool.query(
    `INSERT INTO sessions (id_hash, user_id, csrf_token, expires_at)
     VALUES ('\\x0909', $1, 'invented-csrf', now() + interval '1 day')`,
    [educator.id]
  );
  await database.superPool.query(`INSERT INTO known_devices (token_hash, user_id) VALUES ('\\x0909', $1)`, [educator.id]);
  await database.superPool.query(
    `UPDATE users SET must_change_password = true, temp_password_expires_at = now() + interval '1 day',
       temp_password_used_at = now() WHERE id = $1`,
    [educator.id]
  );
  await deactivate(database, educator.id);
  const marksBefore = await database.superPool.query('SELECT * FROM attendance_marks ORDER BY resident_id');
  const correctionsBefore = await database.superPool.query('SELECT * FROM attendance_corrections ORDER BY id');
  const rangesBefore = await database.superPool.query('SELECT * FROM excused_absences ORDER BY id');
  const auditBefore = await auditRows(database);

  assert.equal(await erasePerson(database, educator.id, adminId, 'erik.betreuer'), 'erased');

  const account = await database.superPool.query<{
    username: string; password_hash: string; must_change_password: boolean;
    temp_password_expires_at: Date | null; temp_password_used_at: Date | null;
    erased: boolean; deactivated: boolean;
  }>(
    `SELECT username, password_hash, must_change_password, temp_password_expires_at, temp_password_used_at,
       erased_at IS NOT NULL AS erased, deactivated_at IS NOT NULL AS deactivated
     FROM users WHERE id = $1`,
    [educator.id]
  );
  const row = account.rows[0]!;
  assert.match(row.username, /^geloescht-[0-9a-f]{8}$/);
  assert.equal(row.erased, true);
  assert.equal(row.deactivated, true);
  assert.equal(row.must_change_password, false);
  assert.equal(row.temp_password_expires_at, null);
  assert.equal(row.temp_password_used_at, null);
  assert.equal(await verifyPassword(row.password_hash, educator.password), false);
  assert.equal(await verifyPassword(row.password_hash, '!erased'), false);
  const named = await database.superPool.query(`SELECT 1 FROM users WHERE username = 'erik.betreuer'`);
  assert.equal(named.rowCount, 0);

  const traces = await database.superPool.query(
    'SELECT 1 FROM sessions WHERE user_id = $1 UNION ALL SELECT 1 FROM known_devices WHERE user_id = $1',
    [educator.id]
  );
  assert.equal(traces.rowCount, 0);
  // Lina's session and device are not the educator's and stay.
  const linaTraces = await database.superPool.query(
    'SELECT 1 FROM sessions WHERE user_id = $1 UNION ALL SELECT 1 FROM known_devices WHERE user_id = $1',
    [lina.userId]
  );
  assert.equal(linaTraces.rowCount, 2);

  assert.deepEqual((await database.superPool.query('SELECT * FROM attendance_marks ORDER BY resident_id')).rows, marksBefore.rows);
  assert.ok(marksBefore.rows.every((mark: { marked_by: string }) => mark.marked_by === educator.id));
  assert.deepEqual((await database.superPool.query('SELECT * FROM attendance_corrections ORDER BY id')).rows, correctionsBefore.rows);
  assert.deepEqual((await database.superPool.query('SELECT * FROM excused_absences ORDER BY id')).rows, rangesBefore.rows);

  assert.deepEqual(await auditRows(database), auditBefore);
  const erased = await database.superPool.query(
    `SELECT actor_user_id, actor_label, target_user_id, details FROM audit_log WHERE action = 'account.erased'`
  );
  assert.deepEqual(erased.rows, [
    { actor_user_id: adminId, actor_label: null, target_user_id: educator.id, details: { role: 'educator' } }
  ]);
});

void test('every refused erasure returns its code and changes nothing', async (context) => {
  const database = await createTestDatabase();
  context.after(database.close);
  const { adminId, secondAdminId, educator, otherEducatorId, lina, max } = await setup(database);
  await deactivate(database, lina.userId);
  await deactivate(database, otherEducatorId);
  const deactivatedAdminId = await insertUser(database.superPool, {
    username: 'ida.verwaltung', role: 'administrator', deactivatedAt: '2027-01-10T12:00:00Z'
  });
  // An erased target: ute.betreuer, erased before the refusals.
  assert.equal(await erasePerson(database, otherEducatorId, adminId, 'ute.betreuer'), 'erased');
  const placeholder = await database.superPool.query<{ username: string }>(
    'SELECT username FROM users WHERE id = $1',
    [otherEducatorId]
  );

  const cases: [string, string, string, string, string][] = [
    ['active target', max.userId, adminId, 'max.muster', 'active'],
    ['wrong username', lina.userId, adminId, 'lina.beispie', 'wrong_username'],
    ['username with other case', lina.userId, adminId, 'Lina.Beispiel', 'wrong_username'],
    ['own account', adminId, adminId, 'anna.verwaltung', 'own_account'],
    ['educator as actor', lina.userId, educator.id, 'lina.beispiel', 'actor_inactive'],
    ['deactivated administrator as actor', lina.userId, deactivatedAdminId, 'lina.beispiel', 'actor_inactive'],
    ['resident as actor', lina.userId, max.userId, 'lina.beispiel', 'actor_inactive'],
    ['erased target', otherEducatorId, adminId, placeholder.rows[0]!.username, 'not_found'],
    ['unknown target', '00000000-0000-4000-8000-0000000000ff', adminId, 'lina.beispiel', 'not_found'],
    ['active administrator as target', secondAdminId, adminId, 'olga.verwaltung', 'active']
  ];
  const before = await snapshotAll(database);
  for (const [name, target, actor, username, expected] of cases) {
    assert.equal(await erasePerson(database, target, actor, username), expected, name);
  }
  assert.deepEqual(await snapshotAll(database), before);
});

void test('a deactivated administrator can be erased by another one', async (context) => {
  const database = await createTestDatabase();
  context.after(database.close);
  const { adminId, secondAdminId } = await setup(database);
  await deactivate(database, secondAdminId);

  assert.equal(await erasePerson(database, secondAdminId, adminId, 'olga.verwaltung'), 'erased');
  const row = await database.superPool.query<{ username: string; role: string }>(
    'SELECT username, role FROM users WHERE id = $1',
    [secondAdminId]
  );
  assert.match(row.rows[0]!.username, /^geloescht-[0-9a-f]{8}$/);
  const erased = await database.superPool.query(
    `SELECT details FROM audit_log WHERE action = 'account.erased'`
  );
  assert.deepEqual(erased.rows, [{ details: { role: 'administrator' } }]);
});
