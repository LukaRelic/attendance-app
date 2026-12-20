import assert from 'node:assert/strict';
import test from 'node:test';
import { verifyPassword } from '../../src/auth/passwords.ts';
import { createTestDatabase } from '../helpers/db.ts';
import { seedFacility } from '../helpers/facility.ts';

void test('seedFacility creates the planned full facility efficiently', async (context) => {
  const database = await createTestDatabase();
  context.after(database.close);

  const startedAt = performance.now();
  const facility = await seedFacility(database.pool);
  for (const educator of facility.educators) {
    const account = await database.pool.query<{ password_hash: string }>(
      'SELECT password_hash FROM users WHERE id = $1',
      [educator.id]
    );
    assert.equal(
      await verifyPassword(account.rows[0]!.password_hash, educator.password),
      true
    );
  }
  const elapsedMs = performance.now() - startedAt;

  assert.equal(facility.rooms.length, 100);
  assert.equal(facility.residents.length, 200);
  assert.equal(facility.educators.length, 30);
  assert.equal(new Set(facility.residents.map((resident) => resident.username)).size, 200);
  assert.ok(elapsedMs < 30_000, `seeding and verifying educators took ${elapsedMs}ms`);
});
