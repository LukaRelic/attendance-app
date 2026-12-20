import type { Queryable } from '../db/pool.ts';

export type AuditAction =
  | 'account.bootstrapped'
  | 'account.created'
  | 'password.reset'
  | 'password.changed'
  | 'login.succeeded'
  | 'login.failed'
  | 'login.rate_limited'
  | 'logout'
  | 'access.denied';

export interface AuditEntry {
  action: AuditAction;
  actorUserId?: string | null;
  actorLabel?: 'cli:create-admin' | null;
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
