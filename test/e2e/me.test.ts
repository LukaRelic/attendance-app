import assert from 'node:assert/strict';
import test from 'node:test';
import type { Page } from 'playwright-core';
import { hashPassword } from '../../src/auth/passwords.ts';
import { buildTestApp } from '../helpers/app.ts';
import { freePort, launchBrowser } from '../helpers/browser.ts';
import { createTestResident, createTestRoom } from '../helpers/facility.ts';

// Design section 11: a resident reports leaving and returning in a real browser
// at phone size. The page has no scripts, so this also shows it works without
// JavaScript.

const MIN_TARGET = 44;

async function assertLayout(page: Page, where: string): Promise<void> {
  const widths = await page.evaluate(() => ({
    scroll: document.documentElement.scrollWidth,
    inner: window.innerWidth
  }));
  assert.ok(widths.scroll <= widths.inner, `${where}: horizontal scrolling (${widths.scroll} > ${widths.inner})`);

  const buttons = await page.locator('.report-button').all();
  assert.equal(buttons.length, 2, `${where}: both report buttons are shown`);
  for (const [index, button] of buttons.entries()) {
    const box = await button.boundingBox();
    assert.ok(box, `${where}: button ${index} is not visible`);
    assert.ok(
      box.width >= MIN_TARGET && box.height >= MIN_TARGET,
      `${where}: button ${index} is ${box.width} × ${box.height}`
    );
  }
}

void test('a resident reports leaving and returning in a real browser', async (t) => {
  const browser = await launchBrowser();
  t.after(() => browser.close());

  const port = await freePort();
  const origin = `http://127.0.0.1:${port}`;
  // 20:04 Vienna time; the clock moves on between the two taps.
  const clock = { now: new Date('2027-01-14T19:04:00Z') };
  const testApp = await buildTestApp({ now: () => clock.now, env: { PUBLIC_ORIGIN: origin } });
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  t.after(async () => {
    await context.close();
    await testApp.close();
  });
  await testApp.app.listen({ host: '127.0.0.1', port });
  const { pool } = testApp;

  const room = await createTestRoom(pool, 1, 'Ahorn');
  const username = 'lina.beispiel';
  const password = 'lina.beispiel-Passwort-2026';
  const resident = await createTestResident(pool, { roomId: room.id, username, firstName: 'Lina', familyName: 'Beispiel' });
  await pool.query(
    `UPDATE users SET password_hash = $2, must_change_password = false,
       temp_password_expires_at = NULL WHERE id = $1`,
    [resident.userId, await hashPassword(password)]
  );

  const page = await context.newPage();
  const status = () => page.locator('.me-status').innerText();
  const history = async () =>
    (await page.locator('.report-history li').allInnerTexts()).map((text) => text.replace(/\s+/g, ' ').trim());

  // 1. Log in and open "Mein Status" from the start page.
  await page.goto(`${origin}/login`);
  await page.getByLabel('Benutzername').fill(username);
  await page.getByLabel('Passwort').fill(password);
  await page.getByRole('button', { name: 'Anmelden' }).click();
  await page.waitForURL(`${origin}/`);
  await page.getByRole('link', { name: 'Mein Status' }).click();
  await page.waitForURL(`${origin}/me`);
  assert.equal((await status()).trim(), 'Noch keine Meldung');
  assert.equal(await page.locator('.report-history li').count(), 0);
  await assertLayout(page, 'before the first report');

  // 2. "Ich gehe".
  await page.getByRole('button', { name: 'Ich gehe', exact: true }).click();
  await page.waitForURL(`${origin}/me`);
  assert.equal((await status()).trim(), 'außer Haus, selbst gemeldet, 20:04');
  assert.deepEqual(await history(), ['Do., 14.01., 20:04: außer Haus, selbst gemeldet']);
  await assertLayout(page, 'after "Ich gehe"');

  // 3. "Ich bin zurück" a little later.
  clock.now = new Date('2027-01-14T19:41:00Z');
  await page.getByRole('button', { name: 'Ich bin zurück', exact: true }).click();
  await page.waitForURL(`${origin}/me`);
  assert.equal((await status()).trim(), 'zurück im Haus, selbst gemeldet, 20:41');
  assert.doesNotMatch(await status(), /bestätigt|anwesend/i);
  assert.deepEqual(await history(), [
    'Do., 14.01., 20:41: zurück im Haus, selbst gemeldet',
    'Do., 14.01., 20:04: außer Haus, selbst gemeldet'
  ]);
  await assertLayout(page, 'after "Ich bin zurück"');

  // What the server saved: two reports with the server's time, and no mark.
  const rows = await pool.query<{ state: string; reported_at: Date }>(
    'SELECT state, reported_at FROM presence_reports WHERE resident_id = $1 ORDER BY id',
    [resident.id]
  );
  assert.deepEqual(rows.rows.map((row) => [row.state, row.reported_at.toISOString()]), [
    ['left', '2027-01-14T19:04:00.000Z'],
    ['returned', '2027-01-14T19:41:00.000Z']
  ]);
  const marks = await pool.query<{ count: string }>('SELECT count(*) FROM attendance_marks');
  assert.equal(Number(marks.rows[0]?.count), 0);
});
