import assert from 'node:assert/strict';
import test from 'node:test';
import type { FastifyInstance } from 'fastify';
import type { Role } from '../../src/accounts/repository.ts';
import { buildTestApp, createUser, get, login, postForm } from '../helpers/app.ts';
import type { TestApp } from '../helpers/app.ts';

const ranRoutes: string[] = [];

function registerRoleRoutes(app: FastifyInstance): void {
  const routes: [string, Role[]][] = [
    ['administrator', ['administrator']],
    ['educator', ['educator']],
    ['resident', ['resident']],
    ['staff', ['administrator', 'educator']]
  ];
  for (const [name, roles] of routes) {
    app.get(`/test/${name}`, { config: { access: roles } }, () => {
      ranRoutes.push(`GET ${name}`);
      return `ok ${name}`;
    });
    app.post(`/test/${name}`, { config: { access: roles } }, () => {
      ranRoutes.push(`POST ${name}`);
      return `ok ${name}`;
    });
  }
}

interface AuditRow {
  action: string;
  actor_user_id: string | null;
  target_user_id: string | null;
  details: Record<string, unknown>;
}

async function auditEntries(testApp: TestApp, action: string): Promise<AuditRow[]> {
  const result = await testApp.pool.query<AuditRow>(
    'SELECT action, actor_user_id, target_user_id, details FROM audit_log WHERE action = $1 ORDER BY id',
    [action]
  );
  return result.rows;
}

void test('access control with sessions and roles from the database', async (t) => {
  const testApp = await buildTestApp({ registerRoutes: registerRoleRoutes });
  t.after(() => testApp.close());
  const { app, pool } = testApp;

  const users = {
    administrator: await createUser(pool, { username: 'anna.admin', role: 'administrator' }),
    educator: await createUser(pool, { username: 'erik.erzieher', role: 'educator' }),
    resident: await createUser(pool, { username: 'rosa.bewohner', role: 'resident' })
  };

  await t.test('the helper logs in as each role with one call', async () => {
    for (const user of Object.values(users)) {
      const session = await login(app, user.username, user.password);
      assert.equal(session.location, '/');
      assert.ok(session.sessionToken.length >= 43);
      assert.ok(session.csrfToken.length >= 43);
    }
  });

  await t.test('without a session, GET redirects to /login and POST gets 401', async () => {
    ranRoutes.length = 0;
    for (const name of ['administrator', 'educator', 'resident', 'staff']) {
      const page = await get(app, `/test/${name}`);
      assert.equal(page.statusCode, 303);
      assert.equal(page.headers.location, '/login');

      const post = await postForm(app, `/test/${name}`, {}, { _csrf: 'x' });
      assert.equal(post.statusCode, 401);
      assert.match(post.body, /Bitte melden Sie sich an/);
    }
    const unknownCookie = await get(app, '/test/resident', { session: 'invented-session-token' });
    assert.equal(unknownCookie.statusCode, 303);
    assert.deepEqual(ranRoutes, []);
  });

  await t.test('each role reaches its own routes only; refusals are 403 and audited', async () => {
    const allowed: Record<Role, string[]> = {
      administrator: ['administrator', 'staff'],
      educator: ['educator', 'staff'],
      resident: ['resident']
    };
    for (const [role, user] of Object.entries(users) as [Role, typeof users.resident][]) {
      const session = await login(app, user.username, user.password);
      for (const name of ['administrator', 'educator', 'resident', 'staff']) {
        ranRoutes.length = 0;
        const page = await get(app, `/test/${name}`, session.cookies);
        const post = await postForm(app, `/test/${name}`, session.cookies, { _csrf: session.csrfToken });
        if (allowed[role].includes(name)) {
          assert.equal(page.statusCode, 200, `${role} GET ${name}`);
          assert.equal(post.statusCode, 200, `${role} POST ${name}`);
          assert.deepEqual(ranRoutes, [`GET ${name}`, `POST ${name}`]);
        } else {
          assert.equal(page.statusCode, 403, `${role} GET ${name}`);
          assert.equal(post.statusCode, 403, `${role} POST ${name}`);
          assert.match(page.body, /Zugriff verweigert/);
          assert.deepEqual(ranRoutes, []);
        }
      }
    }

    const denied = await auditEntries(testApp, 'access.denied');
    const residentDenials = denied.filter((entry) => entry.actor_user_id === users.resident.id);
    assert.deepEqual(
      residentDenials.map((entry) => entry.details).slice(0, 2),
      [{ method: 'GET', route: '/test/administrator' }, { method: 'POST', route: '/test/administrator' }]
    );
    // Three denied routes for the resident, two for each staff role, GET and POST each.
    assert.equal(denied.length, (3 + 2 + 2) * 2);
  });

  await t.test('a role changed in the database takes effect on the next request', async () => {
    const session = await login(app, users.educator.username, users.educator.password);
    assert.equal((await get(app, '/test/educator', session.cookies)).statusCode, 200);

    await pool.query(`UPDATE users SET role = 'resident' WHERE id = $1`, [users.educator.id]);
    const refused = await get(app, '/test/educator', session.cookies);
    assert.equal(refused.statusCode, 403);
    assert.equal((await get(app, '/test/resident', session.cookies)).statusCode, 200);

    const denied = await auditEntries(testApp, 'access.denied');
    const last = denied.at(-1);
    assert.equal(last?.actor_user_id, users.educator.id);
    assert.deepEqual(last?.details, { method: 'GET', route: '/test/educator' });

    await pool.query(`UPDATE users SET role = 'educator' WHERE id = $1`, [users.educator.id]);
  });

  await t.test('the audit entry stores the route pattern, never the actual URL', async () => {
    const session = await login(app, users.resident.username, users.resident.password);
    const response = await get(app, '/test/administrator?name=invented-query', session.cookies);
    assert.equal(response.statusCode, 403);
    const denied = await auditEntries(testApp, 'access.denied');
    // The first test already caused this refusal, so it isn't recorded again.
    assert.equal(denied.filter((entry) => entry.actor_user_id === users.resident.id
      && entry.details.method === 'GET' && entry.details.route === '/test/administrator').length, 1);
    assert.doesNotMatch(JSON.stringify(denied), /invented-query/);
  });
});
