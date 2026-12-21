import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import type { Pool, PoolClient } from 'pg';
import {
  changeRole,
  deactivateAccount,
  reactivateAccount
} from '../../src/accounts/administration.ts';
import type { AccountChangeResult } from '../../src/accounts/administration.ts';
import type { Role } from '../../src/accounts/repository.ts';
import { createSession } from '../../src/auth/sessions.ts';
import { createTestDatabase } from '../helpers/db.ts';
import { createTestResident, createTestRoom } from '../helpers/facility.ts';

const NOW = new Date('2026-03-10T11:00:00.000Z');
const REFUSAL = { method: 'POST', route: '/accounts/:id/deactivate' };

async function insertUser(pool: Pool, username: string, role: Role, id: string = randomUUID()): Promise<string> {
  await pool.query(
    `INSERT INTO users (id, username, role, password_hash, must_change_password)
     VALUES ($1, $2, $3, 'invented-hash', false)`,
    [id, username, role]
  );
  return id;
}

async function startSession(pool: Pool, userId: string): Promise<void> {
  await createSession(pool, userId, { forcedChange: false });
}

interface UserState {
  role: Role;
  password_hash: string;
  deactivated_at: Date | null;
  sessions: string[];
}

async function userState(pool: Pool, id: string): Promise<UserState> {
  const user = await pool.query<{ role: Role; password_hash: string; deactivated_at: Date | null }>(
    'SELECT role, password_hash, deactivated_at FROM users WHERE id = $1',
    [id]
  );
  const sessions = await pool.query<{ id_hash: Buffer }>(
    'SELECT id_hash FROM sessions WHERE user_id = $1 ORDER BY id_hash',
    [id]
  );
  const row = user.rows[0];
  assert.ok(row, 'user exists');
  return { ...row, sessions: sessions.rows.map((session) => session.id_hash.toString('hex')) };
}

interface AuditRow {
  action: string;
  actor_user_id: string | null;
  target_user_id: string | null;
  details: Record<string, unknown>;
}

async function auditEntries(pool: Pool): Promise<AuditRow[]> {
  const result = await pool.query<AuditRow>(
    'SELECT action, actor_user_id, target_user_id, details FROM audit_log ORDER BY id'
  );
  return result.rows;
}

async function activeAdministrators(pool: Pool): Promise<number> {
  const result = await pool.query<{ count: string }>(
    "SELECT count(*) FROM users WHERE role = 'administrator' AND deactivated_at IS NULL"
  );
  return Number(result.rows[0]?.count);
}

/** Asserts that a call is refused or unchanged, and that it writes no entry and changes nothing. */
async function assertNoChange(
  pool: Pool,
  targetId: string,
  call: () => Promise<AccountChangeResult>,
  expected: AccountChangeResult['kind']
): Promise<void> {
  const before = await userState(pool, targetId);
  const entriesBefore = await auditEntries(pool);
  const result = await call();
  assert.equal(result.kind, expected);
  assert.deepEqual(await userState(pool, targetId), before);
  assert.deepEqual(await auditEntries(pool), entriesBefore);
}

/**
 * A pool whose transactions run `hook` right after they have locked the active
 * administrators, to stand in for work that another request commits at that moment.
 */
function poolWithHookAfterAdministratorLock(pool: Pool, hook: () => Promise<void>): Pool {
  return new Proxy(pool, {
    get(target, property, receiver) {
      if (property !== 'connect') return Reflect.get(target, property, receiver) as unknown;
      return async () => {
        const client: PoolClient = await target.connect();
        const original = client.query.bind(client) as (...args: unknown[]) => Promise<unknown>;
        const originalRelease = client.release.bind(client);
        let fired = false;
        const hooked = async (...args: unknown[]): Promise<unknown> => {
          const result = await original(...args);
          const text = args[0];
          if (!fired && typeof text === 'string' && text.includes("role = 'administrator' AND deactivated_at IS NULL")) {
            fired = true;
            await hook();
          }
          return result;
        };
        client.query = hooked as unknown as PoolClient['query'];
        client.release = (destroy?: boolean | Error) => {
          client.query = original as unknown as PoolClient['query'];
          client.release = originalRelease;
          originalRelease(destroy);
        };
        return client;
      };
    }
  });
}

