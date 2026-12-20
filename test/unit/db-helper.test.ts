import assert from 'node:assert/strict';
import test from 'node:test';
import { createTestDatabase } from '../helpers/db.ts';

void test('createTestDatabase requires DATABASE_URL', () => {
  const originalDatabaseUrl = process.env.DATABASE_URL;
  delete process.env.DATABASE_URL;
  try {
    assert.throws(
      () => createTestDatabase(),
      new Error('DATABASE_URL is required for database tests')
    );
  } finally {
    if (originalDatabaseUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = originalDatabaseUrl;
  }
});
