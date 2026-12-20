import type { Pool } from 'pg';
import {
  anyAdministratorExists,
  createAccount
} from '../accounts/repository.ts';
import { isValidUsername, normalizeUsername } from '../accounts/username.ts';
import { recordAudit } from '../audit/audit.ts';
import { createPool, withTransaction } from '../db/pool.ts';
import { t } from '../i18n/index.ts';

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

function isPostgresErrorCode(error: unknown): error is { code: string } {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    typeof error.code === 'string' &&
    /^[0-9A-Z]{5}$/.test(error.code)
  );
}

async function runCli(): Promise<void> {
  const args = process.argv.slice(2);
  if (args.length !== 1) {
    process.stderr.write(`${t('cli.usage')}\n`);
    process.exitCode = 2;
    return;
  }

  const username = normalizeUsername(args[0] ?? '');
  if (!isValidUsername(username)) {
    process.stderr.write(`${t('cli.invalid_username')}\n`);
    process.exitCode = 2;
    return;
  }

  if (process.stdout.isTTY !== true) {
    process.stderr.write(`${t('cli.interactive_only')}\n`);
    process.exitCode = 1;
    return;
  }

  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    process.stderr.write(`${t('cli.database_url_required')}\n`);
    process.exitCode = 1;
    return;
  }

  let pool: Pool | undefined;
  try {
    pool = createPool(databaseUrl);
    const result = await bootstrapAdministrator(pool, username);
    if (!result.ok) {
      process.stderr.write(`${t('cli.administrator_exists')}\n`);
      process.exitCode = 1;
      return;
    }
    process.stdout.write(`${t('cli.created', { password: result.temporaryPassword })}\n`);
  } catch (error) {
    process.stderr.write(
      `${isPostgresErrorCode(error)
        ? t('cli.database_error_code', { code: error.code })
        : t('cli.database_error')}\n`
    );
    process.exitCode = 1;
  } finally {
    try {
      await pool?.end();
    } catch (error) {
      process.stderr.write(
        `${isPostgresErrorCode(error)
          ? t('cli.database_error_code', { code: error.code })
          : t('cli.database_error')}\n`
      );
      process.exitCode = 1;
    }
  }
}

if (import.meta.main) {
  await runCli();
}
