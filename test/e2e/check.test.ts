import assert from 'node:assert/strict';
import test from 'node:test';
import type { Browser, BrowserContextOptions, Page } from 'playwright-core';
import { buildTestApp, createUser } from '../helpers/app.ts';
import { freePort, launchBrowser } from '../helpers/browser.ts';
import { createTestResident, createTestRoom } from '../helpers/facility.ts';

// Design section 13: the educators' main task in a real browser at phone and
// tablet size. The pages have no scripts, so this also shows the check works
// without JavaScript.

const DATE = '2027-01-14';
const NOW = new Date('2027-01-14T19:04:00Z'); // 20:04 Vienna time
const MIN_TARGET = 44;

const VIEWPORTS: { label: string; options: BrowserContextOptions }[] = [
  { label: 'phone 390 × 844', options: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } },
  { label: 'tablet 820 × 1180', options: { viewport: { width: 820, height: 1180 }, hasTouch: true } }
];

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

async function assertLayout(page: Page, where: string): Promise<void> {
  const widths = await page.evaluate(() => ({
    scroll: document.documentElement.scrollWidth,
    inner: window.innerWidth
  }));
  assert.ok(widths.scroll <= widths.inner, `${where}: horizontal scrolling (${widths.scroll} > ${widths.inner})`);

  const buttons = await page.locator('.mark-button').all();
  for (const [index, button] of buttons.entries()) {
    const box = await button.boundingBox();
    assert.ok(box, `${where}: button ${index} is not visible`);
    assert.ok(
      box.width >= MIN_TARGET && box.height >= MIN_TARGET,
      `${where}: button ${index} is ${box.width} × ${box.height}`
    );
  }
}

