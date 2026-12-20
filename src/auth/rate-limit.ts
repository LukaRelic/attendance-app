import { createHash } from 'node:crypto';
import type { Pool } from 'pg';
import { withTransaction } from '../db/pool.ts';
import type { Queryable } from '../db/pool.ts';

export const FAILURE_WINDOW_MINUTES = 15;
export const USERNAME_FAILURE_LIMIT = 10;
export const IP_FAILURE_LIMIT = 100;
export const DEVICE_FAILURE_LIMIT = 10;
export const PASSWORD_CHANGE_FAILURE_LIMIT = 10;

export type RateLimitScope = 'username' | 'ip' | 'device' | 'password';

interface Limit {
  scope: RateLimitScope;
  key: Buffer;
  max: number;
}

/** Keys are stored only as SHA-256 hashes (design section 6). */
function hashKey(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest();
}

export function usernameKey(normalizedUsername: string): Buffer {
  return hashKey(`u:${normalizedUsername}`);
}

/** For a browser that has not logged in to this account before. */
export function unknownDeviceLimits(normalizedUsername: string, address: string): Limit[] {
  return [
    { scope: 'username', key: usernameKey(normalizedUsername), max: USERNAME_FAILURE_LIMIT },
    { scope: 'ip', key: hashKey(`ip:${address}`), max: IP_FAILURE_LIMIT }
  ];
}

export function knownDeviceLimits(deviceToken: string, userId: string): Limit[] {
  return [{ scope: 'device', key: hashKey(`d:${userId}:${deviceToken}`), max: DEVICE_FAILURE_LIMIT }];
}

export function passwordChangeLimits(userId: string): Limit[] {
  return [{ scope: 'password', key: hashKey(`p:${userId}`), max: PASSWORD_CHANGE_FAILURE_LIMIT }];
}

export type Attempt =
  | { limited: RateLimitScope }
  | { limited: null; ids: string[] };

/**
 * Counts an attempt as failed before the password is checked, so that many
 * attempts at once can't get past the limit. `forgiveAttempt` takes it back.
 */
export async function reserveAttempt(pool: Pool, limits: Limit[]): Promise<Attempt> {
  return withTransaction(pool, async (client) => {
    for (const { scope, key, max } of limits) {
      // Attempts for the same key wait for each other here.
      await client.query('SELECT pg_advisory_xact_lock($1::bigint)', [key.readBigInt64BE().toString()]);
      const result = await client.query<{ count: number }>(
        `SELECT count(*)::int AS count FROM login_failures
         WHERE key_hash = $1 AND failed_at > now() - ($2 * interval '1 minute')`,
        [key, FAILURE_WINDOW_MINUTES]
      );
      if ((result.rows[0]?.count ?? 0) >= max) return { limited: scope };
    }
    const reserved = await client.query<{ id: string }>(
      'INSERT INTO login_failures (key_hash) SELECT unnest($1::bytea[]) RETURNING id',
      [limits.map(({ key }) => key)]
    );
    return { limited: null, ids: reserved.rows.map(({ id }) => id) };
  });
}

export async function forgiveAttempt(db: Queryable, ids: string[]): Promise<void> {
  await db.query('DELETE FROM login_failures WHERE id = ANY($1::bigint[])', [ids]);
}

export async function clearUsernameFailures(db: Queryable, normalizedUsername: string): Promise<void> {
  await db.query('DELETE FROM login_failures WHERE key_hash = $1', [usernameKey(normalizedUsername)]);
}

export async function deleteOldFailures(db: Queryable): Promise<void> {
  await db.query(
    `DELETE FROM login_failures WHERE id IN (
       SELECT id FROM login_failures WHERE failed_at < now() - ($1 * interval '1 minute')
       FOR UPDATE SKIP LOCKED)`,
    [FAILURE_WINDOW_MINUTES]
  );
}