void test('deactivateAccount: every result kind', async (t) => {
  const database = await createTestDatabase();
  t.after(database.close);
  const { pool } = database;

  const anna = await insertUser(pool, 'anna.verwaltung', 'administrator');
  const bert = await insertUser(pool, 'bert.verwaltung', 'administrator');
  const erik = await insertUser(pool, 'erik.betreuer', 'educator');
  const room = await createTestRoom(pool, 1, 'Ahorn');
  const lina = await createTestResident(pool, { roomId: room.id, username: 'lina.beispiel' });
  await startSession(pool, erik);
  await startSession(pool, erik);
  await startSession(pool, bert);

  await t.test('changed: sets the clock time, deletes only the target sessions and writes the role', async () => {
    const bertBefore = await userState(pool, bert);
    const entriesBefore = (await auditEntries(pool)).length;
    const result = await deactivateAccount(pool, { actorId: anna, targetId: erik, now: NOW, refusal: REFUSAL });
    assert.deepEqual(result, { kind: 'changed', target: { id: erik, role: 'educator' } });

    const state = await userState(pool, erik);
    assert.equal(state.deactivated_at?.toISOString(), NOW.toISOString());
    assert.equal(state.role, 'educator');
    assert.equal(state.password_hash, 'invented-hash');
    assert.deepEqual(state.sessions, []);
    assert.deepEqual(await userState(pool, bert), bertBefore);

    const entries = (await auditEntries(pool)).slice(entriesBefore);
    assert.deepEqual(entries, [{
      action: 'account.deactivated',
      actor_user_id: anna,
      target_user_id: erik,
      details: { role: 'educator' }
    }]);
  });

  await t.test('unchanged: an already deactivated account keeps a leftover session and gets no entry', async () => {
    await startSession(pool, erik);
    await assertNoChange(pool, erik,
      () => deactivateAccount(pool, { actorId: anna, targetId: erik, now: new Date(NOW.getTime() + 60_000), refusal: REFUSAL }),
      'unchanged');
    await pool.query('DELETE FROM sessions WHERE user_id = $1', [erik]);
  });

  await t.test('a deactivated resident keeps the record', async () => {
    const result = await deactivateAccount(pool, { actorId: anna, targetId: lina.userId, now: NOW, refusal: REFUSAL });
    assert.deepEqual(result, { kind: 'changed', target: { id: lina.userId, role: 'resident' } });
    const record = await pool.query('SELECT 1 FROM residents WHERE id = $1', [lina.id]);
    assert.equal(record.rowCount, 1);
  });

  await t.test('not_found: an unknown ID', async () => {
    const before = await auditEntries(pool);
    const result = await deactivateAccount(pool, { actorId: anna, targetId: randomUUID(), now: NOW, refusal: REFUSAL });
    assert.equal(result.kind, 'not_found');
    assert.deepEqual(await auditEntries(pool), before);
  });

  await t.test('own_account: records access.denied once and changes nothing', async () => {
    await startSession(pool, anna);
    const before = await userState(pool, anna);
    const entriesBefore = (await auditEntries(pool)).length;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const result = await deactivateAccount(pool, { actorId: anna, targetId: anna, now: NOW, refusal: REFUSAL });
      assert.equal(result.kind, 'own_account');
    }
    assert.deepEqual(await userState(pool, anna), before);
    assert.deepEqual((await auditEntries(pool)).slice(entriesBefore), [{
      action: 'access.denied',
      actor_user_id: anna,
      target_user_id: anna,
      details: REFUSAL
    }]);
  });

  await t.test('actor_inactive: a deactivated administrator changes nothing', async () => {
    const carla = await insertUser(pool, 'carla.verwaltung', 'administrator');
    await pool.query('UPDATE users SET deactivated_at = $2 WHERE id = $1', [carla, NOW]);
    await assertNoChange(pool, bert,
      () => deactivateAccount(pool, { actorId: carla, targetId: bert, now: NOW, refusal: REFUSAL }),
      'actor_inactive');
  });

  await t.test('actor_inactive: an educator as actor changes nothing', async () => {
    const dora = await insertUser(pool, 'dora.betreuerin', 'educator');
    await assertNoChange(pool, bert,
      () => deactivateAccount(pool, { actorId: dora, targetId: bert, now: NOW, refusal: REFUSAL }),
      'actor_inactive');
  });

  await t.test('last_administrator: an administrator created after the lock is not counted', async () => {
    // Only Anna is active; Bert is deactivated so that she is the last one.
    await pool.query('UPDATE users SET deactivated_at = $2 WHERE id = $1', [bert, NOW]);
    const lateId = randomUUID();
    const hooked = poolWithHookAfterAdministratorLock(pool, async () => {
      await insertUser(pool, 'emil.verwaltung', 'administrator', lateId);
      await startSession(pool, lateId);
    });
    const entriesBefore = await auditEntries(pool);
    const result = await deactivateAccount(hooked, { actorId: anna, targetId: lateId, now: NOW, refusal: REFUSAL });
    assert.equal(result.kind, 'last_administrator');
    const state = await userState(pool, lateId);
    assert.equal(state.deactivated_at, null);
    assert.equal(state.sessions.length, 1);
    assert.deepEqual(await auditEntries(pool), entriesBefore);
  });
});

