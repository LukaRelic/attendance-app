import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { DATABASE_ROLES } from '../../src/db/rights.ts';
import { createRolePool, createTestDatabase, requireSuperuserUrl } from '../helpers/db.ts';
import {
  RETENTION_LOCK_KEY,
  insertResident,
  insertRoom,
  insertUser,
  setPeriod,
  snapshotAll
} from '../helpers/retention.ts';

void test('while another session holds the retention lock, erase_person is busy and the functions raise AR004', async (context) => {
  const database = await createTestDatabase();
  context.after(database.close);

  const roomId = await insertRoom(database.superPool, 'Ahorn', 1);
  const adminId = await insertUser(database.superPool, { username: 'anna.verwaltung', role: 'administrator' });
  const lina = await insertResident(database.superPool, {
    username: 'lina.beispiel', firstName: 'Lina', familyName: 'Beispiel', roomId,
    deactivatedAt: '2020-01-01T12:00:00Z'
  });
  await database.superPool.query(
    `INSERT INTO presence_reports (resident_id, state, reported_at) VALUES ($1, 'left', '2020-01-01T10:00:00Z')`,
    [lina.residentId]
  );
  for (const kind of ['reports', 'deactivated_residents']) await setPeriod(database, kind, 30);

  const holder = await database.superPool.connect();
  try {
    const locked = await holder.query<{ locked: boolean }>(`SELECT pg_try_advisory_lock(${RETENTION_LOCK_KEY}) AS locked`);
    assert.equal(locked.rows[0]!.locked, true);

    const before = await snapshotAll(database);
    const busy = await database.pool.query<{ result: string }>(
      'SELECT erase_person($1, $2, $3) AS result',
      [lina.userId, adminId, 'lina.beispiel']
    );
    assert.equal(busy.rows[0]!.result, 'busy');
    for (const sql of [
      `SELECT * FROM retention_count('reports', false)`,
      `SELECT * FROM purge_expired('reports', false)`,
      `SELECT * FROM erase_expired_accounts('deactivated_residents', false)`
    ]) {
      await assert.rejects(database.retentionPool.query(sql), { code: 'AR004' }, sql);
    }
    assert.deepEqual(await snapshotAll(database), before);
  } finally {
    await holder.query(`SELECT pg_advisory_unlock(${RETENTION_LOCK_KEY})`);
    holder.release();
  }

  // The session that holds the lock itself, as the retention command does, may call them.
  const own = await database.retentionPool.connect();
  try {
    await own.query(`SELECT pg_advisory_lock(${RETENTION_LOCK_KEY})`);
    const purged = await own.query<{ purged: string }>(`SELECT purged FROM purge_expired('reports', false)`);
    assert.equal(Number(purged.rows[0]!.purged), 1);
    await own.query(`SELECT pg_advisory_unlock(${RETENTION_LOCK_KEY})`);
  } finally {
    own.release();
  }

  const erased = await database.pool.query<{ result: string }>(
    'SELECT erase_person($1, $2, $3) AS result',
    [lina.userId, adminId, 'lina.beispiel']
  );
  assert.equal(erased.rows[0]!.result, 'erased');
});

