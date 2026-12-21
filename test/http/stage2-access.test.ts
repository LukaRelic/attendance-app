import assert from 'node:assert/strict';
import test from 'node:test';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import type { Role } from '../../src/accounts/repository.ts';
import { buildTestApp, createUser, get, login, postForm } from '../helpers/app.ts';
import type { LoggedIn, TestApp } from '../helpers/app.ts';
import { createTestResident, createTestRoom } from '../helpers/facility.ts';

// Design section 12: every stage 2 route, refused for every role that is not allowed.

const DATE = '2027-01-14';
const ROLES: readonly Role[] = ['administrator', 'educator', 'resident'];
const STAGE2_PREFIXES = ['/rooms', '/residents', '/check'];

interface Fixture {
  fromRoomId: string;
  toRoomId: string;
  residentId: string;
}

interface RouteCase {
  method: 'GET' | 'POST';
  /** The pattern Fastify registers, as in `request.routeOptions.url`. */
  pattern: string;
  allowed: Role;
  url: (fixture: Fixture) => string;
  fields?: (fixture: Fixture) => Record<string, string>;
  /** What the allowed role gets with this path and body, to show they are valid. */
  allowedStatus: number;
}

const ROUTES: readonly RouteCase[] = [
  { method: 'GET', pattern: '/rooms', allowed: 'administrator', url: () => '/rooms', allowedStatus: 200 },
  {
    method: 'POST',
    pattern: '/rooms',
    allowed: 'administrator',
    url: () => '/rooms',
    fields: () => ({ name: 'Kastanie', position: '40' }),
    allowedStatus: 303
  },
  {
    method: 'POST',
    pattern: '/rooms/:id',
    allowed: 'administrator',
    url: (fixture) => `/rooms/${fixture.fromRoomId}`,
    fields: () => ({ name: 'Ahorn Neu', position: '3' }),
    allowedStatus: 303
  },
  { method: 'GET', pattern: '/residents/new', allowed: 'administrator', url: () => '/residents/new', allowedStatus: 200 },
  {
    method: 'POST',
    pattern: '/residents',
    allowed: 'administrator',
    url: () => '/residents',
    fields: (fixture) => ({
      username: 'zugang.neu',
      firstName: 'Timo',
      familyName: 'Probestein',
      roomId: fixture.toRoomId
    }),
    allowedStatus: 200
  },
  {
    method: 'POST',
    pattern: '/residents/:id/room',
    allowed: 'administrator',
    url: (fixture) => `/residents/${fixture.residentId}/room`,
    fields: (fixture) => ({ roomId: fixture.toRoomId }),
    allowedStatus: 303
  },
  {
    method: 'POST',
    pattern: '/residents/:id/name',
    allowed: 'administrator',
    url: (fixture) => `/residents/${fixture.residentId}/name`,
    fields: () => ({ firstName: 'Lina', familyName: 'Probestein' }),
    allowedStatus: 303
  },
  { method: 'GET', pattern: '/check', allowed: 'educator', url: () => '/check', allowedStatus: 303 },
  { method: 'GET', pattern: '/check/:date', allowed: 'educator', url: () => `/check/${DATE}`, allowedStatus: 200 },
  {
    method: 'GET',
    pattern: '/check/:date/rooms/:roomId',
    allowed: 'educator',
    url: (fixture) => `/check/${DATE}/rooms/${fixture.fromRoomId}`,
    allowedStatus: 200
  },
  {
    method: 'POST',
    pattern: '/check/:date/residents/:residentId/mark',
    allowed: 'educator',
    url: (fixture) => `/check/${DATE}/residents/${fixture.residentId}/mark`,
    fields: () => ({ state: 'present', version: '0' }),
    allowedStatus: 303
  }
];

function routeKey(method: string, pattern: string): string {
  return `${method} ${pattern}`;
}

