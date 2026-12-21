import { createHash } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { Queryable } from '../db/pool.ts';

export const REFUSAL_WINDOW_MINUTES = 15;

export type AuditAction =
  | 'account.bootstrapped'
  | 'account.created'
  | 'password.reset'
  | 'password.changed'
  | 'password.change_failed'
  | 'password.rate_limited'
  | 'login.succeeded'
  | 'login.failed'
  | 'login.rate_limited'
  | 'logout'
  | 'access.denied'
  | 'room.created'
  | 'resident.created'
  | 'resident.moved'
  | 'attendance.corrected'
  | 'presence.reported_after_reset'
  | 'presence.rate_limited'
  | 'account.deactivated'
  | 'account.reactivated'
  | 'account.role_changed'
  | 'room.updated'
  | 'resident.renamed'
  | 'absence.excused'
  | 'absence.cancelled'
  | 'absence.ended'
  | 'history.viewed'
  | 'retention.purged'
  | 'account.exported'
  | 'account.erased';

export interface AuditEntry {
  action: AuditAction;
  actorUserId?: string | null;
  actorLabel?: 'cli:create-admin' | 'cli:recover-admin' | 'cli:retention' | null;
  targetUserId?: string | null;
  details?: Record<string, string | number | boolean>;
}

export async function recordAudit(db: Queryable, entry: AuditEntry): Promise<void> {
  await db.query(
    `INSERT INTO audit_log
      (action, actor_user_id, actor_label, target_user_id, details)
     VALUES ($1, $2, $3, $4, $5)`,
    [
      entry.action,
      entry.actorUserId ?? null,
      entry.actorLabel ?? null,
      entry.targetUserId ?? null,
      entry.details ?? {}
    ]
  );
}

/**
 * Records a refusal unless the same one was recorded in the last 15 minutes.
 * Entries can't be deleted, so repeated requests must not be able to fill the
 * log. Needs a transaction.
 */
export async function recordRefusal(client: PoolClient, entry: AuditEntry): Promise<void> {
  const values = [entry.action, entry.actorUserId ?? null, entry.targetUserId ?? null, entry.details ?? {}];
  const key = createHash('sha256').update(JSON.stringify(values), 'utf8').digest();
  await client.query('SELECT pg_advisory_xact_lock($1::bigint)', [key.readBigInt64BE().toString()]);
  const recent = await client.query(
    `SELECT 1 FROM audit_log
     WHERE action = $1 AND actor_user_id IS NOT DISTINCT FROM $2::uuid
       AND target_user_id IS NOT DISTINCT FROM $3::uuid AND details = $4::jsonb
       AND occurred_at > now() - ($5 * interval '1 minute')
     LIMIT 1`,
    [...values, REFUSAL_WINDOW_MINUTES]
  );
  if (recent.rowCount === 0) await recordAudit(client, entry);
}
