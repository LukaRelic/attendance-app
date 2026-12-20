import { createHash } from 'node:crypto';
import type { Queryable } from '../db/pool.ts';

export const FAILURE_WINDOW_MINUTES = 15;
export const USERNAME_FAILURE_LIMIT = 10;
export const IP_FAILURE_LIMIT = 100;

export type RateLimitScope = 'username' | 'ip';

/** Keys are stored only as SHA-256 hashes (design section 6). */
export function usernameKey(normalizedUsername: string): Buffer {
  return createHash('sha256').update(`u:${normalizedUsername}`, 'utf8').digest();
}

export function ipKey(address: string): Buffer {
  return createHash('sha256').update(`ip:${address}`, 'utf8').digest();
}

async function countRecentFailures(db: Queryable, key: Buffer): Promise<number> {
  const result = await db.query<{ count: number }>(
    `SELECT count(*)::int AS count FROM login_failures
     WHERE key_hash = $1 AND failed_at > now() - ($2 * interval '1 minute')`,
    [key, FAILURE_WINDOW_MINUTES]
  );
  return result.rows[0]?.count ?? 0;
}

/** Returns the scope whose limit is reached, or null when the attempt may proceed. */
export async function checkRateLimit(
  db: Queryable,
  normalizedUsername: string,
  address: string
): Promise<RateLimitScope | null> {
  if (await countRecentFailures(db, usernameKey(normalizedUsername)) >= USERNAME_FAILURE_LIMIT) {
    return 'username';
  }
  if (await countRecentFailures(db, ipKey(address)) >= IP_FAILURE_LIMIT) return 'ip';
  return null;
}

export async function recordLoginFailure(
  db: Queryable,
  normalizedUsername: string,
  address: string
): Promise<void> {
  await db.query(
    'INSERT INTO login_failures (key_hash) VALUES ($1), ($2)',
    [usernameKey(normalizedUsername), ipKey(address)]
  );
}

export async function clearUsernameFailures(db: Queryable, normalizedUsername: string): Promise<void> {
  await db.query('DELETE FROM login_failures WHERE key_hash = $1', [usernameKey(normalizedUsername)]);
}

export async function deleteOldFailures(db: Queryable): Promise<void> {
  await db.query(
    `DELETE FROM login_failures WHERE failed_at < now() - ($1 * interval '1 minute')`,
    [FAILURE_WINDOW_MINUTES]
  );
}
