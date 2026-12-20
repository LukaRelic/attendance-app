import { randomBytes } from 'node:crypto';
import { Pool } from 'pg';
import { createPool } from '../../src/db/pool.ts';
import { migrate } from '../../src/db/migrate.ts';

export interface TestDatabase {
  pool: ReturnType<typeof createPool>;
  connectionString: string;
  close: () => Promise<void>;
}

export function createTestDatabase(): Promise<TestDatabase> {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error('DATABASE_URL is required for database tests');

  return createIsolatedDatabase(databaseUrl);
}

async function createIsolatedDatabase(databaseUrl: string): Promise<TestDatabase> {
  const schema = `t_${randomBytes(8).toString('hex')}`;
  const adminPool = createPool(databaseUrl);
  const scopedUrl = new URL(databaseUrl);
  scopedUrl.searchParams.set('options', `-c search_path=${schema}`);
  let pool: ReturnType<typeof createPool> | undefined;

  try {
    await adminPool.query(`CREATE SCHEMA "${schema}"`);
    pool = new Pool({
      connectionString: databaseUrl,
      options: `-c search_path=${schema}`
    });
    await migrate(pool);
  } catch (error) {
    await pool?.end();
    try {
      await adminPool.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    } finally {
      await adminPool.end();
    }
    throw error;
  }

  let closed = false;
  return {
    pool,
    connectionString: scopedUrl.toString(),
    close: async () => {
      if (closed) return;
      closed = true;
      await pool?.end();
      try {
        await adminPool.query(`DROP SCHEMA "${schema}" CASCADE`);
      } finally {
        await adminPool.end();
      }
    }
  };
}
