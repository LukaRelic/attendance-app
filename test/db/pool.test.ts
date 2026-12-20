import assert from 'node:assert/strict';
import test from 'node:test';
import { createTestDatabase } from '../helpers/db.ts';
import { createPool, withTransaction } from '../../src/db/pool.ts';

void test('withTransaction commits successful work and rolls back thrown work', async (context) => {
  const database = await createTestDatabase();
  context.after(database.close);

  const committedAction = 'login.succeeded';
  await withTransaction(database.pool, async (client) => {
    await client.query('INSERT INTO audit_log (action) VALUES ($1)', [committedAction]);
  });

  const error = new Error('invented transaction failure');
  await assert.rejects(
    withTransaction(database.pool, async (client) => {
      await client.query('INSERT INTO audit_log (action) VALUES ($1)', ['login.failed']);
      throw error;
    }),
    (actual: unknown) => actual === error
  );

  const result = await database.pool.query<{ action: string }>(
    'SELECT action FROM audit_log ORDER BY id'
  );
  assert.deepEqual(result.rows.map((row) => row.action), [committedAction]);
});

void test('each test database uses an isolated schema', async (context) => {
  const first = await createTestDatabase();
  const second = await createTestDatabase();
  context.after(async () => {
    await Promise.all([first.close(), second.close()]);
  });

  const [firstSchema, secondSchema] = await Promise.all([
    first.pool.query<{ schema: string }>('SELECT current_schema() AS schema'),
    second.pool.query<{ schema: string }>('SELECT current_schema() AS schema')
  ]);
  assert.match(firstSchema.rows[0]?.schema ?? '', /^t_[a-f0-9]+$/);
  assert.match(secondSchema.rows[0]?.schema ?? '', /^t_[a-f0-9]+$/);
  assert.notEqual(firstSchema.rows[0]?.schema, secondSchema.rows[0]?.schema);
});

void test('losing an idle connection does not end the process', async (context) => {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error('DATABASE_URL is required for database tests');
  let lost = (): void => {};
  const noticed = new Promise<void>((resolve) => { lost = resolve; });
  const pool = createPool(databaseUrl, () => lost());
  const other = createPool(databaseUrl);
  context.after(async () => { await Promise.all([pool.end(), other.end()]); });

  const { rows } = await pool.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
  await other.query('SELECT pg_terminate_backend($1)', [rows[0]?.pid]);
  await noticed;
  assert.equal((await pool.query('SELECT 1')).rowCount, 1);
});
