import assert from 'node:assert/strict';
import test from 'node:test';
import type { LightMyRequestResponse } from 'fastify';
import {
  buildTestApp,
  createUser,
  get,
  login,
  postForm,
  postLogin,
  startLogin
} from '../helpers/app.ts';

function temporaryPasswordFrom(response: LightMyRequestResponse): string {
  const match = /<strong class="temporary-password">([^<]+)<\/strong>/.exec(response.body);
  if (!match?.[1]) throw new Error('No temporary password on the page');
  return match[1];
}

void test('the application log contains no usernames, passwords, cookies or tokens', async (t) => {
  const testApp = await buildTestApp({
    registerRoutes: (app) => {
      app.get('/test/failure', { config: { access: ['administrator', 'educator', 'resident'] } }, (request) => {
        // The error message carries personal data on purpose; it must not reach the log.
        throw new Error(`failure for ${request.user?.username ?? ''}`);
      });
    }
  });
  t.after(() => testApp.close());
  const { app, pool } = testApp;

  const secrets = new Set<string>();
  const admin = await createUser(pool, { username: 'admin.lotte', role: 'administrator' });
  const educator = await createUser(pool, { username: 'erz.moritz', role: 'educator' });
  const resident = await createUser(pool, { username: 'bew.nele', role: 'resident' });
  for (const user of [admin, educator, resident]) {
    secrets.add(user.username);
    secrets.add(user.password);
  }

  // A failed login with a typed password, then successful logins.
  const start = await startLogin(app);
  const wrongPassword = 'falsches-Passwort-123';
  secrets.add(wrongPassword);
  secrets.add(start.csrfToken);
  for (const value of Object.values(start.cookies)) secrets.add(value);
  const failed = await postLogin(app, start.cookies, {
    username: resident.username,
    password: wrongPassword,
    _csrf: start.csrfToken
  });
  assert.equal(failed.statusCode, 401);

  const adminSession = await login(app, admin.username, admin.password);
  const educatorSession = await login(app, educator.username, educator.password);
  for (const session of [adminSession, educatorSession]) {
    secrets.add(session.sessionToken);
    secrets.add(session.csrfToken);
    for (const value of Object.values(session.cookies)) secrets.add(value);
  }

  // An account creation.
  const newUsername = 'neu.ole';
  secrets.add(newUsername);
  const created = await postForm(app, '/accounts', adminSession.cookies, {
    username: newUsername,
    role: 'resident',
    _csrf: adminSession.csrfToken
  });
  assert.equal(created.statusCode, 200);
  secrets.add(temporaryPasswordFrom(created));

  // A reset by an educator.
  const reset = await postForm(app, `/accounts/${resident.id}/password-reset`, educatorSession.cookies, {
    _csrf: educatorSession.csrfToken
  });
  assert.equal(reset.statusCode, 200);
  secrets.add(temporaryPasswordFrom(reset));

  // A forced server error.
  const failure = await get(app, '/test/failure', adminSession.cookies);
  assert.equal(failure.statusCode, 500);
  assert.match(failure.body, /Ein unerwarteter Fehler ist aufgetreten/);
  assert.ok(!failure.body.includes(admin.username));
  assert.doesNotMatch(failure.body, /\bat .*\.ts:\d+/);

  const lines = testApp.logs();
  assert.ok(lines.length > 0);
  assert.ok(lines.some((line) => line.includes('"statusCode":500')));
  // Cleared cookies have the value ''; they hold nothing to leak.
  secrets.delete('');
  assert.ok(secrets.size >= 15);
  for (const secret of secrets) {
    assert.ok(secret.length >= 6, 'every secret is long enough to be a meaningful search');
    lines.forEach((line, index) => {
      assert.ok(!line.includes(secret), `log line ${index} contains a secret value`);
    });
  }
});