/**
 * Every method and full path the app registered, read from Fastify's route tree.
 * `buildApp` registers its routes before any test code can add an `onRoute` hook,
 * so the tree is the only complete list. HEAD routes are Fastify's automatic
 * copies of GET routes and share their access rule.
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

async function snapshot(testApp: TestApp, residentId: string) {
  const counts = await testApp.pool.query<{ rooms: string; residents: string; marks: string; users: string; audit: string }>(
    `SELECT (SELECT count(*) FROM rooms) AS rooms,
       (SELECT count(*) FROM residents) AS residents,
       (SELECT count(*) FROM attendance_marks) AS marks,
       (SELECT count(*) FROM users) AS users,
       (SELECT count(*) FROM audit_log WHERE action <> 'access.denied') AS audit`
  );
  const resident = await testApp.pool.query<{
    room_id: string;
    first_name: string;
    family_name: string;
    room_name: string;
    room_position: number;
  }>(
    `SELECT residents.room_id, residents.first_name, residents.family_name,
       rooms.name AS room_name, rooms.position AS room_position
     FROM residents JOIN rooms ON rooms.id = residents.room_id
     WHERE residents.id = $1`,
    [residentId]
  );
  return {
    ...counts.rows[0],
    roomId: resident.rows[0]?.room_id,
    firstName: resident.rows[0]?.first_name,
    familyName: resident.rows[0]?.family_name,
    roomName: resident.rows[0]?.room_name,
    roomPosition: resident.rows[0]?.room_position
  };
}

async function deniedEntries(testApp: TestApp, actorId: string, method: string, pattern: string): Promise<number> {
  const result = await testApp.pool.query<{ count: string }>(
    `SELECT count(*) FROM audit_log
     WHERE action = 'access.denied' AND actor_user_id = $1
       AND details->>'method' = $2 AND details->>'route' = $3`,
    [actorId, method, pattern]
  );
  return Number(result.rows[0]?.count);
}

function send(
  app: FastifyInstance,
  route: RouteCase,
  fixture: Fixture,
  session: LoggedIn | null
): Promise<LightMyRequestResponse> {
  const cookies = session?.cookies ?? {};
  if (route.method === 'GET') return get(app, route.url(fixture), cookies);
  return postForm(app, route.url(fixture), cookies, {
    ...route.fields?.(fixture),
    ...(session ? { _csrf: session.csrfToken } : {})
  });
}

void test('stage 2 route access', async (t) => {
  // 20:04 Vienna time on the check date, so the check is open.
  const testApp = await buildTestApp({ now: () => new Date('2027-01-14T19:04:00Z') });
  t.after(() => testApp.close());
  const { app, pool } = testApp;

  const users = {
    administrator: await createUser(pool, { username: 'anna.verwaltung', role: 'administrator' }),
    educator: await createUser(pool, { username: 'erik.betreuer', role: 'educator' }),
    resident: await createUser(pool, { username: 'rafi.bewohner', role: 'resident' })
  };
  const sessions: Record<Role, LoggedIn> = {
    administrator: await login(app, users.administrator.username, users.administrator.password),
    educator: await login(app, users.educator.username, users.educator.password),
    resident: await login(app, users.resident.username, users.resident.password)
  };

  const from = await createTestRoom(pool, 1, 'Ahorn');
  const to = await createTestRoom(pool, 2, 'Birke');
  const resident = await createTestResident(pool, {
    roomId: from.id,
    username: 'lina.geschuetzt',
    firstName: 'Lina',
    familyName: 'Beispiel'
  });
  const fixture: Fixture = { fromRoomId: from.id, toRoomId: to.id, residentId: resident.id };

  await t.test('the table lists every route under /rooms, /residents and /check', () => {
    const registered = registeredRoutes(app);
    // A change in Fastify's tree format must fail here rather than find nothing.
    assert.ok(registered.includes('GET /login'), 'the route tree could not be read');
    assert.ok(registered.includes('POST /accounts/:id/password-reset'), 'the route tree could not be read');

    const stage2 = registered.filter((key) => {
      const path = key.slice(key.indexOf(' ') + 1);
      return STAGE2_PREFIXES.some((prefix) => path === prefix || path.startsWith(`${prefix}/`));
    });
    const table = ROUTES.map((route) => routeKey(route.method, route.pattern));
    assert.deepEqual(
      stage2.filter((key) => !table.includes(key)),
      [],
      'a stage 2 route is missing from the access table'
    );
    assert.deepEqual(
      table.filter((key) => !registered.includes(key)),
      [],
      'the access table lists a route the app does not register'
    );
  });

  await t.test('every wrong role gets 403, changes nothing and is recorded', async () => {
    for (const route of ROUTES) {
      for (const role of ROLES.filter((candidate) => candidate !== route.allowed)) {
        const label = `${role} ${route.method} ${route.pattern}`;
        const before = await snapshot(testApp, resident.id);
        const deniedBefore = await deniedEntries(testApp, users[role].id, route.method, route.pattern);

        const response = await send(app, route, fixture, sessions[role]);

        assert.equal(response.statusCode, 403, label);
        // The role refusal, not the CSRF refusal, which also answers 403.
        assert.match(response.body, /Sie haben keine Berechtigung für diese Seite\./, label);
        assert.deepEqual(await snapshot(testApp, resident.id), before, `${label} changed the database`);
        assert.equal(
          await deniedEntries(testApp, users[role].id, route.method, route.pattern),
          deniedBefore + 1,
          `${label} wrote no access.denied entry`
        );
      }
    }
  });

  await t.test('without a session GET redirects to the login and POST gets 401', async () => {
    for (const route of ROUTES) {
      const label = `${route.method} ${route.pattern}`;
      const before = await snapshot(testApp, resident.id);
      const response = await send(app, route, fixture, null);
      if (route.method === 'GET') {
        assert.equal(response.statusCode, 303, label);
        assert.equal(response.headers.location, '/login', label);
      } else {
        assert.equal(response.statusCode, 401, label);
      }
      assert.deepEqual(await snapshot(testApp, resident.id), before, `${label} changed the database`);
    }
  });

  // Run last: these requests change data. They show that the refused requests
  // above used valid paths and bodies, so the 403 came from the role alone.
  await t.test('the allowed role gets through with the same paths and bodies', async () => {
    for (const route of ROUTES) {
      const response = await send(app, route, fixture, sessions[route.allowed]);
      assert.equal(response.statusCode, route.allowedStatus, `${route.allowed} ${route.method} ${route.pattern}`);
    }
  });
});
