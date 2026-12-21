import { readFile, readdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import type { Pool } from 'pg';
import { withTransaction } from './pool.ts';
import { DATABASE_ROLES } from './rights.ts';
import type { DatabaseRoleNames } from './rights.ts';

const migrationsDirectory = fileURLToPath(new URL('../../migrations/', import.meta.url));

export class MissingRolesError extends Error {
  readonly missing: string[];
  constructor(missing: string[]) {
    super(`Missing database roles: ${missing.join(', ')}`);
    this.name = 'MissingRolesError';
    this.missing = missing;
  }
}

export class WrongMigrationUserError extends Error {
  readonly expected: string;
  constructor(expected: string) {
    super(`Migrations must run as ${expected}`);
    this.name = 'WrongMigrationUserError';
    this.expected = expected;
  }
}

/** Stops before anything is created when a role is missing or the user isn't the owner. */
async function checkRoles(pool: Pool, roles: DatabaseRoleNames): Promise<void> {
  const wanted = [roles.owner, roles.app, roles.retention, roles.purger];
  const result = await pool.query<{ rolname: string }>(
    'SELECT rolname FROM pg_roles WHERE rolname = ANY($1::text[])',
    [wanted]
  );
  const present = new Set(result.rows.map((row) => row.rolname));
  const missing = wanted.filter((name) => !present.has(name));
  if (missing.length > 0) throw new MissingRolesError(missing);

  const user = await pool.query<{ name: string }>('SELECT current_user AS name');
  if (user.rows[0]?.name !== roles.owner) throw new WrongMigrationUserError(roles.owner);
}

/** `options.roles` exists for tests only. */
export async function migrate(
  pool: Pool,
  options: { roles?: DatabaseRoleNames } = {}
): Promise<string[]> {
  await checkRoles(pool, options.roles ?? DATABASE_ROLES);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version text PRIMARY KEY,
      applied_at timestamptz NOT NULL DEFAULT now()
    )
  `);

  const rows = await pool.query<{ version: string }>(
    'SELECT version FROM schema_migrations'
  );
  const appliedVersions = new Set(rows.rows.map((row) => row.version));
  const files = (await readdir(migrationsDirectory))
    .filter((file) => file.endsWith('.sql'))
    .sort();
  const applied: string[] = [];

  for (const file of files) {
    const version = file.slice(0, -4);
    if (appliedVersions.has(version)) continue;

    const sql = await readFile(new URL(`../../migrations/${file}`, import.meta.url), 'utf8');
    await withTransaction(pool, async (client) => {
      await client.query(sql);
      await client.query('INSERT INTO schema_migrations (version) VALUES ($1)', [version]);
    });
    applied.push(version);
  }

  return applied;
}
