import assert from 'node:assert/strict';
import test from 'node:test';
import type { AuditAction } from '../../src/audit/audit.ts';
import { recordAudit } from '../../src/audit/audit.ts';
import { withTransaction } from '../../src/db/pool.ts';
import { createTestDatabase } from '../helpers/db.ts';

void test('recordAudit persists the actor, action, target, and details', async (context) => {
  const database = await createTestDatabase();
  context.after(database.close);

  const actorId = '00000000-0000-4000-8000-000000000001';
  const targetId = '00000000-0000-4000-8000-000000000002';
  const details = { role: 'resident', source: 'account form' };
  await recordAudit(database.pool, {
    action: 'account.created',
    actorUserId: actorId,
    targetUserId: targetId,
    details
  });

  const result = await database.pool.query<{
    action: string;
    actor_user_id: string;
    target_user_id: string;
    details: Record<string, string>;
  }>('SELECT action, actor_user_id, target_user_id, details FROM audit_log');
  assert.deepEqual(result.rows[0], {
    action: 'account.created',
    actor_user_id: actorId,
    target_user_id: targetId,
    details
  });

  await recordAudit(database.pool, {
    action: 'account.bootstrapped',
    actorLabel: 'cli:create-admin',
    targetUserId: targetId,
    details: { method: 'cli' }
  });
  const labeled = await database.pool.query<{ actor_label: string; details: Record<string, string> }>(
    'SELECT actor_label, details FROM audit_log WHERE action = $1',
    ['account.bootstrapped']
  );
  assert.deepEqual(labeled.rows[0], {
    actor_label: 'cli:create-admin',
    details: { method: 'cli' }
  });
});

void test('recordAudit participates in a caller transaction', async (context) => {
  const database = await createTestDatabase();
  context.after(database.close);

  await assert.rejects(
    withTransaction(database.pool, async (client) => {
      await recordAudit(client, { action: 'password.reset' });
      throw new Error('rollback the audit entry');
    }),
    /rollback the audit entry/
  );
  const result = await database.pool.query(
    "SELECT id FROM audit_log WHERE action = 'password.reset'"
  );
  assert.equal(result.rowCount, 0);
});

void test('recordAudit rejects actions outside the database allowlist', async (context) => {
  const database = await createTestDatabase();
  context.after(database.close);

  await assert.rejects(
    recordAudit(database.pool, { action: 'unknown.action' as AuditAction })
  );
});

void test('recordAudit persists each stage 3 action and still rejects unknown ones', async (context) => {
  const database = await createTestDatabase();
  context.after(database.close);

  const actions: AuditAction[] = ['presence.reported_after_reset', 'presence.rate_limited'];
  for (const action of actions) {
    await recordAudit(database.pool, { action });
  }
  const result = await database.pool.query<{ action: string }>(
    'SELECT action FROM audit_log ORDER BY id'
  );
  assert.deepEqual(result.rows.map((row) => row.action), actions);
  await assert.rejects(
    recordAudit(database.pool, { action: 'presence.reported' as AuditAction })
  );
});

void test('recordAudit persists each administration history action', async (context) => {
  const database = await createTestDatabase();
  context.after(database.close);

  const actions: AuditAction[] = [
    'account.deactivated',
    'account.reactivated',
    'account.role_changed',
    'room.updated',
    'resident.renamed',
    'absence.excused',
    'absence.cancelled',
    'absence.ended',
    'history.viewed'
  ];
  for (const action of actions) {
    await recordAudit(database.pool, { action });
  }
  const result = await database.pool.query<{ action: string }>(
    'SELECT action FROM audit_log ORDER BY id'
  );
  assert.deepEqual(result.rows.map((row) => row.action), actions);
  await assert.rejects(
    recordAudit(database.pool, { action: 'account.deactivatedx' as AuditAction })
  );
});

void test('recordAudit persists each stage 2 action', async (context) => {
  const database = await createTestDatabase();
  context.after(database.close);

  const actions: AuditAction[] = [
    'room.created',
    'resident.created',
    'resident.moved',
    'attendance.corrected'
  ];
  for (const action of actions) {
    await recordAudit(database.pool, { action });
  }
  const result = await database.pool.query<{ action: string }>(
    'SELECT action FROM audit_log ORDER BY id'
  );
  assert.deepEqual(result.rows.map((row) => row.action), actions);
});
