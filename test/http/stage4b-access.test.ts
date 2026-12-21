import assert from 'node:assert/strict';
import test from 'node:test';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import type { Role } from '../../src/accounts/repository.ts';
import { hashPassword } from '../../src/auth/passwords.ts';
import { buildTestApp, createUser, get, login, postForm } from '../helpers/app.ts';
import type { LoggedIn, TestApp } from '../helpers/app.ts';
import { createTestResident, createTestRoom } from '../helpers/facility.ts';

// Design section 10: every route added by stage 4b, refused for every role that
// is not allowed, with nothing changed, no file sent and the refusal recorded.

// 20:05 Vienna time on 14 March 2027.
const NOW = new Date('2027-03-14T19:05:00Z');
const ROLES: readonly Role[] = ['administrator', 'educator', 'resident'];
/** Every route whose path ends in one of these must be in the table. */
const STAGE4B_SUFFIXES = ['/export', '/erase'];
const FORBIDDEN = /Sie haben keine Berechtigung für diese Seite\./;
const TARGET_USERNAME = 'max.muster';

interface Fixture {
  /** A deactivated resident account, not the one logged in. */
  targetUserId: string;
}

interface RouteCase {
  method: 'GET' | 'POST';
  /** The pattern Fastify registers, as in `request.routeOptions.url`. */
  pattern: string;
  allowed: readonly Role[];
  url: (userId: string) => string;
  fields?: () => Record<string, string>;
  /** What the allowed roles get with this path and body, to show they are valid. */
  allowedStatus: number;
}

// The allowed requests run in this order: the erasure comes last.
const ROUTES: readonly RouteCase[] = [
  {
    method: 'POST',
    pattern: '/accounts/:id/export',
    allowed: ['administrator'],
    url: (id) => `/accounts/${id}/export`,
    allowedStatus: 200
  },
  {
    method: 'GET',
    pattern: '/accounts/:id/erase',
    allowed: ['administrator'],
    url: (id) => `/accounts/${id}/erase`,
    allowedStatus: 200
  },
  {
    method: 'POST',
    pattern: '/accounts/:id/erase',
    allowed: ['administrator'],
    url: (id) => `/accounts/${id}/erase`,
    fields: () => ({ username: TARGET_USERNAME }),
    allowedStatus: 303
  }
];

function routeKey(method: string, pattern: string): string {
  return `${method} ${pattern}`;
}

/**
 * Every method and full path the app registered, read from Fastify's route tree,
 * as in `stage4a-access.test.ts`. HEAD routes are Fastify's automatic copies of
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

/** Everything an export or an erasure could change. */
async function snapshot(testApp: TestApp, fixture: Fixture) {
  const counts = await testApp.pool.query<Record<string, string>>(
    `SELECT (SELECT count(*) FROM users) AS users,
       (SELECT count(*) FROM users WHERE erased_at IS NOT NULL) AS erased,
       (SELECT count(*) FROM residents) AS residents,
       (SELECT count(*) FROM sessions) AS sessions,
       (SELECT count(*) FROM attendance_marks) AS marks,
       (SELECT count(*) FROM presence_reports) AS reports,
       (SELECT count(*) FROM excused_absences) AS absences,
       (SELECT count(*) FROM audit_log WHERE action <> 'access.denied') AS audit`
  );
  const target = await testApp.pool.query<Record<string, unknown>>(
    'SELECT username, role, deactivated_at, erased_at, updated_at FROM users WHERE id = $1',
    [fixture.targetUserId]
  );
  return { counts: counts.rows[0], target: target.rows[0] };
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
  userId: string,
  session: LoggedIn | null
): Promise<LightMyRequestResponse> {
  const cookies = session?.cookies ?? {};
  if (route.method === 'GET') return get(app, route.url(userId), cookies);
  return postForm(app, route.url(userId), cookies, {
    ...route.fields?.(),
    ...(session ? { _csrf: session.csrfToken } : {})
  });
}

/** No export file: neither an attachment nor JSON. */
function assertNoFile(response: LightMyRequestResponse, label: string): void {
  assert.equal(response.headers['content-disposition'], undefined, `${label} sent an attachment`);
  assert.doesNotMatch(String(response.headers['content-type']), /json/, `${label} sent JSON`);
  assert.doesNotMatch(response.body, /auskunft-1/, `${label} sent an export`);
}

