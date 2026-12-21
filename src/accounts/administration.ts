import type { Pool, PoolClient } from 'pg';
import { recordAudit, recordRefusal } from '../audit/audit.ts';
import { deleteUserSessions } from '../auth/sessions.ts';
import { withTransaction } from '../db/pool.ts';
import type { Role } from './repository.ts';

export type AccountChangeResult =
  | { kind: 'changed'; target: { id: string; role: Role } }
  | { kind: 'unchanged' }
  | { kind: 'not_found' }
  | { kind: 'own_account' }
  | { kind: 'actor_inactive' }
  | { kind: 'target_deactivated' }
  | { kind: 'invalid_role' }
  | { kind: 'last_administrator' };

/** The request's method and route pattern, for the access.denied entry. */
export interface RefusalContext {
  method: string;
  route: string;
}

interface LockedTarget {
  id: string;
  role: Role;
  deactivatedAt: Date | null;
}

interface Locked {
  /** IDs of every active administrator, locked in a fixed order. */
  activeAdministrators: string[];
  target: LockedTarget;
}

type Prepared = { kind: 'locked'; locked: Locked } | Exclude<AccountChangeResult, { kind: 'changed' }>;

const STAFF_ROLES: readonly Role[] = ['educator', 'administrator'];

/**
 * Steps 1 to 4 of design section 4, shared by all three changes. Every account
 * change locks the active administrators first and in the same order, so two
 * changes run one after the other and can't deadlock.
 */
async function prepare(
  client: PoolClient,
  input: { actorId: string; targetId: string; refusal: RefusalContext }
): Promise<Prepared> {
  if (input.targetId === input.actorId) {
    await recordRefusal(client, {
      action: 'access.denied',
      actorUserId: input.actorId,
      targetUserId: input.targetId,
      details: { method: input.refusal.method, route: input.refusal.route }
    });
    return { kind: 'own_account' };
  }

  const administrators = await client.query<{ id: string }>(
    `SELECT id FROM users
     WHERE role = 'administrator' AND deactivated_at IS NULL
     ORDER BY id FOR UPDATE`
  );
  const activeAdministrators = administrators.rows.map((row) => row.id);
  if (!activeAdministrators.includes(input.actorId)) return { kind: 'actor_inactive' };

  const target = await client.query<{ id: string; role: Role; deactivated_at: Date | null; erased_at: Date | null }>(
    'SELECT id, role, deactivated_at, erased_at FROM users WHERE id = $1 FOR UPDATE',
    [input.targetId]
  );
  const row = target.rows[0];
  // An erased staff placeholder keeps deactivated_at, but it is gone for every
  // change, so an erasure that wins the administrator lock is never undone.
  if (!row || row.erased_at !== null) return { kind: 'not_found' };

  return {
    kind: 'locked',
    locked: {
      activeAdministrators,
      target: { id: row.id, role: row.role, deactivatedAt: row.deactivated_at }
    }
  };
}

function isLastActiveAdministrator(locked: Locked): boolean {
  const { target, activeAdministrators } = locked;
  return (
    target.role === 'administrator' &&
    target.deactivatedAt === null &&
    activeAdministrators.length <= 1
  );
}

export function deactivateAccount(
  pool: Pool,
  input: { actorId: string; targetId: string; now: Date; refusal: RefusalContext }
): Promise<AccountChangeResult> {
  return withTransaction(pool, async (client) => {
    const prepared = await prepare(client, input);
    if (prepared.kind !== 'locked') return prepared;
    const { locked } = prepared;
    const { target } = locked;

    if (target.deactivatedAt !== null) return { kind: 'unchanged' };
    if (isLastActiveAdministrator(locked)) return { kind: 'last_administrator' };

    await client.query(
      'UPDATE users SET deactivated_at = $2, updated_at = now() WHERE id = $1',
      [target.id, input.now]
    );
    await deleteUserSessions(client, target.id);
    await recordAudit(client, {
      action: 'account.deactivated',
      actorUserId: input.actorId,
      targetUserId: target.id,
      details: { role: target.role }
    });
    return { kind: 'changed', target: { id: target.id, role: target.role } };
  });
}

export function reactivateAccount(
  pool: Pool,
  input: { actorId: string; targetId: string; refusal: RefusalContext }
): Promise<AccountChangeResult> {
  return withTransaction(pool, async (client) => {
    const prepared = await prepare(client, input);
    if (prepared.kind !== 'locked') return prepared;
    const { target } = prepared.locked;

    if (target.deactivatedAt === null) return { kind: 'unchanged' };

    // Nothing else changes: the password and its state stay as they were.
    await client.query(
      'UPDATE users SET deactivated_at = NULL, updated_at = now() WHERE id = $1',
      [target.id]
    );
    await recordAudit(client, {
      action: 'account.reactivated',
      actorUserId: input.actorId,
      targetUserId: target.id,
      details: { role: target.role }
    });
    return { kind: 'changed', target: { id: target.id, role: target.role } };
  });
}

export function changeRole(
  pool: Pool,
  input: { actorId: string; targetId: string; role: string; refusal: RefusalContext }
): Promise<AccountChangeResult> {
  return withTransaction(pool, async (client) => {
    const prepared = await prepare(client, input);
    if (prepared.kind !== 'locked') return prepared;
    const { locked } = prepared;
    const { target } = locked;

    const role = STAFF_ROLES.find((candidate) => candidate === input.role);
    if (!role || !STAFF_ROLES.includes(target.role)) return { kind: 'invalid_role' };
    if (target.deactivatedAt !== null) return { kind: 'target_deactivated' };
    if (role === target.role) return { kind: 'unchanged' };
    if (isLastActiveAdministrator(locked)) return { kind: 'last_administrator' };

    await client.query(
      'UPDATE users SET role = $2, updated_at = now() WHERE id = $1',
      [target.id, role]
    );
    await deleteUserSessions(client, target.id);
    await recordAudit(client, {
      action: 'account.role_changed',
      actorUserId: input.actorId,
      targetUserId: target.id,
      details: { from: target.role, to: role }
    });
    return { kind: 'changed', target: { id: target.id, role } };
  });
}
