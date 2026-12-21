import assert from 'node:assert/strict';
import test from 'node:test';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import type { Role } from '../../src/accounts/repository.ts';
import { recordAbsence } from '../../src/absences/repository.ts';
import { hashPassword } from '../../src/auth/passwords.ts';
import { buildTestApp, createUser, get, login, postForm } from '../helpers/app.ts';
import type { LoggedIn, TestApp } from '../helpers/app.ts';
import { createTestResident, createTestRoom } from '../helpers/facility.ts';

// Design section 12: every route added by stage 4a, refused for every role that
// is not allowed, with nothing changed and the refusal recorded.

// 20:04 Vienna time on 14 January: the open check is 14 January.
const NOW = new Date('2027-01-14T19:04:00Z');
const PAST_DATE = '2027-01-07';
const ROLES: readonly Role[] = ['administrator', 'educator', 'resident'];
/** Every route under these prefixes must be in the table. */
const STAGE4A_PREFIXES = ['/absences', '/history'];
const FORBIDDEN = /Sie haben keine Berechtigung für diese Seite\./;

interface Fixture {
  /** An educator account that only the account routes change. */
  targetUserId: string;
  roomId: string;
  residentId: string;
  /** An upcoming excused range of the resident. */
  absenceId: string;
}

interface RouteCase {
  method: 'GET' | 'POST';
  /** The pattern Fastify registers, as in `request.routeOptions.url`. */
  pattern: string;
  allowed: readonly Role[];
  url: (fixture: Fixture) => string;
  /**
   * The body sent as `role`, or for refused roles as the first allowed role.
   * Only the range form needs a body per role, so two ranges don't overlap.
   */
  fields?: (fixture: Fixture, as: Role) => Record<string, string>;
  /** What the allowed roles get with this path and body, to show they are valid. */
  allowedStatus: number;
}

const STAFF: readonly Role[] = ['educator', 'administrator'];