void test('stage 4b route access', async (t) => {
  const testApp = await buildTestApp({ now: () => NOW });
  t.after(() => testApp.close());
  const { app, pool } = testApp;

  const room = await createTestRoom(pool, 1, 'Ahorn');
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
  // The target is another resident in the same room, deactivated so it can be erased.
  const target = await createTestResident(pool, {
    roomId: room.id,
    username: TARGET_USERNAME,
    firstName: 'Max',
    familyName: 'Muster'
  });
  const users: Record<Role, { id: string }> = {
    administrator: await createUser(pool, { username: 'anna.verwaltung', role: 'administrator' }),
    educator: await createUser(pool, { username: 'erik.betreuer', role: 'educator' }),
    resident: { id: resident.userId }
  };
  await pool.query(
    `INSERT INTO attendance_marks (check_date, resident_id, state, version, marked_by, marked_at)
     VALUES ('2027-03-12', $1, 'present', 1, $2, '2027-03-12T19:10:00Z')`,
    [target.id, users.educator.id]
  );
  await pool.query(
    "INSERT INTO presence_reports (resident_id, state, reported_at) VALUES ($1, 'left', '2027-03-12T17:00:00Z')",
    [target.id]
  );
  await pool.query("UPDATE users SET deactivated_at = '2027-03-01T10:00:00Z' WHERE id = $1", [target.userId]);
  const sessions: Record<Role, LoggedIn> = {
    administrator: await login(app, 'anna.verwaltung', 'anna.verwaltung-Passwort-2026'),
    educator: await login(app, 'erik.betreuer', 'erik.betreuer-Passwort-2026'),
    resident: await login(app, 'lina.beispiel', residentPassword)
  };
  const fixture: Fixture = { targetUserId: target.userId };

  await t.test('the table lists every route ending in /export or /erase', () => {
    const registered = registeredRoutes(app);
    // A change in Fastify's tree format must fail here rather than find nothing.
    assert.ok(registered.includes('GET /login'), 'the route tree could not be read');
    assert.ok(registered.includes('POST /accounts/:id/password-reset'), 'the route tree could not be read');

    const stage4b = registered.filter((key) => STAGE4B_SUFFIXES.some((suffix) => key.endsWith(suffix)));
    assert.ok(stage4b.length > 0, 'no route ending in /export or /erase was found');
    const table = ROUTES.map((route) => routeKey(route.method, route.pattern));
    assert.deepEqual(
      stage4b.filter((key) => !table.includes(key)),
      [],
      'a route ending in /export or /erase is missing from the access table'
    );
    assert.deepEqual(
      table.filter((key) => !registered.includes(key)),
      [],
      'the access table lists a route the app does not register'
    );
  });

  await t.test('every wrong role gets 403, changes nothing, gets no file and is recorded', async () => {
    for (const route of ROUTES) {
      for (const role of ROLES.filter((candidate) => !route.allowed.includes(candidate))) {
        // Another person's account, and for the resident also their own.
        const targets = role === 'resident' ? [target.userId, resident.userId] : [target.userId];
        for (const userId of targets) {
          const label = `${role} ${route.method} ${route.url(userId === target.userId ? ':target' : ':own')}`;
          const before = await snapshot(testApp, fixture);
          const deniedBefore = await deniedEntries(testApp, users[role].id, route.method, route.pattern);

          const response = await send(app, route, userId, sessions[role]);

          assert.equal(response.statusCode, 403, label);
          // The role refusal, not the CSRF refusal, which also answers 403.
          assert.match(response.body, FORBIDDEN, label);
          assertNoFile(response, label);
          assert.doesNotMatch(response.body, /max\.muster|lina\.beispiel/, `${label} shows a username`);
          assert.deepEqual(await snapshot(testApp, fixture), before, `${label} changed the database`);
          // recordRefusal writes the same refusal once per 15 minutes, so the
          // resident's second request on a route finds the first one's entry.
          const first = userId === target.userId;
          assert.equal(
            await deniedEntries(testApp, users[role].id, route.method, route.pattern),
            first ? deniedBefore + 1 : deniedBefore,
            `${label} wrote no access.denied entry`
          );
          if (!first) assert.ok(deniedBefore >= 1, `${label} has no access.denied entry`);
        }
      }
    }
  });

  await t.test('without a session GET redirects to the login and POST gets 401', async () => {
    for (const route of ROUTES) {
      const label = `${route.method} ${route.pattern}`;
      const before = await snapshot(testApp, fixture);
      const response = await send(app, route, target.userId, null);
      if (route.method === 'GET') {
        assert.equal(response.statusCode, 303, label);
        assert.equal(response.headers.location, '/login', label);
      } else {
        assert.equal(response.statusCode, 401, label);
      }
      assertNoFile(response, label);
      assert.deepEqual(await snapshot(testApp, fixture), before, `${label} changed the database`);
    }
  });

  // Run last: the erasure removes the target. These requests show that the
  // refused requests above used valid paths and bodies, so the 403 came from
  // the role alone.
  await t.test('administrators get through with the same paths and bodies', async () => {
    for (const route of ROUTES) {
      for (const role of route.allowed) {
        const response = await send(app, route, target.userId, sessions[role]);
        const label = `${role} ${route.method} ${route.pattern}`;
        assert.equal(response.statusCode, route.allowedStatus, label);
        if (route.pattern.endsWith('/export')) {
          assert.match(String(response.headers['content-disposition']), /^attachment; filename="auskunft-/, label);
          assert.ok(response.body.includes(TARGET_USERNAME), `${label} sent the target's export`);
        }
      }
    }

    // The changes really happened.
    const exported = await pool.query(
      "SELECT 1 FROM audit_log WHERE action = 'account.exported' AND actor_user_id = $1 AND target_user_id = $2",
      [users.administrator.id, target.userId]
    );
    assert.equal(exported.rowCount, 1);
    const gone = await pool.query('SELECT 1 FROM users WHERE id = $1', [target.userId]);
    assert.equal(gone.rowCount, 0);
    const kept = await pool.query('SELECT 1 FROM users WHERE id = $1', [resident.userId]);
    assert.equal(kept.rowCount, 1);
  });
});
