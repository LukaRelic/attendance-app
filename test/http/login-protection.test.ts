import assert from 'node:assert/strict';
import test from 'node:test';
import type { Pool } from 'pg';
import { issueTemporaryPassword } from '../../src/accounts/repository.ts';
import { withTransaction } from '../../src/db/pool.ts';
import { buildApp } from '../../src/http/app.ts';
import { buildTestApp, createUser, get, login, postForm, postLogin, responseCookies, startLogin } from '../helpers/app.ts';
import type { TestApp } from '../helpers/app.ts';

async function attempt(
  { app }: Pick<TestApp, 'app'>, username: string, password: string, cookies: Record<string, string> = {}
) {
  const start = await startLogin(app, cookies);
  return postLogin(app, start.cookies, { username, password, _csrf: start.csrfToken });
}

/** Runs `action` once, right before the next transaction starts. */
function poolWithInterruption(pool: Pool) {
  const interruption: { action?: () => Promise<void> } = {};
  const wrapped = new Proxy(pool, {
    get(target, key) {
      if (key === 'connect') {
        return async () => {
          const { action } = interruption;
          if (action) {
            delete interruption.action;
            await action();
          }
          return target.connect();
        };
      }
      const value: unknown = Reflect.get(target, key);
      return typeof value === 'function' ? value.bind(target) as unknown : value;
    }
  });
  return { wrapped, interruption };
}

void test('guessing many passwords at once does not get past the limit', async (t) => {
  const testApp = await buildTestApp();
  t.after(() => testApp.close());
  const user = await createUser(testApp.pool, { username: 'vera.viele', role: 'resident' });
  const statuses = (await Promise.all(Array.from({ length: 40 }, (_, index) =>
    attempt(testApp, user.username, `falsches-Passwort-${index}`)))).map(({ statusCode }) => statusCode);
  assert.equal(statuses.filter((status) => status === 401).length, 10);
  assert.equal(statuses.filter((status) => status === 429).length, 30);
});

void test('wrong passwords from elsewhere do not lock out a known device', async (t) => {
  const testApp = await buildTestApp();
  t.after(() => testApp.close());
  const educator = await createUser(testApp.pool, { username: 'emil.tablet', role: 'educator' });
  const other = await createUser(testApp.pool, { username: 'olga.andere', role: 'resident' });

  const first = responseCookies(await attempt(testApp, educator.username, educator.password));
  const device = { device: first.device ?? '' };
  assert.match(device.device, /^[A-Za-z0-9_-]{43}$/);
  for (let index = 0; index < 10; index += 1) await attempt(testApp, educator.username, `falsch-${index}`);

  assert.equal((await attempt(testApp, educator.username, educator.password)).statusCode, 429);
  assert.equal((await attempt(testApp, educator.username, educator.password, device)).statusCode, 303);

  // Being known for one account means nothing for another.
  for (let index = 0; index < 10; index += 1) await attempt(testApp, other.username, `falsch-${index}`);
  assert.equal((await attempt(testApp, other.username, other.password, device)).statusCode, 429);

  // A known device can't guess without a limit either.
  for (let index = 0; index < 10; index += 1) {
    assert.equal((await attempt(testApp, educator.username, `falsch-${index}`, device)).statusCode, 401);
  }
  assert.equal((await attempt(testApp, educator.username, educator.password, device)).statusCode, 429);

  const stored = await testApp.pool.query<{ row: string }>('SELECT row_to_json(d)::text AS row FROM known_devices d');
  assert.ok(stored.rows.every(({ row }) => !row.includes(device.device)));
});

void test('a device cookie that the server never issued is replaced', async (t) => {
  const testApp = await buildTestApp();
  t.after(() => testApp.close());
  const user = await createUser(testApp.pool, { username: 'petra.plan', role: 'resident' });
  const planted = 'P'.repeat(43);
  const issued = responseCookies(await attempt(testApp, user.username, user.password, { device: planted }));
  assert.ok(issued.device);
  assert.notEqual(issued.device, planted);
});