async function runCheck(browser: Browser, contextOptions: BrowserContextOptions): Promise<void> {
  const port = await freePort();
  const origin = `http://127.0.0.1:${port}`;
  const testApp = await buildTestApp({ now: () => NOW, env: { PUBLIC_ORIGIN: origin } });
  const context = await browser.newContext(contextOptions);
  try {
    await testApp.app.listen({ host: '127.0.0.1', port });
    const { pool } = testApp;
    const educator = await createUser(pool, { username: 'erik.betreuer', role: 'educator' });
    const rooms = [
      await createTestRoom(pool, 1, 'Ahorn'),
      await createTestRoom(pool, 2, 'Birke'),
      await createTestRoom(pool, 3, 'Linde')
    ];
    // Two residents per room; on the page they are ordered by family name.
    const residents = [
      [
        await createTestResident(pool, { roomId: rooms[0]!.id, firstName: 'Lina', familyName: 'Beispiel' }),
        await createTestResident(pool, { roomId: rooms[0]!.id, firstName: 'Timo', familyName: 'Muster' })
      ],
      [
        await createTestResident(pool, { roomId: rooms[1]!.id, firstName: 'Zoë', familyName: 'Erfundner' }),
        await createTestResident(pool, { roomId: rooms[1]!.id, firstName: 'Aris', familyName: 'Probestein' })
      ],
      [
        await createTestResident(pool, { roomId: rooms[2]!.id, firstName: 'Mila', familyName: 'Ausgedacht' }),
        await createTestResident(pool, { roomId: rooms[2]!.id, firstName: 'Jonas', familyName: 'Erdacht' })
      ]
    ];
    const roomUrl = (index: number) => new RegExp(`^${escapeRegExp(`${origin}/check/${DATE}/rooms/${rooms[index]!.id}`)}(\\?|#|$)`);
    const markedBy = new RegExp(`${escapeRegExp(educator.username)}, 20:04`);

    const page = await context.newPage();

    /** Taps a button in a resident's row and waits for the page the server sends back. */
    async function tap(residentId: string, name: string, expectedUrl: RegExp): Promise<void> {
      await page.locator(`#resident-${residentId}`).getByRole('button', { name, exact: true }).click();
      await page.waitForURL(expectedUrl);
    }

    async function assertRow(residentId: string, state: 'Anwesend' | 'Abwesend'): Promise<void> {
      const text = await page.locator(`#resident-${residentId} .resident-state`).innerText();
      assert.match(text, new RegExp(`^${state} `), `row shows ${state}`);
      assert.match(text, markedBy, 'row shows the educator and the time');
    }

    async function assertDone(roomIndex: number): Promise<void> {
      const notice = await page.locator('.notice-done').innerText();
      assert.match(notice, new RegExp(`Zimmer ${rooms[roomIndex]!.name} ist vollständig\\.`));
    }

    // 1. Log in, follow the start-page link and open the first room.
    await page.goto(`${origin}/login`);
    await page.getByLabel('Benutzername').fill(educator.username);
    await page.getByLabel('Passwort').fill(educator.password);
    await page.getByRole('button', { name: 'Anmelden' }).click();
    await page.waitForURL(`${origin}/`);
    await page.getByRole('link', { name: 'Anwesenheitskontrolle' }).click();
    await page.waitForURL(`${origin}/check/${DATE}`);
    await assertLayout(page, 'overview before the check');
    await page.getByRole('link', { name: `Zimmer ${rooms[0]!.name}`, exact: true }).click();
    await page.waitForURL(roomUrl(0));
    await assertLayout(page, 'first room, nobody checked');

    // 2. Present for the first resident, Absent for the second.
    const [lina, timo] = residents[0]!;
    await tap(lina!.id, 'Anwesend', roomUrl(0));
    await assertRow(lina!.id, 'Anwesend');
    await assertLayout(page, 'first room, one mark');

    // The second tap completes the room: the browser moves on to the next one.
    await tap(timo!.id, 'Abwesend', roomUrl(1));
    await assertDone(0);
    await page.locator('.notice-done').getByRole('link').click();
    await page.waitForURL(roomUrl(0));
    await assertRow(lina!.id, 'Anwesend');
    await assertRow(timo!.id, 'Abwesend');
    await assertLayout(page, 'first room, complete');

    // 3. Correct the absent resident; the correction stays on the first room.
    await page.locator(`#resident-${timo!.id}`).getByLabel('Grund').selectOption({ label: 'später zurückgekommen' });
    await tap(timo!.id, 'Ändern zu Anwesend', roomUrl(0));
    await assertRow(timo!.id, 'Anwesend');
    assert.equal(await page.locator('.notice-done').count(), 0);

    // 4. The rest, room by room.
    await page.locator('.room-next').click();
    await page.waitForURL(roomUrl(1));
    await assertLayout(page, 'second room, nobody checked');
    const [zoe, aris] = residents[1]!;
    await tap(zoe!.id, 'Anwesend', roomUrl(1));
    await assertRow(zoe!.id, 'Anwesend');
    await tap(aris!.id, 'Abwesend', roomUrl(2));
    await assertDone(1);
    await assertLayout(page, 'third room, nobody checked');

    const [mila, jonas] = residents[2]!;
    await tap(mila!.id, 'Anwesend', roomUrl(2));
    await assertRow(mila!.id, 'Anwesend');
    await tap(jonas!.id, 'Anwesend', new RegExp(`^${escapeRegExp(`${origin}/check/${DATE}?done=${rooms[2]!.id}`)}$`));
    await assertDone(2);

    // The overview as the server saved it.
    const counts = await page.locator('.check-counts div').allInnerTexts();
    assert.deepEqual(counts.map((text) => text.replace(/\s+/g, ' ').trim()), [
      'Anwesend 5',
      'Abwesend 1',
      'Noch nicht kontrolliert 0',
      'Bewohner insgesamt 6'
    ]);
    const roomStates = await page.locator('.check-rooms li').allInnerTexts();
    assert.deepEqual(roomStates.map((text) => text.trim()), rooms.map((room) => `Zimmer ${room.name} — vollständig`));
    const lists = page.locator('.check-residents');
    assert.equal(await lists.nth(0).locator('li').count(), 0);
    assert.deepEqual(await lists.nth(1).locator('li').allInnerTexts(), [`Probestein, Aris — Zimmer ${rooms[1]!.name}`]);
    await assertLayout(page, 'overview after the check');

    const marks = await pool.query<{ count: string }>('SELECT count(*) FROM attendance_marks WHERE check_date = $1', [DATE]);
    assert.equal(Number(marks.rows[0]?.count), 6);
  } finally {
    await context.close();
    await testApp.close();
  }
}

void test('educators do the check in a real browser', async (t) => {
  const browser = await launchBrowser();
  t.after(() => browser.close());

  for (const viewport of VIEWPORTS) {
    await t.test(viewport.label, () => runCheck(browser, viewport.options));
  }
});
