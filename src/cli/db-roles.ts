import type { Pool } from 'pg';
import { createPool, withTransaction } from '../db/pool.ts';
import { DATABASE_ROLES } from '../db/rights.ts';
import { ensureDatabaseRoles } from '../db/roles.ts';
import { t } from '../i18n/index.ts';
import { postgresErrorCode } from './account-command.ts';

function isPostgresUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'postgres:' || url.protocol === 'postgresql:';
  } catch {
    return false;
  }
}

/**
 * Creates the roles and hands the database's public schema to the owner, so its
 * migrations can grant on it. Never prints the URL, also not in errors.
 */
async function main(): Promise<void> {
  const fail = (message: string) => {
    process.stderr.write(`${message}\n`);
    process.exitCode = 1;
  };
  const args = process.argv.slice(2);
  const adminUrl = args[0];
  if (args.length !== 1 || adminUrl === undefined || !isPostgresUrl(adminUrl)) {
    return fail(t('cli.db_roles.usage'));
  }

  let pool: Pool | undefined;
  try {
    pool = createPool(adminUrl);
    const { created, passwords } = await withTransaction(pool, async (client) => {
      const result = await ensureDatabaseRoles(client, { passwords: true });
      await client.query(
        `ALTER SCHEMA public OWNER TO ${client.escapeIdentifier(DATABASE_ROLES.owner)}`
      );
      await client.query('REVOKE CREATE ON SCHEMA public FROM PUBLIC');
      return result;
    });
    for (const role of Object.values(DATABASE_ROLES)) {
      const password = passwords[role];
      const line = !created.includes(role)
        ? t('cli.db_roles.exists', { role })
        : password === undefined
          ? t('cli.db_roles.created_nologin', { role })
          : t('cli.db_roles.created', { role, password });
      process.stdout.write(`${line}\n`);
    }
  } catch (error) {
    const code = postgresErrorCode(error);
    fail(code ? t('cli.database_error_code', { code }) : t('cli.database_error'));
  } finally {
    await pool?.end().catch(() => fail(t('cli.database_error')));
  }
}

if (import.meta.main) await main();
