import assert from 'node:assert/strict';
import test from 'node:test';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import type { Pool } from 'pg';
import type { Role } from '../../src/accounts/repository.ts';
import { hashPassword } from '../../src/auth/passwords.ts';
import type { AccessRule } from '../../src/http/access.ts';
import { buildTestApp, createUser, get, login, postForm } from '../helpers/app.ts';
import type { LoggedIn, TestApp } from '../helpers/app.ts';
import { createTestResident, createTestRoom } from '../helpers/facility.ts';

// Design section 11: every stage 3 route refused for staff, and every route of
// the app whose access rule leaves out residents refused for a resident.

const DATE = '2027-01-14';
const STAGE3_PREFIXES = ['/me'];
const STAFF = ['administrator', 'educator'] as const satisfies readonly Role[];
const FORBIDDEN = /Sie haben keine Berechtigung für diese Seite\./;

interface RouteCase {
  method: 'GET' | 'POST';
  /** The pattern Fastify registers, as in `request.routeOptions.url`. */
  pattern: string;
  url: string;
  fields?: Record<string, string>;
  /** What a resident gets with this path and body, to show they are valid. */
  allowedStatus: number;
}

const ROUTES: readonly RouteCase[] = [
  { method: 'GET', pattern: '/me', url: '/me', allowedStatus: 200 },
  { method: 'POST', pattern: '/me/report', url: '/me/report', fields: { state: 'left' }, allowedStatus: 303 }
];

function routeKey(method: string, pattern: string): string {
  return `${method} ${pattern}`;
}

/**
 * Every method and full path the app registered, read from Fastify's route tree,
 * as in `stage2-access.test.ts`. HEAD routes are Fastify's automatic copies of
 * GET routes and share their access rule.
 */
function registeredRoutes(app: FastifyInstance): string[] {
  const routes: string[] = [];
  const stack: string[] = [];
  for (const line of app.printRoutes({ commonPrefix: false }).split('\n')) {
    const match = /^([│ ├└─]*)(\S+) \(([A-Z, ]+)\)$/.exec(line);
    if (!match) continue;
    const depth = (match[1] ?? '').length / 4;
    stack.length = depth;
    stack.push(match[2] ?? '');
    const path = stack.join('');
    for (const method of (match[3] ?? '').split(', ')) {
      if (method !== 'HEAD') routes.push(routeKey(method, path));
    }
  }
  return routes;
}

/** The access rule each route declared, captured on the first hook of every request. */
const declaredRules = new Map<string, AccessRule | undefined>();

function captureAccessRules(app: FastifyInstance): void {
  app.addHook('onRequest', (request, _reply, done) => {
    declaredRules.set(routeKey(request.method, request.routeOptions.url ?? ''), request.routeOptions.config.access);
    done();
  });
}

async function createResidentAccount(pool: Pool, roomId: string): Promise<{ userId: string; residentId: string; username: string; password: string }> {
  const username = 'lina.beispiel';
  const resident = await createTestResident(pool, { roomId, username, firstName: 'Lina', familyName: 'Beispiel' });
  const password = `${username}-Passwort-2026`;
  await pool.query(
    `UPDATE users SET password_hash = $2, must_change_password = false,
       temp_password_expires_at = NULL WHERE id = $1`,
    [resident.userId, await hashPassword(password)]
  );
  return { userId: resident.userId, residentId: resident.id, username, password };
}

async function count(testApp: TestApp, sql: string, values: unknown[] = []): Promise<number> {
  const result = await testApp.pool.query<{ count: string }>(sql, values);
  return Number(result.rows[0]?.count);
}

function reportCount(testApp: TestApp): Promise<number> {
  return count(testApp, 'SELECT count(*) FROM presence_reports');
}

function deniedEntries(testApp: TestApp, actorId: string, method: string, pattern: string): Promise<number> {
  return count(
    testApp,
    `SELECT count(*) FROM audit_log
     WHERE action = 'access.denied' AND actor_user_id = $1
       AND details->>'method' = $2 AND details->>'route' = $3`,
    [actorId, method, pattern]
  );
}

function send(
  app: FastifyInstance,
  method: string,
  url: string,
  session: LoggedIn | null,
  fields: Record<string, string> = {}
): Promise<LightMyRequestResponse> {
  const cookies = session?.cookies ?? {};
  if (method === 'GET') return get(app, url, cookies);
  return postForm(app, url, cookies, { ...fields, ...(session ? { _csrf: session.csrfToken } : {}) });
}

