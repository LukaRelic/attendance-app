import { randomBytes } from 'node:crypto';
import { Pool } from 'pg';
import type { PoolClient } from 'pg';
import { createPool, withTransaction } from '../../src/db/pool.ts';
import { migrate } from '../../src/db/migrate.ts';
import { DATABASE_ROLES } from '../../src/db/rights.ts';
import { ensureDatabaseRoles } from '../../src/db/roles.ts';

export interface TestDatabase {
  /** attendance_app, like the running application. */
  pool: Pool;
  /** CI's superuser on the test schema. Only for setting up what no role may do. */
  superPool: Pool;
  /** attendance_retention. */
  retentionPool: Pool;
  schema: string;
  /** For child processes: app and retention connection strings. */
  connectionString: string;
  retentionConnectionString: string;
  close: () => Promise<void>;
}

export function requireSuperuserUrl(): string {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error('DATABASE_URL is required for database tests');
  return databaseUrl;
}

/** `-c search_path=<schema> -c role=<role>`. SET ROLE works because the session user is a superuser. */
export function roleOptions(schema: string, role: string): string {
  return `-c search_path=${schema} -c role=${role}`;
}

/** The superuser URL with the options of `roleOptions`, for child processes. */
export function roleConnectionString(databaseUrl: string, schema: string, role: string): string {
  const url = new URL(databaseUrl);
  url.searchParams.set('options', roleOptions(schema, role));
  return url.toString();
}

export function createRolePool(databaseUrl: string, schema: string, role: string): Pool {
  const pool = new Pool({ connectionString: databaseUrl, options: roleOptions(schema, role) });
  pool.on('error', () => {});
  return pool;
}

/** Creates the four roles once in the cluster, without login or password. */
export async function ensureTestRoles(superPool: Pool): Promise<void> {
  await withTransaction(superPool, (client) => ensureDatabaseRoles(client, { passwords: false }));
}

/** Runs fn on one superPool client after SET ROLE role, then RESET ROLE. */
export async function withRole<T>(
  superPool: Pool,
  role: string,
  fn: (client: PoolClient) => Promise<T>
): Promise<T> {
  const client = await superPool.connect();
  let broken = false;
  try {
    await client.query(`SET ROLE ${client.escapeIdentifier(role)}`);
    return await fn(client);
  } finally {
    try {
      await client.query('RESET ROLE');
    } catch {
      broken = true;
    }
    client.release(broken);
  }
}

export function createTestDatabase(): Promise<TestDatabase> {
  return createIsolatedDatabase(requireSuperuserUrl());
}

async function createIsolatedDatabase(databaseUrl: string): Promise<TestDatabase> {
  const schema = `t_${randomBytes(8).toString('hex')}`;
  const adminPool = createPool(databaseUrl);
  const pools: Pool[] = [];
  const dropSchema = async () => {
    await Promise.all(pools.map((pool) => pool.end()));
    try {
      await adminPool.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    } finally {
      await adminPool.end();
    }
  };

  let pool: Pool;
  let superPool: Pool;
  let retentionPool: Pool;
  try {
    await ensureTestRoles(adminPool);
    await adminPool.query(`CREATE SCHEMA "${schema}" AUTHORIZATION ${DATABASE_ROLES.owner}`);
    const ownerPool = createRolePool(databaseUrl, schema, DATABASE_ROLES.owner);
    try {
      await migrate(ownerPool);
    } finally {
      await ownerPool.end();
    }
    pool = createRolePool(databaseUrl, schema, DATABASE_ROLES.app);
    pools.push(pool);
    retentionPool = createRolePool(databaseUrl, schema, DATABASE_ROLES.retention);
    pools.push(retentionPool);
    superPool = new Pool({ connectionString: databaseUrl, options: `-c search_path=${schema}` });
    superPool.on('error', () => {});
    pools.push(superPool);
  } catch (error) {
    await dropSchema();
    throw error;
  }

  let closed = false;
  return {
    pool,
    superPool,
    retentionPool,
    schema,
    connectionString: roleConnectionString(databaseUrl, schema, DATABASE_ROLES.app),
    retentionConnectionString: roleConnectionString(databaseUrl, schema, DATABASE_ROLES.retention),
    close: async () => {
      if (closed) return;
      closed = true;
      await dropSchema();
    }
  };
}
