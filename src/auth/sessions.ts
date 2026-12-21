import { createHash, randomBytes } from 'node:crypto';
import type { CookieSerializeOptions } from '@fastify/cookie';
import type { Config } from '../config.ts';
import type { Queryable } from '../db/pool.ts';
import type { Role } from '../accounts/repository.ts';

export const SESSION_IDLE_MINUTES = 30;
export const SESSION_ABSOLUTE_MS = 12 * 60 * 60 * 1000;
export const FORCED_CHANGE_SESSION_MS = 15 * 60 * 1000;

export interface SessionUser {
  id: string;
  username: string;
  role: Role;
  mustChangePassword: boolean;
}

export interface SessionInfo {
  idHash: Buffer;
  csrfToken: string;
}

export interface LoadedSession {
  session: SessionInfo;
  user: SessionUser;
}

export function randomToken(): string {
  return randomBytes(32).toString('base64url');
}

export function hashSessionToken(token: string): Buffer {
  return createHash('sha256').update(token, 'utf8').digest();
}

export function sessionCookieName(config: Config): string {
  return config.cookieSecure ? '__Host-session' : 'session';
}

export function csrfCookieName(config: Config): string {
  return config.cookieSecure ? '__Host-csrf' : 'csrf';
}

export function cookieOptions(config: Config): CookieSerializeOptions {
  return { httpOnly: true, sameSite: 'strict', path: '/', secure: config.cookieSecure };
}

export async function createSession(
  db: Queryable,
  userId: string,
  options: { forcedChange: boolean }
): Promise<{ token: string; session: SessionInfo }> {
  const token = randomToken();
  const idHash = hashSessionToken(token);
  const csrfToken = randomToken();
  const lifetime = options.forcedChange ? FORCED_CHANGE_SESSION_MS : SESSION_ABSOLUTE_MS;
  await db.query(
    `INSERT INTO sessions (id_hash, user_id, csrf_token, expires_at)
     VALUES ($1, $2, $3, now() + ($4 * interval '1 millisecond'))`,
    [idHash, userId, csrfToken, lifetime]
  );
  return { token, session: { idHash, csrfToken } };
}

interface SessionRow {
  id_hash: Buffer;
  csrf_token: string;
  user_id: string;
  username: string;
  role: Role;
  must_change_password: boolean;
}

/**
 * Loads a live session and its user in one statement, and marks it as used.
 * The role always comes from the users table, never from the cookie. A session
 * of a deactivated account is treated like no session.
 */
export async function loadSession(db: Queryable, token: string): Promise<LoadedSession | null> {
  const result = await db.query<SessionRow>(
    `UPDATE sessions AS s SET last_seen_at = now()
     FROM users AS u
     WHERE s.id_hash = $1
       AND u.id = s.user_id
       AND u.deactivated_at IS NULL
       AND s.last_seen_at > now() - ($2 * interval '1 minute')
       AND s.expires_at > now()
     RETURNING s.id_hash, s.csrf_token, u.id AS user_id, u.username, u.role,
       u.must_change_password`,
    [hashSessionToken(token), SESSION_IDLE_MINUTES]
  );
  const row = result.rows[0];
  if (!row) return null;
  return {
    session: { idHash: row.id_hash, csrfToken: row.csrf_token },
    user: {
      id: row.user_id,
      username: row.username,
      role: row.role,
      mustChangePassword: row.must_change_password
    }
  };
}

export async function deleteSessionByToken(db: Queryable, token: string): Promise<void> {
  await db.query('DELETE FROM sessions WHERE id_hash = $1', [hashSessionToken(token)]);
}

export async function deleteSession(db: Queryable, idHash: Buffer): Promise<void> {
  await db.query('DELETE FROM sessions WHERE id_hash = $1', [idHash]);
}

export async function deleteUserSessions(db: Queryable, userId: string): Promise<void> {
  await db.query('DELETE FROM sessions WHERE user_id = $1', [userId]);
}

export async function deleteExpiredSessions(db: Queryable): Promise<void> {
  await db.query(
    `DELETE FROM sessions
     WHERE expires_at < now() OR last_seen_at < now() - ($1 * interval '1 minute')`,
    [SESSION_IDLE_MINUTES]
  );
}
