import type { Pool } from 'pg';
import { findAccountByUsername, issueTemporaryPassword } from '../accounts/repository.ts';
import { recordAudit } from '../audit/audit.ts';
import { clearUsernameFailures } from '../auth/rate-limit.ts';
import { withTransaction } from '../db/pool.ts';
import { t } from '../i18n/index.ts';
import { runAccountCommand } from './account-command.ts';

/** Gives an administrator a new temporary password when nobody can log in to do it. */
export async function recoverAdministrator(
  pool: Pool,
  username: string
): Promise<{ ok: true; temporaryPassword: string } | { ok: false; reason: 'not_an_administrator' | 'deactivated' }> {
  return withTransaction(pool, async (client) => {
    const account = await findAccountByUsername(client, username);
    if (account?.role !== 'administrator') return { ok: false, reason: 'not_an_administrator' };
    // Locked, so that a deactivation committed in the meantime is seen.
    const current = await client.query<{ deactivated_at: Date | null }>(
      'SELECT deactivated_at FROM users WHERE id = $1 FOR UPDATE',
      [account.id]
    );
    if (current.rows[0]?.deactivated_at !== null) return { ok: false, reason: 'deactivated' };
    const temporaryPassword = await issueTemporaryPassword(client, account.id);
    await clearUsernameFailures(client, account.username);
    await recordAudit(client, {
      action: 'password.reset',
      actorLabel: 'cli:recover-admin',
      targetUserId: account.id,
      details: { targetRole: account.role }
    });
    return { ok: true, temporaryPassword };
  });
}

if (import.meta.main) {
  await runAccountCommand({
    usage: t('cli.usage_recover'),
    run: async (pool, username) => {
      const result = await recoverAdministrator(pool, username);
      if (result.ok) return { ok: true, message: t('cli.recovered', { password: result.temporaryPassword }) };
      return {
        ok: false,
        message: result.reason === 'deactivated' ? t('cli.administrator_deactivated') : t('cli.not_an_administrator')
      };
    }
  });
}
