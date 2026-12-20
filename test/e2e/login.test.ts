import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { chromium } from 'playwright-core';
import type { Browser } from 'playwright-core';
import { createAccount } from '../../src/accounts/repository.ts';
import { buildTestApp, createUser } from '../helpers/app.ts';

/** Uses an installed browser, so nothing has to be downloaded. */
async function launchBrowser(): Promise<Browser> {
  try {
    return await chromium.launch({ channel: 'chrome' });
  } catch {
    return chromium.launch({ channel: 'msedge' });
  }
}

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

// The other tests build requests themselves, so they can't notice when the
// headers a browser really sends make the server refuse every form.
void test('people can use the forms in a real browser', async (t) => {
  const port = await freePort();
  const origin = `http://127.0.0.1:${port}`;
  const testApp = await buildTestApp({ env: { PUBLIC_ORIGIN: origin } });
  t.after(() => testApp.close());
  await testApp.app.listen({ host: '127.0.0.1', port });
  const browser = await launchBrowser();
  t.after(() => browser.close());

  await t.test('log in, reset a password and log out', async () => {
    const educator = await createUser(testApp.pool, { username: 'ella.browser', role: 'educator' });
    await createUser(testApp.pool, { username: 'rafi.browser', role: 'resident' });
    const page = await browser.newPage();
    await page.goto(`${origin}/`);
    await page.getByLabel('Benutzername').fill(educator.username);
    await page.getByLabel('Passwort').fill(educator.password);
    await page.getByRole('button', { name: 'Anmelden' }).click();
    await page.waitForURL(`${origin}/`);

    await page.goto(`${origin}/accounts`);
    await page.locator('form[action$="/password-reset"] button').click();
    assert.match(await page.locator('.temporary-password').innerText(), /^\S{6}-\S{6}-\S{6}$/);

    await page.getByRole('button', { name: 'Abmelden' }).click();
    await page.waitForURL(`${origin}/login`);
  });

  await t.test('a first login asks for a new password', async () => {
    const { temporaryPassword } = await createAccount(testApp.pool, { username: 'neu.browser', role: 'resident' });
    const page = await (await browser.newContext()).newPage();
    await page.goto(`${origin}/login`);
    await page.getByLabel('Benutzername').fill('neu.browser');
    await page.getByLabel('Passwort').fill(temporaryPassword);
    await page.getByRole('button', { name: 'Anmelden' }).click();
    await page.waitForURL(`${origin}/password`);
    await page.getByLabel('Neues Passwort').fill('vier Lampen im Garten');
    await page.getByRole('button', { name: 'Passwort speichern' }).click();
    await page.getByRole('heading', { name: 'Passwort geändert' }).waitFor();
    await page.goto(`${origin}/`);
    assert.equal(page.url(), `${origin}/`);
  });
});