void test('reactivateAccount: every result kind', async (t) => {
  const database = await createTestDatabase();
  t.after(database.close);
  const { pool } = database;

  const anna = await insertUser(pool, 'anna.verwaltung', 'administrator');
  const bert = await insertUser(pool, 'bert.verwaltung', 'administrator');
  const erik = await insertUser(pool, 'erik.betreuer', 'educator');
  await deactivateAccount(pool, { actorId: anna, targetId: erik, now: NOW, refusal: REFUSAL });

  await t.test('changed: clears the deactivation, keeps the password and writes the role', async () => {
    const entriesBefore = (await auditEntries(pool)).length;
    const result = await reactivateAccount(pool, { actorId: anna, targetId: erik, refusal: REFUSAL });
    assert.deepEqual(result, { kind: 'changed', target: { id: erik, role: 'educator' } });
    const state = await userState(pool, erik);
    assert.equal(state.deactivated_at, null);
    assert.equal(state.password_hash, 'invented-hash');
    assert.equal(state.role, 'educator');
    assert.deepEqual((await auditEntries(pool)).slice(entriesBefore), [{
      action: 'account.reactivated',
      actor_user_id: anna,
      target_user_id: erik,
      details: { role: 'educator' }
    }]);
  });

  await t.test('unchanged: an active account keeps its sessions and gets no entry', async () => {
    await startSession(pool, erik);
    await assertNoChange(pool, erik,
      () => reactivateAccount(pool, { actorId: anna, targetId: erik, refusal: REFUSAL }),
      'unchanged');
  });

  await t.test('not_found: an unknown ID', async () => {
    const before = await auditEntries(pool);
    const result = await reactivateAccount(pool, { actorId: anna, targetId: randomUUID(), refusal: REFUSAL });
    assert.equal(result.kind, 'not_found');
    assert.deepEqual(await auditEntries(pool), before);
  });

  await t.test('own_account: records access.denied and changes nothing', async () => {
    const before = await userState(pool, anna);
    const entriesBefore = (await auditEntries(pool)).length;
    const result = await reactivateAccount(pool, { actorId: anna, targetId: anna, refusal: REFUSAL });
    assert.equal(result.kind, 'own_account');
    assert.deepEqual(await userState(pool, anna), before);
    assert.deepEqual((await auditEntries(pool)).slice(entriesBefore).map((entry) => entry.action), ['access.denied']);
  });

  await t.test('actor_inactive: a deactivated administrator can not reactivate anyone', async () => {
    await deactivateAccount(pool, { actorId: anna, targetId: erik, now: NOW, refusal: REFUSAL });
    await deactivateAccount(pool, { actorId: anna, targetId: bert, now: NOW, refusal: REFUSAL });
    await assertNoChange(pool, erik,
      () => reactivateAccount(pool, { actorId: bert, targetId: erik, refusal: REFUSAL }),
      'actor_inactive');
    // Nor themselves through another path: their own account is refused first.
    const result = await reactivateAccount(pool, { actorId: bert, targetId: bert, refusal: REFUSAL });
    assert.equal(result.kind, 'own_account');
    assert.notEqual((await userState(pool, bert)).deactivated_at, null);
  });
});

