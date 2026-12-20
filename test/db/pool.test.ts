import assert from 'node:assert/strict';
import test from 'node:test';
import { createTestDatabase } from '../helpers/db.ts';
import { withTransaction } from '../../src/db/pool.ts';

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
