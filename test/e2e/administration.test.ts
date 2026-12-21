import assert from 'node:assert/strict';
import test from 'node:test';
import type { Browser, Page } from 'playwright-core';
import { formatDate } from '../../src/check/check-day.ts';
import { buildTestApp, createUser } from '../helpers/app.ts';
import type { TestApp, TestUser } from '../helpers/app.ts';
import { freePort, launchBrowser } from '../helpers/browser.ts';
import { createTestResident, createTestRoom } from '../helpers/facility.ts';

// Design section 12, task 7.3: an administrator deactivates and reactivates an
// educator in a real browser, and an educator records an excused range and
// opens the history on a phone. The pages have no scripts.

const NOW = new Date('2027-01-14T19:04:00Z'); // 20:04 Vienna time, check of 14 January open
const DATE = '2027-01-14';
const LAST_CLOSED = '2027-01-13';
const PAST_DATE = '2027-01-07';
const LOGIN_FAILED = /Anmeldung fehlgeschlagen\./;

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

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

async function deactivateAndReactivate(browser: Browser): Promise<void> {
  const { testApp, origin } = await startApp();
  const adminContext = await browser.newContext();
  const educatorContext = await browser.newContext();
  try {
    const admin = await createUser(testApp.pool, { username: 'anna.verwaltung', role: 'administrator' });
    const educator = await createUser(testApp.pool, { username: 'erik.betreuer', role: 'educator' });

    // The educator is logged in and has a page open.
    const educatorPage = await educatorContext.newPage();
    await logIn(educatorPage, origin, educator);
    await educatorPage.waitForURL(`${origin}/`);

    // The administrator deactivates the educator from the account list.
    const adminPage = await adminContext.newPage();
    await logIn(adminPage, origin, admin);
    await adminPage.waitForURL(`${origin}/`);
    await adminPage.goto(`${origin}/accounts`);
    const row = adminPage.locator('tr', { hasText: educator.username });
    await row.getByRole('button', { name: 'Deaktivieren' }).click();
    await adminPage.waitForURL(`${origin}/accounts`);
    assert.match(await row.innerText(), /deaktiviert/);
    assert.equal(await row.getByRole('button', { name: 'Deaktivieren' }).count(), 0);

    // The educator's open session now leads to the login page.
    await educatorPage.goto(`${origin}/check`);
    await educatorPage.waitForURL(`${origin}/login`);

    // Logging in again fails with the usual message.
    await logIn(educatorPage, origin, educator);
    assert.match(await educatorPage.locator('main').innerText(), LOGIN_FAILED);
    assert.equal(new URL(educatorPage.url()).pathname, '/login');

    // Reactivated, the educator logs in with the old password.
    await row.getByRole('button', { name: 'Reaktivieren' }).click();
    await adminPage.waitForURL(`${origin}/accounts`);
    assert.match(await row.innerText(), /aktiv/);
    assert.doesNotMatch(await row.innerText(), /deaktiviert/);

    await logIn(educatorPage, origin, educator);
    await educatorPage.waitForURL(`${origin}/`);
    await educatorPage.getByRole('link', { name: 'Anwesenheitskontrolle' }).click();
    await educatorPage.waitForURL(`${origin}/check/${DATE}`);
  } finally {
    await adminContext.close();
    await educatorContext.close();
    await testApp.close();
  }
}

