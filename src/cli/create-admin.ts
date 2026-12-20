import type { Pool } from 'pg';
import {
  anyAdministratorExists,
  createAccount
} from '../accounts/repository.ts';
import { isValidUsername, normalizeUsername } from '../accounts/username.ts';
import { recordAudit } from '../audit/audit.ts';
import { withTransaction } from '../db/pool.ts';
import { t } from '../i18n/index.ts';
import { runAccountCommand } from './account-command.ts';

const BOOTSTRAP_LOCK_ID = 4711;

export async function bootstrapAdministrator(
  pool: Pool,
  username: string
): Promise<
  | { ok: true; temporaryPassword: string }
  | { ok: false; reason: 'administrator_exists' | 'invalid_username' }
> {
  const normalizedUsername = normalizeUsername(username);
  if (!isValidUsername(normalizedUsername)) {
    return { ok: false, reason: 'invalid_username' };
  }

  return withTransaction(pool, async (client) => {
    await client.query('SELECT pg_advisory_xact_lock($1)', [BOOTSTRAP_LOCK_ID]);
    if (await anyAdministratorExists(client)) {
      return { ok: false, reason: 'administrator_exists' };
    }

    const { account, temporaryPassword } = await createAccount(client, {
      username: normalizedUsername,
      role: 'administrator'
    });
    await recordAudit(client, {
      action: 'account.bootstrapped',
      actorLabel: 'cli:create-admin',
      targetUserId: account.id
    });
    return { ok: true, temporaryPassword };
  });
}

if (import.meta.main) {
  await runAccountCommand({
    usage: t('cli.usage'),
    run: async (pool, username) => {
      const result = await bootstrapAdministrator(pool, username);
      return result.ok
        ? { ok: true, message: t('cli.created', { password: result.temporaryPassword }) }
        : { ok: false, message: t('cli.administrator_exists') };
    }
  });
}
