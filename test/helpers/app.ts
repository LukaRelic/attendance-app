import { Writable } from 'node:stream';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import type { Pool } from 'pg';
import { createAccount } from '../../src/accounts/repository.ts';
import type { Role } from '../../src/accounts/repository.ts';
import { hashPassword } from '../../src/auth/passwords.ts';
import { loadConfig } from '../../src/config.ts';
import type { Config } from '../../src/config.ts';
import { buildApp } from '../../src/http/app.ts';
import { createTestDatabase } from './db.ts';
import type { TestDatabase } from './db.ts';

export const TEST_ORIGIN = 'http://localhost:3000';

export interface TestApp {
  app: FastifyInstance;
  /** attendance_app, like the running application. */
  pool: Pool;
  /** Superuser on the test schema, only for setting up what no role may do. */
  superPool: Pool;
  config: Config;
  /** The test schema with its pools and connection strings, e.g. for the retention command. */
  database: TestDatabase;
  /** Captured application log lines. */
  logs: () => string[];
  close: () => Promise<void>;
}

export interface BuildTestAppOptions {
  registerRoutes?: (app: FastifyInstance) => void;
  now?: () => Date;
  env?: Record<string, string>;
}

/** Builds the full app against a fresh, migrated test schema. Call `close()` when done. */
export async function buildTestApp(options: BuildTestAppOptions = {}): Promise<TestApp> {
  const database = await createTestDatabase();
  const config = loadConfig({
    DATABASE_URL: process.env.DATABASE_URL ?? '',
    NODE_ENV: 'test',
    PUBLIC_ORIGIN: TEST_ORIGIN,
    ...options.env
  });
  const chunks: Buffer[] = [];
  const logStream = new Writable({
    write(chunk: Buffer, _encoding, callback) {
      chunks.push(Buffer.from(chunk));
      callback();
    }
  });
  try {
    const app = await buildApp({
      config,
      pool: database.pool,
      logStream,
      ...(options.now ? { now: options.now } : {}),
      ...(options.registerRoutes ? { registerRoutes: options.registerRoutes } : {})
    });
    await app.ready();
    return {
      app,
      pool: database.pool,
      superPool: database.superPool,
      config,
      database,
      logs: () => Buffer.concat(chunks).toString('utf8').split('\n').filter(Boolean),
      close: async () => {
        await app.close();
        await database.close();
      }
    };
  } catch (error) {
    await database.close();
    throw error;
  }
}

export interface TestUser {
  id: string;
  username: string;
  role: Role;
  password: string;
}

/** Creates an account whose password is known and already changed (no forced change). */
export async function createUser(
  pool: Pool,
  input: { username: string; role: Role; password?: string }
): Promise<TestUser> {
  const password = input.password ?? `${input.username}-Passwort-2026`;
  const { account } = await createAccount(pool, { username: input.username, role: input.role });
  await pool.query(
    `UPDATE users SET password_hash = $2, must_change_password = false,
       temp_password_expires_at = NULL, temp_password_used_at = NULL
     WHERE id = $1`,
    [account.id, await hashPassword(password)]
  );
  return { id: account.id, username: account.username, role: account.role, password };
}

/** Reads `name=value` pairs from the response's Set-Cookie headers. Cleared cookies have value ''. */
export function responseCookies(response: LightMyRequestResponse): Record<string, string> {
  const result: Record<string, string> = {};
  for (const cookie of response.cookies) result[cookie.name] = cookie.value;
  return result;
}

export function cookieHeader(cookies: Record<string, string>): string {
  return Object.entries(cookies)
    .filter(([, value]) => value !== '')
    .map(([name, value]) => `${name}=${value}`)
    .join('; ');
}

export function formBody(fields: Record<string, string>): string {
  return new URLSearchParams(fields).toString();
}

export function csrfFromPage(html: string): string {
  const match = /name="_csrf" value="([^"]*)"/.exec(html);
  if (!match?.[1]) throw new Error('No CSRF token on the page');
  return match[1];
}

/** GET /login: returns the pre-login CSRF cookie and the token from the form. */
export async function startLogin(
  app: FastifyInstance,
  cookies: Record<string, string> = {}
): Promise<{ cookies: Record<string, string>; csrfToken: string }> {
  const page = await app.inject({
    method: 'GET',
    url: '/login',
    headers: { cookie: cookieHeader(cookies) }
  });
  if (page.statusCode !== 200) throw new Error(`GET /login answered ${page.statusCode}`);
  return { cookies: { ...cookies, ...responseCookies(page) }, csrfToken: csrfFromPage(page.body) };
}

export function postLogin(
  app: FastifyInstance,
  cookies: Record<string, string>,
  fields: Record<string, string>
): Promise<LightMyRequestResponse> {
  return app.inject({
    method: 'POST',
    url: '/login',
    headers: {
      cookie: cookieHeader(cookies),
      'content-type': 'application/x-www-form-urlencoded'
    },
    payload: formBody(fields)
  });
}

export interface LoggedIn {
  /** All cookies the browser holds after login, for the `cookie` header. */
  cookies: Record<string, string>;
  /** The value of the session cookie (`session`, or `__Host-session` with secure cookies). */
  sessionToken: string;
  /** The session's CSRF token, for `_csrf` in POST bodies. */
  csrfToken: string;
  /** Where the login redirected: `/` or `/password`. */
  location: string;
}

/** Performs the CSRF handshake and logs in; throws unless the login succeeds. */
export async function login(
  app: FastifyInstance,
  username: string,
  password: string
): Promise<LoggedIn> {
  const start = await startLogin(app);
  const response = await postLogin(app, start.cookies, {
    username,
    password,
    _csrf: start.csrfToken
  });
  if (response.statusCode !== 303) throw new Error(`Login answered ${response.statusCode}`);
  const issued = responseCookies(response);
  const cookies = { ...start.cookies, ...issued };
  // COOKIE_SECURE=true names the cookie `__Host-session`, otherwise it is `session`.
  const sessionToken = issued['__Host-session'] || issued.session;
  if (!sessionToken) throw new Error('Login set no session cookie');
  const page = await app.inject({
    method: 'GET',
    url: '/password',
    headers: { cookie: cookieHeader(cookies) }
  });
  if (page.statusCode !== 200) throw new Error(`GET /password answered ${page.statusCode}`);
  return {
    cookies,
    sessionToken,
    csrfToken: csrfFromPage(page.body),
    location: String(response.headers.location)
  };
}

/** Sends a form POST with the given cookies. */
export function postForm(
  app: FastifyInstance,
  url: string,
  cookies: Record<string, string>,
  fields: Record<string, string>,
  headers: Record<string, string> = {}
): Promise<LightMyRequestResponse> {
  return app.inject({
    method: 'POST',
    url,
    headers: {
      cookie: cookieHeader(cookies),
      'content-type': 'application/x-www-form-urlencoded',
      ...headers
    },
    payload: formBody(fields)
  });
}

export function get(
  app: FastifyInstance,
  url: string,
  cookies: Record<string, string> = {}
): Promise<LightMyRequestResponse> {
  return app.inject({ method: 'GET', url, headers: { cookie: cookieHeader(cookies) } });
}