async function excuseAndHistoryOnPhone(browser: Browser): Promise<void> {
  const { testApp, origin } = await startApp();
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  try {
    const { pool } = testApp;
    const educator = await createUser(pool, { username: 'erik.betreuer', role: 'educator' });
    const room = await createTestRoom(pool, 1, 'Ahorn');
    const lina = await createTestResident(pool, { roomId: room.id, firstName: 'Lina', familyName: 'Beispiel' });
    await createTestResident(pool, { roomId: room.id, firstName: 'Timo', familyName: 'Muster' });
    // A mark on the past date, so its history has something to show.
    await pool.query(
      `INSERT INTO attendance_marks (check_date, resident_id, state, version, marked_by, marked_at)
       VALUES ($1, $2, 'present', 1, $3, $4)`,
      [PAST_DATE, lina.id, educator.id, new Date('2027-01-07T19:10:00Z')]
    );
    const roomUrl = `${origin}/check/${DATE}/rooms/${room.id}`;
    const linaRow = (page: Page) => page.locator(`#resident-${lina.id}`);

    const page = await context.newPage();
    await logIn(page, origin, educator);
    await page.waitForURL(`${origin}/`);
    await assertNoHorizontalScroll(page, 'start page');

    // From the room page to the absences page.
    await page.getByRole('link', { name: 'Anwesenheitskontrolle' }).click();
    await page.waitForURL(`${origin}/check/${DATE}`);
    await page.getByRole('link', { name: 'Zimmer Ahorn', exact: true }).click();
    await page.waitForURL(roomUrl);
    await assertNoHorizontalScroll(page, 'room page');
    await linaRow(page).getByRole('link', { name: 'Abwesenheit eintragen' }).click();
    await page.waitForURL(`${origin}/absences/residents/${lina.id}`);
    await assertNoHorizontalScroll(page, 'absences page');

    // Record an excused range from tonight to the day after tomorrow.
    await page.getByLabel('Erster Tag').fill(DATE);
    await page.getByLabel('Letzter Tag').fill('2027-01-16');
    await page.getByRole('button', { name: 'Abwesenheit eintragen' }).click();
    await page.waitForURL(`${origin}/absences/residents/${lina.id}`);
    const range = `${formatDate(DATE)} bis ${formatDate('2027-01-16')}`;
    assert.deepEqual(
      (await page.locator('.absence-list li').allInnerTexts()).map((text) => text.trim()),
      [`${range}\nStornieren`]
    );
    await assertNoHorizontalScroll(page, 'absences page with a range');

    // Back on the room page, the row says until when the resident is excused.
    await page.getByRole('link', { name: 'Zurück zur Kontrolle' }).click();
    await page.waitForURL(roomUrl);
    assert.equal(
      (await linaRow(page).locator('.excused').innerText()).trim(),
      `entschuldigt bis ${formatDate('2027-01-16')}`
    );
    // Educators still mark every resident.
    assert.equal(await linaRow(page).locator('.mark-button').count(), 2);
    await assertNoHorizontalScroll(page, 'room page with an excused resident');

    // A range entered by mistake can be taken back the same evening.
    await linaRow(page).getByRole('link', { name: 'Abwesenheit eintragen' }).click();
    await page.getByRole('button', { name: 'Stornieren' }).click();
    await page.getByText('Es sind keine aktuellen oder geplanten Abwesenheiten eingetragen.').waitFor();
    await page.getByRole('link', { name: 'Zurück zur Kontrolle' }).click();
    await page.waitForURL(roomUrl);
    assert.equal(await linaRow(page).locator('.excused').count(), 0);

    // History: the start page link opens the last closed check, the date form a past date.
    await page.goto(`${origin}/`);
    await page.getByRole('link', { name: 'Verlauf' }).click();
    await page.waitForURL(`${origin}/history/${LAST_CLOSED}`);
    await assertNoHorizontalScroll(page, 'history of the last closed check');
    await page.getByLabel('Datum').fill(PAST_DATE);
    await page.getByRole('button', { name: 'Anzeigen' }).click();
    await page.waitForURL(`${origin}/history/${PAST_DATE}`);
    assert.match(
      await page.locator('h1').innerText(),
      new RegExp(escapeRegExp(`Verlauf: Kontrolle vom ${formatDate(PAST_DATE)}`))
    );
    assert.match(await linaRow(page).innerText(), /Anwesend/);
    assert.match(await linaRow(page).innerText(), /erik\.betreuer, 20:10/);
    await assertNoHorizontalScroll(page, 'history of a past date');

    const views = await pool.query<{ details: { checkDate: string } }>(
      "SELECT details FROM audit_log WHERE action = 'history.viewed' ORDER BY id"
    );
    assert.deepEqual(views.rows.map((row) => row.details.checkDate), [LAST_CLOSED, PAST_DATE]);
  } finally {
    await context.close();
    await testApp.close();
  }
}

void test('administration and history in a real browser', async (t) => {
  const browser = await launchBrowser();
  t.after(() => browser.close());

  await t.test('an administrator deactivates and reactivates an educator', () => deactivateAndReactivate(browser));
  await t.test('on a phone, an educator excuses a resident and opens the history', () => excuseAndHistoryOnPhone(browser));
});
