import assert from 'node:assert/strict';
import test from 'node:test';
import { loadConfig } from '../../src/config.ts';

void test('requires DATABASE_URL without exposing its value', () => {
  assert.throws(
    () => loadConfig({ NODE_ENV: 'test', SECRET: 'invented-secret-value' }),
    (error: unknown) => {
      assert(error instanceof Error);
      assert.match(error.message, /DATABASE_URL/);
      assert.doesNotMatch(error.message, /invented-secret-value/);
      return true;
    }
  );
});

void test('uses the documented development defaults', () => {
  assert.deepEqual(loadConfig({
    DATABASE_URL: 'postgres://example.invalid/attendance',
    NODE_ENV: 'development'
  }), {
    databaseUrl: 'postgres://example.invalid/attendance',
    port: 3000,
    host: '127.0.0.1',
    nodeEnv: 'development',
    publicOrigin: 'http://localhost:3000',
    cookieSecure: false,
    trustProxy: false
  });
});

void test('requires PUBLIC_ORIGIN in production and defaults secure cookies on', () => {
  assert.throws(
    () => loadConfig({ DATABASE_URL: 'postgres://example.invalid/attendance' }),
    /PUBLIC_ORIGIN/
  );
  assert.deepEqual(
    loadConfig({
      DATABASE_URL: 'postgres://example.invalid/attendance',
      PUBLIC_ORIGIN: 'https://example.invalid'
    }),
    {
      databaseUrl: 'postgres://example.invalid/attendance',
      port: 3000,
      host: '127.0.0.1',
      nodeEnv: 'production',
      publicOrigin: 'https://example.invalid',
      cookieSecure: true,
      trustProxy: false
    }
  );
});

void test('rejects invalid environment values without including them in errors', () => {
  assert.throws(
    () => loadConfig({
      DATABASE_URL: 'postgres://example.invalid/attendance',
      NODE_ENV: 'staging'
    }),
    /NODE_ENV/
  );
  assert.throws(
    () => loadConfig({
      DATABASE_URL: 'postgres://example.invalid/attendance',
      NODE_ENV: 'test',
      PORT: 'secret'
    }),
    (error: unknown) => {
      assert(error instanceof Error);
      assert.match(error.message, /PORT/);
      assert.doesNotMatch(error.message, /secret/);
      return true;
    }
  );
});

void test('TRUST_PROXY takes the number of proxies and refuses to trust every address', () => {
  const load = (value: string) => loadConfig({
    DATABASE_URL: 'postgres://example.invalid/attendance', NODE_ENV: 'test', TRUST_PROXY: value
  }).trustProxy;
  assert.equal(load('false'), false);
  assert.equal(load('1'), 1);
  for (const value of ['true', '0', '10', '']) assert.throws(() => load(value), /TRUST_PROXY/);
});
