import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import type { BrowserContext, Page } from 'playwright-core';
import { buildTestApp, createUser } from '../helpers/app.ts';
import type { TestApp, TestUser } from '../helpers/app.ts';
import { freePort, launchBrowser } from '../helpers/browser.ts';
import { createTestResident, createTestRoom } from '../helpers/facility.ts';

// Task 6.3: at 1024 × 768, an administrator opens a deactivated resident's
// erasure page, downloads the export, erases the resident and sees the account
// gone from the list, all without horizontal scrolling. The pages have no scripts.

const NOW = new Date('2027-03-14T19:05:00Z'); // 20:05 Vienna time
const TARGET = 'max.muster';
const OTHER = 'lina.beispiel';

async function assertNoHorizontalScroll(page: Page, where: string): Promise<void> {
  const widths = await page.evaluate(() => ({
    scroll: document.documentElement.scrollWidth,
    inner: window.innerWidth
  }));
  assert.ok(widths.scroll <= widths.inner, `${where}: horizontal scrolling (${widths.scroll} > ${widths.inner})`);
}

async function logIn(page: Page, origin: string, user: TestUser): Promise<void> {
  await page.goto(`${origin}/login`);
  await page.getByLabel('Benutzername').fill(user.username);
  await page.getByLabel('Passwort').fill(user.password);
  await page.getByRole('button', { name: 'Anmelden' }).click();
}

async function startApp(): Promise<{ testApp: TestApp; origin: string }> {
  const port = await freePort();
  const origin = `http://127.0.0.1:${port}`;
  const testApp = await buildTestApp({ now: () => NOW, env: { PUBLIC_ORIGIN: origin } });
  try {
    await testApp.app.listen({ host: '127.0.0.1', port });
  } catch (error) {
    await testApp.close();
    throw error;
  }
  return { testApp, origin };
}

void test('an administrator exports and erases a deactivated resident in a real browser', async (t) => {
  const browser = await launchBrowser();
  t.after(() => browser.close());
  const { testApp, origin } = await startApp();
  const context = await browser.newContext({ viewport: { width: 1024, height: 768 }, acceptDownloads: true });
  try {
    await eraseInBrowser(testApp, origin, context);
  } finally {
    await context.close();
    await testApp.close();
  }
});

async function eraseInBrowser(testApp: TestApp, origin: string, context: BrowserContext): Promise<void> {
  const { pool } = testApp;
  const admin = await createUser(pool, { username: 'anna.verwaltung', role: 'administrator' });
  const educator = await createUser(pool, { username: 'erik.betreuer', role: 'educator' });
  const room = await createTestRoom(pool, 1, 'Ahorn');
  const target = await createTestResident(pool, {
    roomId: room.id, username: TARGET, firstName: 'Max', familyName: 'Muster'
  });
  const other = await createTestResident(pool, {
    roomId: room.id, username: OTHER, firstName: 'Lina', familyName: 'Beispiel'
  });
  // Both residents were checked on the same evening.
  await pool.query(
    `INSERT INTO attendance_marks (check_date, resident_id, state, version, marked_by, marked_at) VALUES
       ('2027-03-12', $1, 'present', 1, $3, '2027-03-12T19:10:00Z'),
       ('2027-03-12', $2, 'absent', 1, $3, '2027-03-12T19:11:00Z')`,
    [target.id, other.id, educator.id]
  );
  await pool.query("UPDATE users SET deactivated_at = '2027-03-01T10:00:00Z' WHERE id = $1", [target.userId]);

  const page = await context.newPage();
  await logIn(page, origin, admin);
  await page.waitForURL(`${origin}/`);
  await page.goto(`${origin}/accounts`);
  await assertNoHorizontalScroll(page, 'account list');

  // The erasure page, from the link in the resident's row.
  const row = page.locator('tr', { hasText: TARGET });
  await row.getByRole('link', { name: 'Löschen …' }).click();
  await page.waitForURL(`${origin}/accounts/${target.userId}/erase`);
  assert.match(await page.locator('main').innerText(), new RegExp(`Benutzername: ${TARGET.replace('.', '\\.')}`));
  await assertNoHorizontalScroll(page, 'erasure page');

  // The export downloads as a file and holds only this resident.
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Auskunft (JSON)' }).click()
  ]);
  assert.equal(download.suggestedFilename(), 'auskunft-2027-03-14.json');
  const text = await readFile(await download.path(), 'utf8');
  const file = JSON.parse(text) as { konto: { benutzername: string } };
  assert.equal(file.konto.benutzername, TARGET);
  assert.ok(text.includes(TARGET));
  assert.ok(!text.includes(OTHER), 'the export contains another resident');
  assert.ok(!text.includes(other.id) && !text.includes(other.userId), 'the export contains another resident ID');
  // The download leaves the page as it was.
  assert.equal(new URL(page.url()).pathname, `/accounts/${target.userId}/erase`);
  await assertNoHorizontalScroll(page, 'erasure page after the download');

  // Typing the username erases the resident and leads back to the list.
  await page.getByLabel('Benutzername zur Bestätigung').fill(TARGET);
  await page.getByRole('button', { name: 'Endgültig löschen' }).click();
  await page.waitForURL(`${origin}/accounts`);
  assert.equal(await page.locator('tr', { hasText: TARGET }).count(), 0);
  assert.equal(await page.locator('tr', { hasText: OTHER }).count(), 1);
  await assertNoHorizontalScroll(page, 'account list after the erasure');

  const gone = await pool.query('SELECT 1 FROM users WHERE id = $1', [target.userId]);
  assert.equal(gone.rowCount, 0);
}
