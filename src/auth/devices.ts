import type { CookieSerializeOptions } from '@fastify/cookie';
import type { Config } from '../config.ts';
import type { Queryable } from '../db/pool.ts';
import { cookieOptions, hashSessionToken, randomToken } from './sessions.ts';

export const DEVICE_DAYS = 90;

/**
 * Marks a browser that has logged in before. It grants no access; it only gives
 * the browser its own limit for wrong passwords.
 */
export function deviceCookieName(config: Config): string {
  return config.cookieSecure ? '__Host-device' : 'device';
}

export function deviceCookieOptions(config: Config): CookieSerializeOptions {
  return { ...cookieOptions(config), maxAge: DEVICE_DAYS * 24 * 60 * 60 };
}

export async function isKnownDevice(db: Queryable, token: string, userId: string): Promise<boolean> {
  const result = await db.query(
    `SELECT 1 FROM known_devices
     WHERE token_hash = $1 AND user_id = $2 AND last_used_at > now() - ($3 * interval '1 day')`,
    [hashSessionToken(token), userId, DEVICE_DAYS]
  );
  return result.rowCount === 1;
}

/** Returns the token for the cookie. Several people can share a device, such as a tablet. */
export async function rememberDevice(
  db: Queryable,
  existing: string | undefined,
  userId: string
): Promise<string> {
  await db.query(
    `DELETE FROM known_devices WHERE (token_hash, user_id) IN (
       SELECT token_hash, user_id FROM known_devices
       WHERE last_used_at < now() - ($1 * interval '1 day') FOR UPDATE SKIP LOCKED)`,
    [DEVICE_DAYS]
  );
  // A value this server never issued could have been planted.
  const issued = existing !== undefined
    && (await db.query('SELECT 1 FROM known_devices WHERE token_hash = $1 LIMIT 1', [hashSessionToken(existing)])).rowCount === 1;
  const token = issued ? existing : randomToken();
  await db.query(
    `INSERT INTO known_devices (token_hash, user_id) VALUES ($1, $2)
     ON CONFLICT (token_hash, user_id) DO UPDATE SET last_used_at = now()`,
    [hashSessionToken(token), userId]
  );
  return token;
}
