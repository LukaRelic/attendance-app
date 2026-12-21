import type { Pool } from 'pg';
import { isValidUsername, normalizeUsername } from '../accounts/username.ts';
import { createPool } from '../db/pool.ts';
import { t } from '../i18n/index.ts';

interface Command {
  usage: string;
  /** Returns the message for the terminal. */
  run: (pool: Pool, username: string) => Promise<{ ok: boolean; message: string }>;
}

export function postgresErrorCode(error: unknown): string | undefined {
  const code = typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined;
  return typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code) ? code : undefined;
}

/** Runs a command that prints a temporary password, so only in a person's terminal. */
export async function runAccountCommand(command: Command): Promise<void> {
  const fail = (message: string, exitCode: number) => {
    process.stderr.write(`${message}\n`);
    process.exitCode = exitCode;
  };
  // Never prints the error itself, which can hold the connection string.
  const failWith = (error: unknown) => {
    const code = postgresErrorCode(error);
    fail(code ? t('cli.database_error_code', { code }) : t('cli.database_error'), 1);
  };

  const args = process.argv.slice(2);
  if (args.length !== 1) return fail(command.usage, 2);
  const username = normalizeUsername(args[0] ?? '');
  if (!isValidUsername(username)) return fail(t('cli.invalid_username'), 2);
  if (process.stdout.isTTY !== true) return fail(t('cli.interactive_only'), 1);
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) return fail(t('cli.database_url_required'), 1);

  let pool: Pool | undefined;
  try {
    pool = createPool(databaseUrl);
    const { ok, message } = await command.run(pool, username);
    if (ok) process.stdout.write(`${message}\n`);
    else fail(message, 1);
  } catch (error) {
    failWith(error);
  } finally {
    await pool?.end().catch(failWith);
  }
}