void test('erase_expired_accounts skips an account reactivated before the call', async (context) => {
  const database = await createTestDatabase();
  context.after(database.close);

  const roomId = await insertRoom(database.superPool, 'Birke', 1);
  const lina = await insertResident(database.superPool, {
    username: 'lina.beispiel', firstName: 'Lina', familyName: 'Beispiel', roomId,
    deactivatedAt: '2020-01-01T12:00:00Z'
  });
  const max = await insertResident(database.superPool, {
    username: 'max.muster', firstName: 'Max', familyName: 'Muster', roomId,
    deactivatedAt: '2020-01-01T12:00:00Z'
  });
  await setPeriod(database, 'deactivated_residents', 30);

  await database.pool.query('UPDATE users SET deactivated_at = NULL WHERE id = $1', [lina.userId]);

  // Max is reactivated by a transaction that commits while the call waits for his row.
  const reactivation = await database.pool.connect();
  try {
    await reactivation.query('BEGIN');
    await reactivation.query('UPDATE users SET deactivated_at = NULL WHERE id = $1', [max.userId]);
    const call = database.retentionPool.query<{ purged: string }>(
      `SELECT purged FROM erase_expired_accounts('deactivated_residents', false)`
    );
    await delay(200);
    await reactivation.query('COMMIT');
    const result = await call;
    assert.equal(Number(result.rows[0]!.purged), 0);
  } finally {
    reactivation.release();
  }

  const accounts = await database.superPool.query<{ id: string; active: boolean; erased: boolean }>(
    `SELECT id, deactivated_at IS NULL AS active, erased_at IS NOT NULL AS erased FROM users
     WHERE id = ANY($1::uuid[]) ORDER BY id`,
    [[lina.userId, max.userId]]
  );
  assert.deepEqual(
    accounts.rows,
    [lina.userId, max.userId].sort().map((id) => ({ id, active: true, erased: false }))
  );
  const erasures = await database.superPool.query(`SELECT 1 FROM audit_log WHERE action = 'account.erased'`);
  assert.equal(erasures.rowCount, 0);
});

void test('a caller decoy presence_reports table first in search_path is left untouched', async (context) => {
  const database = await createTestDatabase();
  const decoySchema = `${database.schema}_decoy`;
  const callerPool = createRolePool(requireSuperuserUrl(), database.schema, DATABASE_ROLES.retention);
  context.after(async () => {
    await callerPool.end();
    await database.superPool.query(`DROP SCHEMA IF EXISTS "${decoySchema}" CASCADE`);
    await database.close();
  });

  const roomId = await insertRoom(database.superPool, 'Ahorn', 1);
  const lina = await insertResident(database.superPool, {
    username: 'lina.beispiel', firstName: 'Lina', familyName: 'Beispiel', roomId
  });
  await database.superPool.query(
    `INSERT INTO presence_reports (resident_id, state, reported_at)
     VALUES ($1, 'left', '2020-01-01T10:00:00Z'), ($1, 'returned', now())`,
    [lina.residentId]
  );
  await setPeriod(database, 'reports', 30);
  await database.superPool.query(`CREATE SCHEMA "${decoySchema}" AUTHORIZATION ${DATABASE_ROLES.retention}`);

  // The retention role creates its own presence_reports in its schema and as a
  // temporary table, and puts its schema first.
  const caller = await callerPool.connect();
  let decoyRows: unknown[] = [];
  let purged = '';
  try {
    for (const target of [`"${decoySchema}".presence_reports`, 'pg_temp.presence_reports']) {
      await caller.query(`CREATE TABLE ${target} (
        id bigint, resident_id uuid, state text, reported_at timestamptz)`);
      await caller.query(`INSERT INTO ${target} VALUES (1, $1, 'left', '2019-01-01T10:00:00Z')`, [lina.residentId]);
    }
    await caller.query(`SET search_path = "${decoySchema}", "${database.schema}"`);
    // An unqualified name now finds a decoy, not the application's table.
    const unqualified = await caller.query('SELECT 1 FROM presence_reports');
    assert.equal(unqualified.rowCount, 1);
    const result = await caller.query<{ purged: string }>(`SELECT purged FROM purge_expired('reports', false)`);
    purged = result.rows[0]!.purged;
    decoyRows = [
      ...(await caller.query<{ id: string }>(`SELECT * FROM "${decoySchema}".presence_reports`)).rows,
      ...(await caller.query<{ id: string }>('SELECT * FROM pg_temp.presence_reports')).rows
    ];
  } finally {
    caller.release(true);
  }

  assert.equal(Number(purged), 1);
  assert.equal(decoyRows.length, 2);
  const reports = await database.superPool.query<{ state: string }>('SELECT state FROM presence_reports');
  assert.deepEqual(reports.rows, [{ state: 'returned' }]);
  const entry = await database.superPool.query(
    `SELECT details FROM audit_log WHERE action = 'retention.purged'`
  );
  assert.equal(entry.rowCount, 1);
});
