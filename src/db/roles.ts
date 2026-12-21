import { randomBytes } from 'node:crypto';
import type { PoolClient } from 'pg';
import { DATABASE_ROLES } from './rights.ts';
import type { DatabaseRoleNames } from './rights.ts';

/** Serialises role creation, so parallel test files don't race. Advisory locks hold per database. */
export const DATABASE_ROLES_LOCK = 4_200_401;

const ROLE_ORDER = ['owner', 'app', 'retention', 'purger'] as const;

/**
 * Creates the missing roles under pg_advisory_xact_lock(4_200_401). Call it inside a
 * transaction: it opens a savepoint first, which fails outside one. Existing roles are
 * left unchanged. With passwords: true, new login roles get LOGIN and a random password;
 * otherwise every new role is NOLOGIN. The purger never logs in. Always runs
 * GRANT <purger> TO <owner>.
 */
export async function ensureDatabaseRoles(
  client: PoolClient,
  options: { passwords: boolean; names?: DatabaseRoleNames }
): Promise<{ created: string[]; passwords: Record<string, string> }> {
  const names = options.names ?? DATABASE_ROLES;
  await client.query('SAVEPOINT ensure_database_roles');
  await client.query('SELECT pg_advisory_xact_lock($1)', [DATABASE_ROLES_LOCK]);

  const existing = await client.query<{ rolname: string }>(
    'SELECT rolname FROM pg_roles WHERE rolname = ANY($1::text[])',
    [ROLE_ORDER.map((key) => names[key])]
  );
  const existingNames = new Set(existing.rows.map((row) => row.rolname));
  const created: string[] = [];
  const passwords: Record<string, string> = {};

  for (const key of ROLE_ORDER) {
    const name = names[key];
    if (existingNames.has(name)) continue;
    const login = options.passwords && key !== 'purger';
    const password = login ? randomBytes(24).toString('base64url') : undefined;
    // Role statements take no parameters. Names come from DATABASE_ROLES or a test.
    await client.query(
      `CREATE ROLE ${client.escapeIdentifier(name)} ${login ? 'LOGIN' : 'NOLOGIN'}
       NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS` +
      (password === undefined ? '' : ` PASSWORD ${client.escapeLiteral(password)}`)
    );
    created.push(name);
    if (password !== undefined) passwords[name] = password;
  }

  await client.query(
    `GRANT ${client.escapeIdentifier(names.purger)} TO ${client.escapeIdentifier(names.owner)}`
  );
  await client.query('RELEASE SAVEPOINT ensure_database_roles');
  return { created, passwords };
}

/**
 * Makes the owner role own the database's public schema, so its migrations can
 * grant on it, and stops everyone else from creating objects there. Call it
 * inside a transaction.
 *
 * Only a role that may SET ROLE to the new owner can hand a schema over. A
 * hosted database's administrator is often no superuser and lacks that right
 * even for roles it created, so it is given for the hand-over and taken back.
 */
export async function handOverPublicSchema(
  client: PoolClient,
  names: DatabaseRoleNames = DATABASE_ROLES
): Promise<void> {
  const owner = client.escapeIdentifier(names.owner);
  const allowed = await client.query<{ allowed: boolean }>(
    "SELECT pg_has_role(current_user, $1, 'SET') AS allowed",
    [names.owner]
  );
  const grantNeeded = allowed.rows[0]?.allowed !== true;
  if (grantNeeded) await client.query(`GRANT ${owner} TO CURRENT_USER WITH INHERIT TRUE, SET TRUE`);
  await client.query(`ALTER SCHEMA public OWNER TO ${owner}`);
  await client.query('REVOKE CREATE ON SCHEMA public FROM PUBLIC');
  if (grantNeeded) await client.query(`REVOKE ${owner} FROM CURRENT_USER`);
}
