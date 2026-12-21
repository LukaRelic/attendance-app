import { createPool } from '../db/pool.ts';
import { migrate, MissingRolesError, WrongMigrationUserError } from '../db/migrate.ts';
import { t } from '../i18n/index.ts';

/** Never includes the error itself, which can hold connection details. */
export function migrationFailureMessage(error: unknown): string {
  if (error instanceof MissingRolesError) {
    return t('cli.migrate.missing_roles', { roles: error.missing.join(', ') });
  }
  if (error instanceof WrongMigrationUserError) {
    return t('cli.migrate.wrong_user', { role: error.expected });
  }
  return 'Database migration failed';
}

if (import.meta.main) {
  const databaseUrl = process.env.MIGRATION_DATABASE_URL;

  if (!databaseUrl) {
    process.stderr.write('MIGRATION_DATABASE_URL is required\n');
    process.exitCode = 1;
  } else {
    const pool = createPool(databaseUrl);
    try {
      const applied = await migrate(pool);
      process.stdout.write(
        applied.length > 0
          ? `Applied migrations: ${applied.join(', ')}\n`
          : 'No migrations to apply\n'
      );
    } catch (error) {
      process.stderr.write(`${migrationFailureMessage(error)}\n`);
      process.exitCode = 1;
    } finally {
      await pool.end();
    }
  }
}