void test('a password reset wins over a login or password change at the same moment', async (t) => {
  const testApp = await buildTestApp();
  t.after(() => testApp.close());
  const { pool, config } = testApp;
  const { wrapped, interruption } = poolWithInterruption(pool);
  const app = await buildApp({ config, pool: wrapped, logStream: { write() {} } as never });
  t.after(() => app.close());
  const reset = (id: string) => async () => {
    await withTransaction(pool, (client) => issueTemporaryPassword(client, id));
  };

  const atLogin = await createUser(pool, { username: 'lina.login', role: 'educator' });
  const start = await startLogin(app);
  // The first transaction of a login counts the attempt. The second starts the session.
  interruption.action = () => {
    interruption.action = reset(atLogin.id);
    return Promise.resolve();
  };
  const refused = await postLogin(app, start.cookies, {
    username: atLogin.username, password: atLogin.password, _csrf: start.csrfToken
  });
  assert.equal(refused.statusCode, 401);
  assert.equal((await pool.query('SELECT 1 FROM sessions WHERE user_id = $1', [atLogin.id])).rowCount, 0);

  const atChange = await createUser(pool, { username: 'carl.change', role: 'educator' });
  const session = await login(app, atChange.username, atChange.password);
  interruption.action = () => {
    interruption.action = reset(atChange.id);
    return Promise.resolve();
  };
  const change = await postForm(app, '/password', session.cookies, {
    current_password: atChange.password, new_password: 'ein ganz anderes Passwort', _csrf: session.csrfToken
  });
  assert.equal(change.statusCode, 303);
  assert.equal(change.headers.location, '/login');
  const account = await pool.query<{ must_change_password: boolean }>(
    'SELECT must_change_password FROM users WHERE id = $1', [atChange.id]
  );
  assert.equal(account.rows[0]?.must_change_password, true);
});

void test('wrong current passwords are limited and audited', async (t) => {
  const testApp = await buildTestApp();
  t.after(() => testApp.close());
  const user = await createUser(testApp.pool, { username: 'wim.wechsel', role: 'resident' });
  const session = await login(testApp.app, user.username, user.password);
  const change = (current: string) => postForm(testApp.app, '/password', session.cookies, {
    current_password: current, new_password: 'ein ganz anderes Passwort', _csrf: session.csrfToken
  });
  for (let index = 0; index < 10; index += 1) assert.equal((await change(`falsch-${index}`)).statusCode, 400);
  assert.equal((await change(user.password)).statusCode, 429);
  const entries = await testApp.pool.query<{ action: string; count: number }>(
    `SELECT action, count(*)::int AS count FROM audit_log WHERE action LIKE 'password.%' GROUP BY action ORDER BY action`
  );
  assert.deepEqual(entries.rows, [
    { action: 'password.change_failed', count: 10 },
    { action: 'password.rate_limited', count: 1 }
  ]);
});

void test('repeated refusals add one audit entry', async (t) => {
  const testApp = await buildTestApp();
  t.after(() => testApp.close());
  const user = await createUser(testApp.pool, { username: 'rudi.refused', role: 'resident' });
  const session = await login(testApp.app, user.username, user.password);
  const responses = await Promise.all(Array.from({ length: 30 }, () => get(testApp.app, '/accounts', session.cookies)));
  assert.ok(responses.every(({ statusCode }) => statusCode === 403));
  const entries = await testApp.pool.query(`SELECT 1 FROM audit_log WHERE action = 'access.denied'`);
  assert.equal(entries.rowCount, 1);
});

void test('behind one proxy, invented forwarded addresses do not avoid the address limit', async (t) => {
  const testApp = await buildTestApp({ env: { TRUST_PROXY: '1' } });
  t.after(() => testApp.close());
  await testApp.pool.query(
    `INSERT INTO login_failures (key_hash)
     SELECT sha256(convert_to('ip:198.51.100.7', 'UTF8')) FROM generate_series(1, 100)`
  );
  const start = await startLogin(testApp.app);
  const send = (forwarded: string) => postForm(testApp.app, '/login', start.cookies, {
    username: 'niemand.hier', password: 'irgendein-Passwort', _csrf: start.csrfToken
  }, { 'x-forwarded-for': forwarded });
  // The proxy adds the real address at the end.
  assert.equal((await send('203.0.113.1, 198.51.100.7')).statusCode, 429);
  assert.equal((await send('198.51.100.8')).statusCode, 401);
});
