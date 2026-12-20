import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildTestApp,
  createUser,
  get,
  login,
  postForm,
  postLogin,
  startLogin
} from '../helpers/app.ts';

void test('CSRF protection', async (t) => {
  let resetRuns = 0;
  const testApp = await buildTestApp({
    registerRoutes: (app) => {
      app.post('/test/change', { config: { access: ['resident', 'educator'] } }, () => {
        resetRuns += 1;
        return 'changed';
      });
    }
  });
  t.after(() => testApp.close());
  const { app, pool } = testApp;
  const resident = await createUser(pool, { username: 'lena.beispiel', role: 'resident' });
  const educator = await createUser(pool, { username: 'tom.muster', role: 'educator' });

  async function passwordHash(id: string): Promise<string> {
    const result = await pool.query<{ password_hash: string }>(
      'SELECT password_hash FROM users WHERE id = $1',
      [id]
    );
    return result.rows[0]?.password_hash ?? '';
  }

  async function count(table: 'audit_log' | 'login_failures' | 'sessions'): Promise<number> {
    const result = await pool.query<{ count: number }>(`SELECT count(*)::int AS count FROM ${table}`);
    return result.rows[0]?.count ?? 0;
  }

  await t.test('a POST with a valid token works', async () => {
    const session = await login(app, resident.username, resident.password);
    const response = await postForm(app, '/test/change', session.cookies, { _csrf: session.csrfToken });
    assert.equal(response.statusCode, 200);
    assert.equal(resetRuns, 1);
  });

  await t.test('a POST without a token gets 403 and changes nothing', async () => {
    const session = await login(app, resident.username, resident.password);
    const before = resetRuns;
    const hash = await passwordHash(resident.id);

    const route = await postForm(app, '/test/change', session.cookies, {});
    assert.equal(route.statusCode, 403);
    assert.match(route.body, /aus Sicherheitsgründen abgelehnt/);

    const password = await postForm(app, '/password', session.cookies, {
      current_password: resident.password,
      new_password: 'ein-neues-langes-Passwort'
    });
    assert.equal(password.statusCode, 403);

    const logout = await postForm(app, '/logout', session.cookies, {});
    assert.equal(logout.statusCode, 403);

    assert.equal(resetRuns, before);
    assert.equal(await passwordHash(resident.id), hash);
    assert.equal((await get(app, '/password', session.cookies)).statusCode, 200, 'session survives');
  });

  await t.test("a POST with another session's token gets 403 and changes nothing", async () => {
    const own = await login(app, resident.username, resident.password);
    const other = await login(app, educator.username, educator.password);
    const before = resetRuns;
    const hash = await passwordHash(resident.id);

    const route = await postForm(app, '/test/change', own.cookies, { _csrf: other.csrfToken });
    assert.equal(route.statusCode, 403);

    const password = await postForm(app, '/password', own.cookies, {
      _csrf: other.csrfToken,
      current_password: resident.password,
      new_password: 'ein-neues-langes-Passwort'
    });
    assert.equal(password.statusCode, 403);

    const logout = await postForm(app, '/logout', own.cookies, { _csrf: other.csrfToken });
    assert.equal(logout.statusCode, 403);

    assert.equal(resetRuns, before);
    assert.equal(await passwordHash(resident.id), hash);
    assert.equal((await get(app, '/password', own.cookies)).statusCode, 200, 'session survives');
  });

  await t.test('a POST with a foreign Origin gets 403 even with the right token', async () => {
    const session = await login(app, resident.username, resident.password);
    const before = resetRuns;
    const foreign = { origin: 'https://angreifer.example' };

    const route = await postForm(app, '/test/change', session.cookies, { _csrf: session.csrfToken }, foreign);
    assert.equal(route.statusCode, 403);
    const logout = await postForm(app, '/logout', session.cookies, { _csrf: session.csrfToken }, foreign);
    assert.equal(logout.statusCode, 403);
    assert.equal(resetRuns, before);
    assert.equal((await get(app, '/password', session.cookies)).statusCode, 200, 'session survives');

    const sameOrigin = await postForm(
      app,
      '/test/change',
      session.cookies,
      { _csrf: session.csrfToken },
      { origin: testApp.config.publicOrigin }
    );
    assert.equal(sameOrigin.statusCode, 200);
  });

  await t.test('a login POST without the pre-login token gets 403 without checking the password', async () => {
    const auditBefore = await count('audit_log');
    const failuresBefore = await count('login_failures');
    const sessionsBefore = await count('sessions');
    const start = await startLogin(app);

    const missing = await postLogin(app, start.cookies, {
      username: resident.username,
      password: resident.password
    });
    assert.equal(missing.statusCode, 403);

    const noCookie = await postLogin(app, {}, {
      username: resident.username,
      password: resident.password,
      _csrf: start.csrfToken
    });
    assert.equal(noCookie.statusCode, 403);

    const wrong = await postLogin(app, start.cookies, {
      username: resident.username,
      password: resident.password,
      _csrf: 'A'.repeat(43)
    });
    assert.equal(wrong.statusCode, 403);

    const foreign = await app.inject({
      method: 'POST',
      url: '/login',
      headers: {
        cookie: `csrf=${start.cookies.csrf}`,
        'content-type': 'application/x-www-form-urlencoded',
        origin: 'https://angreifer.example'
      },
      payload: new URLSearchParams({
        username: resident.username,
        password: resident.password,
        _csrf: start.csrfToken
      }).toString()
    });
    assert.equal(foreign.statusCode, 403);

    for (const response of [missing, noCookie, wrong, foreign]) {
      assert.equal(response.cookies.find((cookie) => cookie.name === 'session'), undefined);
    }
    // Nothing was checked or recorded: no audit entry, no failure row, no session.
    assert.equal(await count('audit_log'), auditBefore);
    assert.equal(await count('login_failures'), failuresBefore);
    assert.equal(await count('sessions'), sessionsBefore);
  });
});
