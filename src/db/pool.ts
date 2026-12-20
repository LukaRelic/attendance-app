import { Pool } from 'pg';
import type { PoolClient } from 'pg';

export type Queryable = Pick<Pool | PoolClient, 'query'>;

/** The pool replaces a lost idle connection. Without a listener, losing one would end the process. */
export function createPool(databaseUrl: string, onConnectionLost: () => void = () => {}): Pool {
  const pool = new Pool({ connectionString: databaseUrl });
  pool.on('error', onConnectionLost);
  return pool;
}

export async function withTransaction<T>(
  pool: Pool,
  fn: (client: PoolClient) => Promise<T>
): Promise<T> {
  const client = await pool.connect();
  let destroyClient = false;

  try {
    await client.query('BEGIN');
    try {
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      try {
        await client.query('ROLLBACK');
      } catch {
        destroyClient = true;
      }
      throw error;
    }
  } finally {
    client.release(destroyClient);
  }
}