void test('changeRole: every result kind', async (t) => {
  const database = await createTestDatabase();
  t.after(database.close);
  const { pool } = database;

  const anna = await insertUser(pool, 'anna.verwaltung', 'administrator');
  const erik = await insertUser(pool, 'erik.betreuer', 'educator');
  const room = await createTestRoom(pool, 1, 'Birke');
  const lina = await createTestResident(pool, { roomId: room.id, username: 'lina.beispiel' });
  const roleRefusal = { method: 'POST', route: '/accounts/:id/role' };

  await t.test('changed: educator to administrator and back, ending the sessions each time', async () => {
    for (const [from, to] of [['educator', 'administrator'], ['administrator', 'educator']] as const) {
      await startSession(pool, erik);
      await startSession(pool, erik);
      const entriesBefore = (await auditEntries(pool)).length;
      const result = await changeRole(pool, { actorId: anna, targetId: erik, role: to, refusal: roleRefusal });
      assert.deepEqual(result, { kind: 'changed', target: { id: erik, role: to } });
      const state = await userState(pool, erik);
      assert.equal(state.role, to);
      assert.deepEqual(state.sessions, []);
      assert.deepEqual((await auditEntries(pool)).slice(entriesBefore), [{
        action: 'account.role_changed',
        actor_user_id: anna,
        target_user_id: erik,
        details: { from, to }
      }]);
    }
  });

  await t.test('unchanged: the same role keeps the sessions and writes no entry', async () => {
    await startSession(pool, erik);
    await assertNoChange(pool, erik,
      () => changeRole(pool, { actorId: anna, targetId: erik, role: 'educator', refusal: roleRefusal }),
      'unchanged');
  });

  await t.test('invalid_role: to resident, from resident, or an unknown role', async () => {
    for (const role of ['resident', 'superuser', '', 'Administrator']) {
      await assertNoChange(pool, erik,
        () => changeRole(pool, { actorId: anna, targetId: erik, role, refusal: roleRefusal }),
        'invalid_role');
    }
    await startSession(pool, lina.userId);
    for (const role of ['educator', 'administrator']) {
      await assertNoChange(pool, lina.userId,
        () => changeRole(pool, { actorId: anna, targetId: lina.userId, role, refusal: roleRefusal }),
        'invalid_role');
    }
  });

  await t.test('target_deactivated: a deactivated account keeps its role', async () => {
    const dora = await insertUser(pool, 'dora.betreuerin', 'educator');
    await pool.query('UPDATE users SET deactivated_at = $2 WHERE id = $1', [dora, NOW]);
    await startSession(pool, dora);
    await assertNoChange(pool, dora,
      () => changeRole(pool, { actorId: anna, targetId: dora, role: 'administrator', refusal: roleRefusal }),
      'target_deactivated');
  });

  await t.test('not_found: an unknown ID', async () => {
    const before = await auditEntries(pool);
    const result = await changeRole(pool, { actorId: anna, targetId: randomUUID(), role: 'educator', refusal: roleRefusal });
    assert.equal(result.kind, 'not_found');
    assert.deepEqual(await auditEntries(pool), before);
  });

  await t.test('own_account: records access.denied and keeps the role', async () => {
    const before = await userState(pool, anna);
    const entriesBefore = (await auditEntries(pool)).length;
    const result = await changeRole(pool, { actorId: anna, targetId: anna, role: 'educator', refusal: roleRefusal });
    assert.equal(result.kind, 'own_account');
    assert.deepEqual(await userState(pool, anna), before);
    assert.deepEqual((await auditEntries(pool)).slice(entriesBefore), [{
      action: 'access.denied',
      actor_user_id: anna,
      target_user_id: anna,
      details: roleRefusal
    }]);
  });

  await t.test('actor_inactive: an educator or a deactivated administrator changes nothing', async () => {
    const carla = await insertUser(pool, 'carla.verwaltung', 'administrator');
    await pool.query('UPDATE users SET deactivated_at = $2 WHERE id = $1', [carla, NOW]);
    for (const actorId of [carla, erik]) {
      await assertNoChange(pool, anna,
        () => changeRole(pool, { actorId, targetId: anna, role: 'educator', refusal: roleRefusal }),
        'actor_inactive');
    }
  });

  await t.test('last_administrator: an administrator created after the lock is not counted', async () => {
    const lateId = randomUUID();
    const hooked = poolWithHookAfterAdministratorLock(pool, async () => {
      await insertUser(pool, 'emil.verwaltung', 'administrator', lateId);
      await startSession(pool, lateId);
    });
    const entriesBefore = await auditEntries(pool);
    const result = await changeRole(hooked, { actorId: anna, targetId: lateId, role: 'educator', refusal: roleRefusal });
    assert.equal(result.kind, 'last_administrator');
    const state = await userState(pool, lateId);
    assert.equal(state.role, 'administrator');
    assert.equal(state.sessions.length, 1);
    assert.deepEqual(await auditEntries(pool), entriesBefore);
  });
});