// The allowed requests run in this order. The role change and the deactivation
// both end the target's sessions, which is why the target is nobody logged in here.
const ROUTES: readonly RouteCase[] = [
  {
    method: 'POST',
    pattern: '/accounts/:id/role',
    allowed: ['administrator'],
    url: (fixture) => `/accounts/${fixture.targetUserId}/role`,
    fields: () => ({ role: 'administrator' }),
    allowedStatus: 303
  },
  {
    method: 'POST',
    pattern: '/accounts/:id/deactivate',
    allowed: ['administrator'],
    url: (fixture) => `/accounts/${fixture.targetUserId}/deactivate`,
    allowedStatus: 303
  },
  {
    method: 'POST',
    pattern: '/accounts/:id/reactivate',
    allowed: ['administrator'],
    url: (fixture) => `/accounts/${fixture.targetUserId}/reactivate`,
    allowedStatus: 303
  },
  {
    method: 'POST',
    pattern: '/rooms/:id',
    allowed: ['administrator'],
    url: (fixture) => `/rooms/${fixture.roomId}`,
    fields: () => ({ name: 'Ahorn Neu', position: '3' }),
    allowedStatus: 303
  },
  {
    method: 'POST',
    pattern: '/residents/:id/name',
    allowed: ['administrator'],
    url: (fixture) => `/residents/${fixture.residentId}/name`,
    fields: () => ({ firstName: 'Lina', familyName: 'Probestein' }),
    allowedStatus: 303
  },
  {
    method: 'GET',
    pattern: '/absences/residents/:residentId',
    allowed: STAFF,
    url: (fixture) => `/absences/residents/${fixture.residentId}`,
    allowedStatus: 200
  },
  {
    method: 'POST',
    pattern: '/absences/residents/:residentId',
    allowed: STAFF,
    url: (fixture) => `/absences/residents/${fixture.residentId}`,
    fields: (_fixture, as) => as === 'educator'
      ? { firstDate: '2027-01-20', lastDate: '2027-01-21' }
      : { firstDate: '2027-01-25', lastDate: '2027-01-26' },
    allowedStatus: 303
  },
  {
    // Cancelling the same range twice answers 303 both times ('unchanged').
    method: 'POST',
    pattern: '/absences/:absenceId/cancel',
    allowed: STAFF,
    url: (fixture) => `/absences/${fixture.absenceId}/cancel`,
    allowedStatus: 303
  },
  { method: 'GET', pattern: '/history', allowed: ['educator'], url: () => '/history', allowedStatus: 303 },
  {
    method: 'GET',
    pattern: '/history/:date',
    allowed: ['educator'],
    url: () => `/history/${PAST_DATE}`,
    allowedStatus: 200
  }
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

/** Everything a stage 4a route could change. */
async function snapshot(testApp: TestApp, fixture: Fixture) {
  const counts = await testApp.pool.query<Record<string, string>>(
    `SELECT (SELECT count(*) FROM rooms) AS rooms,
       (SELECT count(*) FROM residents) AS residents,
       (SELECT count(*) FROM users) AS users,
       (SELECT count(*) FROM sessions) AS sessions,
       (SELECT count(*) FROM attendance_marks) AS marks,
       (SELECT count(*) FROM attendance_corrections) AS corrections,
       (SELECT count(*) FROM excused_absences) AS absences,
       (SELECT count(*) FROM excused_absences WHERE cancelled_at IS NOT NULL) AS cancelled,
       (SELECT count(*) FROM audit_log WHERE action <> 'access.denied') AS audit`
  );
  const target = await testApp.pool.query<Record<string, unknown>>(
    'SELECT role, deactivated_at, updated_at FROM users WHERE id = $1',
    [fixture.targetUserId]
  );
  const resident = await testApp.pool.query<Record<string, unknown>>(
    `SELECT residents.first_name, residents.family_name, residents.room_id,
       rooms.name AS room_name, rooms.position AS room_position
     FROM residents JOIN rooms ON rooms.id = residents.room_id
     WHERE residents.id = $1`,
    [fixture.residentId]
  );
  return { counts: counts.rows[0], target: target.rows[0], resident: resident.rows[0] };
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
  session: LoggedIn | null,
  as: Role
): Promise<LightMyRequestResponse> {
  const cookies = session?.cookies ?? {};
  if (route.method === 'GET') return get(app, route.url(fixture), cookies);
  return postForm(app, route.url(fixture), cookies, {
    ...route.fields?.(fixture, as),
    ...(session ? { _csrf: session.csrfToken } : {})
  });
}

void test('stage 4a route access', async (t) => {
  const testApp = await buildTestApp({ now: () => NOW });
  t.after(() => testApp.close());
  const { app, pool } = testApp;

  const room = await createTestRoom(pool, 1, 'Ahorn');
  await createTestRoom(pool, 2, 'Birke');
  // The resident whose records the routes touch is the one logged in, so a
  // resident is refused even on their own record.
  const resident = await createTestResident(pool, {
    roomId: room.id,
    username: 'lina.beispiel',
    firstName: 'Lina',
    familyName: 'Beispiel'
  });
  const residentPassword = 'lina.beispiel-Passwort-2026';
  await pool.query(
    `UPDATE users SET password_hash = $2, must_change_password = false,
       temp_password_expires_at = NULL WHERE id = $1`,
    [resident.userId, await hashPassword(residentPassword)]
  );
  const users: Record<Role, { id: string }> = {
    administrator: await createUser(pool, { username: 'anna.verwaltung', role: 'administrator' }),
    educator: await createUser(pool, { username: 'erik.betreuer', role: 'educator' }),
    resident: { id: resident.userId }
  };
  const target = await createUser(pool, { username: 'ella.ziel', role: 'educator' });
  const sessions: Record<Role, LoggedIn> = {
    administrator: await login(app, 'anna.verwaltung', 'anna.verwaltung-Passwort-2026'),
    educator: await login(app, 'erik.betreuer', 'erik.betreuer-Passwort-2026'),
    resident: await login(app, 'lina.beispiel', residentPassword)
  };
  const absence = await recordAbsence(pool, {
    residentId: resident.id,
    firstDate: '2027-01-17',
    lastDate: '2027-01-18',
    actorId: users.educator.id,
    now: NOW
  });
  assert.equal(absence.kind, 'recorded');
  const fixture: Fixture = {
    targetUserId: target.id,
    roomId: room.id,
    residentId: resident.id,
    absenceId: absence.kind === 'recorded' ? absence.id : ''
  };

  await t.test('the table lists every route under /absences and /history', () => {
    const registered = registeredRoutes(app);
    // A change in Fastify's tree format must fail here rather than find nothing.
    assert.ok(registered.includes('GET /login'), 'the route tree could not be read');
    assert.ok(registered.includes('POST /accounts/:id/password-reset'), 'the route tree could not be read');

    const stage4a = registered.filter((key) => {
      const path = key.slice(key.indexOf(' ') + 1);
      return STAGE4A_PREFIXES.some((prefix) => path === prefix || path.startsWith(`${prefix}/`));
    });
    assert.ok(stage4a.length > 0, 'no route under /absences or /history was found');
    const table = ROUTES.map((route) => routeKey(route.method, route.pattern));
    assert.deepEqual(
      stage4a.filter((key) => !table.includes(key)),
      [],
      'a route under /absences or /history is missing from the access table'
    );
    assert.deepEqual(
      table.filter((key) => !registered.includes(key)),
      [],
      'the access table lists a route the app does not register'
    );
  });

  await t.test('every wrong role gets 403, changes nothing and is recorded', async () => {
    for (const route of ROUTES) {
      for (const role of ROLES.filter((candidate) => !route.allowed.includes(candidate))) {
        const label = `${role} ${route.method} ${route.pattern}`;
        const before = await snapshot(testApp, fixture);
        const deniedBefore = await deniedEntries(testApp, users[role].id, route.method, route.pattern);

        const response = await send(app, route, fixture, sessions[role], route.allowed[0]!);

        assert.equal(response.statusCode, 403, label);
        // The role refusal, not the CSRF refusal, which also answers 403.
        assert.match(response.body, FORBIDDEN, label);
        assert.deepEqual(await snapshot(testApp, fixture), before, `${label} changed the database`);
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
      const before = await snapshot(testApp, fixture);
      const response = await send(app, route, fixture, null, route.allowed[0]!);
      if (route.method === 'GET') {
        assert.equal(response.statusCode, 303, label);
        assert.equal(response.headers.location, '/login', label);
      } else {
        assert.equal(response.statusCode, 401, label);
      }
      assert.deepEqual(await snapshot(testApp, fixture), before, `${label} changed the database`);
    }
  });

  // Run last: these requests change data. They show that the refused requests
  // above used valid paths and bodies, so the 403 came from the role alone.
  await t.test('the allowed roles get through with the same paths and bodies', async () => {
    for (const route of ROUTES) {
      for (const role of route.allowed) {
        const response = await send(app, route, fixture, sessions[role], role);
        assert.equal(response.statusCode, route.allowedStatus, `${role} ${route.method} ${route.pattern}`);
      }
    }

    // The changes really happened.
    const targetRow = await pool.query<{ role: string; deactivated_at: Date | null }>(
      'SELECT role, deactivated_at FROM users WHERE id = $1',
      [target.id]
    );
    assert.deepEqual(targetRow.rows[0], { role: 'administrator', deactivated_at: null });
    const ranges = await pool.query<{ count: string; cancelled: string }>(
      `SELECT count(*) AS count, count(cancelled_at) AS cancelled
       FROM excused_absences WHERE resident_id = $1`,
      [resident.id]
    );
    assert.deepEqual(ranges.rows[0], { count: '3', cancelled: '1' });
    const views = await pool.query<{ count: string }>(
      "SELECT count(*) FROM audit_log WHERE action = 'history.viewed' AND actor_user_id = $1",
      [users.educator.id]
    );
    assert.equal(Number(views.rows[0]?.count), 1);
  });
});