void test('stage 3 route access', async (t) => {
  // 20:04 Vienna time on the check date, so the check is open.
  const testApp = await buildTestApp({
    now: () => new Date('2027-01-14T19:04:00Z'),
    registerRoutes: captureAccessRules
  });
  t.after(() => testApp.close());
  const { app, pool } = testApp;

  const room = await createTestRoom(pool, 1, 'Ahorn');
  const resident = await createResidentAccount(pool, room.id);
  const staff = {
    administrator: await createUser(pool, { username: 'anna.verwaltung', role: 'administrator' }),
    educator: await createUser(pool, { username: 'erik.betreuer', role: 'educator' })
  };
  const sessions = {
    administrator: await login(app, staff.administrator.username, staff.administrator.password),
    educator: await login(app, staff.educator.username, staff.educator.password),
    resident: await login(app, resident.username, resident.password)
  };

  await t.test('the table lists every route under /me', () => {
    const registered = registeredRoutes(app);
    // A change in Fastify's tree format must fail here rather than find nothing.
    assert.ok(registered.includes('GET /login'), 'the route tree could not be read');
    assert.ok(registered.includes('POST /check/:date/residents/:residentId/mark'), 'the route tree could not be read');

    const stage3 = registered.filter((key) => {
      const path = key.slice(key.indexOf(' ') + 1);
      return STAGE3_PREFIXES.some((prefix) => path === prefix || path.startsWith(`${prefix}/`));
    });
    const table = ROUTES.map((route) => routeKey(route.method, route.pattern));
    assert.deepEqual(stage3.filter((key) => !table.includes(key)), [], 'a route under /me is missing from the access table');
    assert.deepEqual(table.filter((key) => !registered.includes(key)), [], 'the access table lists a route the app does not register');
  });

  await t.test('administrators and educators get 403, store no report and are recorded', async () => {
    for (const route of ROUTES) {
      for (const role of STAFF) {
        const label = `${role} ${route.method} ${route.pattern}`;
        const reportsBefore = await reportCount(testApp);
        const deniedBefore = await deniedEntries(testApp, staff[role].id, route.method, route.pattern);

        const response = await send(app, route.method, route.url, sessions[role], route.fields);

        assert.equal(response.statusCode, 403, label);
        // The role refusal, not the CSRF refusal, which also answers 403.
        assert.match(response.body, FORBIDDEN, label);
        assert.equal(await reportCount(testApp), reportsBefore, `${label} stored a report`);
        assert.equal(
          await deniedEntries(testApp, staff[role].id, route.method, route.pattern),
          deniedBefore + 1,
          `${label} wrote no access.denied entry`
        );
      }
    }
  });

  await t.test('without a session GET redirects to the login and POST gets 401', async () => {
    for (const route of ROUTES) {
      const label = `${route.method} ${route.pattern}`;
      const reportsBefore = await reportCount(testApp);
      const response = await send(app, route.method, route.url, null, route.fields);
      if (route.method === 'GET') {
        assert.equal(response.statusCode, 303, label);
        assert.equal(response.headers.location, '/login', label);
      } else {
        assert.equal(response.statusCode, 401, label);
      }
      assert.equal(await reportCount(testApp), reportsBefore, `${label} stored a report`);
    }
  });

  await t.test('a resident gets 403 on every registered route whose rule leaves out residents', async () => {
    // Valid values for every path parameter the app uses, so a 403 can only come
    // from the access rule. A new parameter name fails here until it is added.
    const params: Record<string, string> = {
      id: staff.educator.id,
      date: DATE,
      roomId: room.id,
      residentId: resident.residentId,
      absenceId: '1'
    };
    const checked: string[] = [];
    for (const key of registeredRoutes(app)) {
      const [method, pattern] = key.split(' ') as [string, string];
      const url = pattern.replace(/:(\w+)/g, (_match, name: string) => {
        const value = params[name];
        assert.ok(value, `${key}: no test value for the path parameter :${name}`);
        return value;
      });
      assert.ok(!url.includes('*'), `${key}: wildcard routes need a test value`);

      // Read the declared rule first with a request without a session, which
      // changes nothing, so allowed routes such as POST /logout are never sent
      // with the resident's session.
      declaredRules.delete(key);
      await send(app, method, url, null);
      assert.ok(declaredRules.has(key), `${key}: the request did not reach the route`);
      const rule = declaredRules.get(key);
      assert.ok(rule !== undefined, `${key}: the route declares no access rule`);
      if (rule === 'public' || rule.includes('resident')) continue;

      const deniedBefore = await deniedEntries(testApp, resident.userId, method, pattern);
      const reportsBefore = await reportCount(testApp);
      const response = await send(app, method, url, sessions.resident);
      assert.equal(response.statusCode, 403, key);
      assert.match(response.body, FORBIDDEN, key);
      assert.equal(await deniedEntries(testApp, resident.userId, method, pattern), deniedBefore + 1, `${key} wrote no access.denied entry`);
      assert.equal(await reportCount(testApp), reportsBefore, `${key} stored a report`);
      checked.push(key);
    }
    // The staff routes of stages 1 to 3 must all have been checked.
    for (const key of [
      'GET /accounts',
      'POST /accounts/:id/password-reset',
      'GET /rooms',
      'POST /residents/:id/room',
      'GET /check/:date/rooms/:roomId',
      'POST /check/:date/residents/:residentId/mark'
    ]) {
      assert.ok(checked.includes(key), `${key} was not checked for residents`);
    }
  });

  // Run last: these requests store a report. They show that the refused requests
  // above used valid paths and bodies, so the 403 came from the role alone.
  await t.test('a resident gets through with the same paths and bodies', async () => {
    for (const route of ROUTES) {
      const response = await send(app, route.method, route.url, sessions.resident, route.fields);
      assert.equal(response.statusCode, route.allowedStatus, `resident ${route.method} ${route.pattern}`);
    }
    assert.equal(await reportCount(testApp), 1);
  });
});