void test('the only two active administrators deactivating each other leave exactly one', async (t) => {
  const database = await createTestDatabase();
  t.after(database.close);
  const { pool } = database;

  for (let round = 0; round < 5; round += 1) {
    const anna = await insertUser(pool, `anna.runde${round}`, 'administrator');
    const bert = await insertUser(pool, `bert.runde${round}`, 'administrator');
    const results = await Promise.all([
      deactivateAccount(pool, { actorId: anna, targetId: bert, now: NOW, refusal: REFUSAL }),
      deactivateAccount(pool, { actorId: bert, targetId: anna, now: NOW, refusal: REFUSAL })
    ]);
    const kinds = results.map((result) => result.kind);
    assert.equal(kinds.filter((kind) => kind === 'changed').length, 1, kinds.join());
    assert.ok(kinds.every((kind) => ['changed', 'actor_inactive', 'last_administrator'].includes(kind)), kinds.join());
    assert.equal(await activeAdministrators(pool), 1);
    const entries = await pool.query("SELECT 1 FROM audit_log WHERE action = 'account.deactivated'");
    assert.equal(entries.rowCount, round + 1);
    // Leave no active administrator from this round, so the next round has only two.
    await pool.query(
      "UPDATE users SET deactivated_at = $1 WHERE role = 'administrator' AND deactivated_at IS NULL",
      [NOW]
    );
  }
});

void test('the only two active administrators demoting each other leave exactly one', async (t) => {
  const database = await createTestDatabase();
  t.after(database.close);
  const { pool } = database;
  const refusal = { method: 'POST', route: '/accounts/:id/role' };

  for (let round = 0; round < 5; round += 1) {
    const anna = await insertUser(pool, `anna.runde${round}`, 'administrator');
    const bert = await insertUser(pool, `bert.runde${round}`, 'administrator');
    const results = await Promise.all([
      changeRole(pool, { actorId: anna, targetId: bert, role: 'educator', refusal }),
      changeRole(pool, { actorId: bert, targetId: anna, role: 'educator', refusal })
    ]);
    const kinds = results.map((result) => result.kind);
    assert.equal(kinds.filter((kind) => kind === 'changed').length, 1, kinds.join());
    assert.ok(kinds.every((kind) => ['changed', 'actor_inactive', 'last_administrator'].includes(kind)), kinds.join());
    assert.equal(await activeAdministrators(pool), 1);
    const entries = await pool.query("SELECT 1 FROM audit_log WHERE action = 'account.role_changed'");
    assert.equal(entries.rowCount, round + 1);
    await pool.query(
      "UPDATE users SET deactivated_at = $1 WHERE role = 'administrator' AND deactivated_at IS NULL",
      [NOW]
    );
  }
});

void test('an actor deactivated by another transaction gets actor_inactive', async (t) => {
  const database = await createTestDatabase();
  t.after(database.close);
  const { pool } = database;

  const anna = await insertUser(pool, 'anna.verwaltung', 'administrator');
  const bert = await insertUser(pool, 'bert.verwaltung', 'administrator');
  await insertUser(pool, 'carla.verwaltung', 'administrator');
  const erik = await insertUser(pool, 'erik.betreuer', 'educator');
  await startSession(pool, erik);

  const calls: [string, () => Promise<AccountChangeResult>][] = [
    ['deactivateAccount', () => deactivateAccount(pool, { actorId: bert, targetId: erik, now: NOW, refusal: REFUSAL })],
    ['changeRole', () => changeRole(pool, { actorId: bert, targetId: erik, role: 'administrator', refusal: REFUSAL })],
    ['reactivateAccount', () => reactivateAccount(pool, { actorId: bert, targetId: erik, refusal: REFUSAL })]
  ];

  for (const [name, call] of calls) {
    await pool.query('UPDATE users SET deactivated_at = NULL WHERE id = $1', [bert]);
    const entriesBefore = await auditEntries(pool);
    const erikBefore = await userState(pool, erik);

    const other = await pool.connect();
    let pending: Promise<AccountChangeResult> | undefined;
    try {
      await other.query('BEGIN');
      const pid = (await other.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]?.pid;
      // Another request deactivates Bert and has not committed yet.
      await other.query('UPDATE users SET deactivated_at = $2 WHERE id = $1', [bert, NOW]);
      pending = call();

      // Wait until the change is blocked on the other transaction's lock.
      for (let waited = 0; ; waited += 1) {
        const blocked = await pool.query(
          'SELECT 1 FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid))',
          [pid]
        );
        if (blocked.rowCount === 1) break;
        assert.ok(waited < 500, `${name} never waited for the lock`);
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      await other.query('COMMIT');
    } catch (error) {
      await other.query('ROLLBACK');
      await pending;
      throw error;
    } finally {
      other.release();
    }

    const result = await pending;
    assert.equal(result.kind, 'actor_inactive', name);
    assert.deepEqual(await userState(pool, erik), erikBefore, name);
    assert.deepEqual(await auditEntries(pool), entriesBefore, name);
    assert.equal((await userState(pool, anna)).deactivated_at, null);
  }
});
