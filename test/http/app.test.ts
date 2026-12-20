import assert from 'node:assert/strict';
import { Writable } from 'node:stream';
import test from 'node:test';
import type { FastifyInstance } from 'fastify';
import { loadConfig } from '../../src/config.ts';
import { buildApp } from '../../src/http/app.ts';
import { render } from '../../src/http/render.ts';
import type { AppOptions } from '../../src/http/app.ts';

function config(secure = false) {
  return loadConfig({
    DATABASE_URL: 'postgres://example.invalid/attendance',
    NODE_ENV: 'test',
    ...(secure ? { COOKIE_SECURE: 'true' } : {})
  });
}

function captureLogs(): { stream: Writable; lines: () => string[] } {
  const chunks: Buffer[] = [];
  const stream = new Writable({
    write(chunk: Buffer, _encoding, callback) {
      chunks.push(Buffer.from(chunk));
      callback();
    }
  });
  return {
    stream,
    lines: () => Buffer.concat(chunks).toString('utf8').trim().split('\n').filter(Boolean)
  };
}

function quietLogStream(): Writable {
  return new Writable({
    write(_chunk, _encoding, callback) {
      callback();
    }
  });
}

function buildTestApp(options: Partial<AppOptions> = {}): Promise<FastifyInstance> {
  return buildApp({
    config: config(),
    logStream: quietLogStream(),
    ...options
  });
}

function closeAfter(testContext: test.TestContext, app: FastifyInstance): void {
  testContext.after(async () => {
    await app.close();
  });
}

function registerHtmlPage(instance: FastifyInstance): void {
  instance.get('/page', { config: { access: 'public' } }, (_request, reply) =>
    render(reply, 'error', { title: 'Fehler', message: 'Beispiel' }));
}

void test('GET / needs a session; pages are German HTML; static CSS is served', async (context) => {
  const app = await buildTestApp({ registerRoutes: registerHtmlPage });
  closeAfter(context, app);

  // The start page is for logged-in users of every role (design section 12).
  const home = await app.inject({ method: 'GET', url: '/' });
  assert.equal(home.statusCode, 303);
  assert.equal(home.headers.location, '/login');

  const page = await app.inject({ method: 'GET', url: '/page' });
  assert.equal(page.statusCode, 200);
  assert.equal(page.headers['strict-transport-security'], undefined);
  assert.match(page.body, /<html lang="de">/);

  const stylesheet = await app.inject({ method: 'GET', url: '/static/app.css' });
  assert.equal(stylesheet.statusCode, 200);
  assert.match(stylesheet.headers['content-type'] ?? '', /text\/css/);
  assert.match(stylesheet.body, /font-family: system-ui/);
});

void test('security headers are applied to HTML and the stylesheet', async (context) => {
  const app = await buildTestApp({ config: config(true), registerRoutes: registerHtmlPage });
  closeAfter(context, app);

  for (const url of ['/page', '/static/app.css']) {
    const response = await app.inject({ method: 'GET', url });
    assert.equal(
      response.headers['content-security-policy'],
      "default-src 'none'; style-src 'self'; img-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'"
    );
    assert.equal(response.headers['x-content-type-options'], 'nosniff');
    assert.equal(response.headers['referrer-policy'], 'no-referrer');
    assert.equal(response.headers['strict-transport-security'], 'max-age=31536000');
    if (url === '/page') assert.equal(response.headers['cache-control'], 'no-store');
    else assert.equal(response.headers['cache-control'], undefined);
  }
});

void test('the generic error page hides thrown errors and logs route metadata only', async (context) => {
  const logs = captureLogs();
  const app = await buildTestApp({
    logStream: logs.stream,
    registerRoutes: (instance) => {
      instance.get('/failure/:id', { config: { access: 'public' } }, () => {
        throw new Error('invented private error detail');
      });
    }
  });
  closeAfter(context, app);

  const response = await app.inject({ method: 'GET', url: '/failure/example-secret' });
  assert.equal(response.statusCode, 500);
  assert.match(response.body, /Ein unerwarteter Fehler ist aufgetreten/);
  assert.doesNotMatch(response.body, /invented private error detail|stack|example-secret/);
  assert.match(response.headers['content-security-policy'] ?? '', /frame-ancestors 'none'/);
  assert.equal(response.headers['cache-control'], 'no-store');

  const entries = logs.lines().map((line) => JSON.parse(line) as {
    req?: Record<string, unknown>;
    res?: Record<string, unknown>;
  });
  assert.ok(entries.length > 0);
  for (const entry of entries) {
    if (entry.req) assert.deepEqual(Object.keys(entry.req).sort(), ['method', 'route']);
    if (entry.res) assert.deepEqual(Object.keys(entry.res), ['statusCode']);
  }
  assert.ok(entries.some((entry) => entry.req?.route === '/failure/:id'));
});

void test('Eta escapes hostile text rendered through a real template', async (context) => {
  const hostile = '<script>alert(1)</script>';
  const app = await buildTestApp({
    registerRoutes: (instance) => {
      instance.get('/hostile', { config: { access: 'public' } }, (_request, reply) =>
        render(reply, 'error', { title: 'Fehler', message: hostile }));
    }
  });
  closeAfter(context, app);

  const response = await app.inject({ method: 'GET', url: '/hostile' });
  assert.equal(response.statusCode, 200);
  assert.match(response.body, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.doesNotMatch(response.body, /<script>alert/);
});

void test('public routes run; protected routes without a session redirect GET and refuse POST with 401', async (context) => {
  let protectedRouteRan = false;
  const app = await buildTestApp({
    registerRoutes: (instance) => {
      instance.get('/public', { config: { access: 'public' } }, () => 'public');
      instance.get('/protected', { config: { access: ['resident'] } }, () => {
        protectedRouteRan = true;
        return 'protected';
      });
      instance.post('/protected', { config: { access: ['resident'] } }, () => {
        protectedRouteRan = true;
        return 'protected';
      });
    }
  });
  closeAfter(context, app);

  const publicResponse = await app.inject({ method: 'GET', url: '/public' });
  assert.equal(publicResponse.statusCode, 200);
  assert.equal(publicResponse.body, 'public');

  const protectedResponse = await app.inject({ method: 'GET', url: '/protected' });
  assert.equal(protectedResponse.statusCode, 303);
  assert.equal(protectedResponse.headers.location, '/login');

  const protectedPost = await app.inject({ method: 'POST', url: '/protected' });
  assert.equal(protectedPost.statusCode, 401);
  assert.equal(protectedRouteRan, false);
});

void test('buildApp rejects routes with missing or invalid access declarations', async () => {
  await assert.rejects(() => buildTestApp({
    registerRoutes: (app) => {
      app.get('/missing-access', () => 'unreachable');
    }
  }), /valid config\.access/);

  await assert.rejects(() => buildTestApp({
    registerRoutes: (app) => {
      app.get('/invalid-access', { config: { access: ['unknown'] as never } }, () => 'unreachable');
    }
  }), /valid config\.access/);
});
