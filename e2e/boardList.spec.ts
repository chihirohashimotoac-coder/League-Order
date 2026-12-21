import { expect, test, type Page } from '@playwright/test';
import { expectNoAxeViolations } from './axe';
import { serveBoard, settled, switchReady, tapPanelRow, type BoardWorldCard } from './boardWorld';

/**
 * 本日の対戦の一覧 (U-15), in a real browser on canned n01:
 * - a column of rows, never a row that scrolls sideways: 0 / 1 / 2 / many cards, every state;
 * - the card in progress first; the chosen card never goes out of the list;
 * - 「ほか N カード」: N is the cards left out; open it and every card is there; a refresh of the
 *   board changes neither what is open nor what is chosen;
 * - scrolled past the list, one line holds the chosen card and opens the whole list over the page —
 *   and nothing on the page moves when it shows or hides;
 * - side by side (PC): the rows are a grid, the panes are named; no sideways scroll at any width.
 */

test.use({ serviceWorkers: 'block' });

const LIVE: BoardWorldCard = { state: 'live' };
const MANY: BoardWorldCard[] = [LIVE, LIVE, { state: 'break' }, { state: 'finished' }, { state: 'pending' }, { state: 'finished' }, LIVE, { state: 'pending' }];

async function open(page: Page, cards: BoardWorldCard[] | (() => BoardWorldCard[])): Promise<string[]> {
  const log = await serveBoard(page, { cards });
  await page.goto('/');
  await page.getByRole('group', { name: 'よく使われるリーグ' }).getByRole('button', { name: 'ATDO' }).click();
  await expect(page.getByTestId('watch-page')).toBeVisible();
  // With no card the page says so; otherwise the list is there.
  await expect(page.getByTestId('live-hub').or(page.getByTestId('live-empty'))).toBeVisible();
  await settled(page);
  return log;
}

const tiles = (page: Page) => page.getByTestId('board-tile');
const noSidewaysScroll = async (page: Page): Promise<void> => {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
};
/** The team names of each row, first team first. */
const names = (page: Page): Promise<string[]> => tiles(page).evaluateAll((rows) => rows.map((row) => [...row.querySelectorAll('.t')].map((t) => t.textContent).join(' - ')));

test('no card today: the page says so — no list, no button, no line', async ({ page }) => {
  await open(page, []);
  await expect(page.getByTestId('live-empty')).toBeVisible();
  await expect(tiles(page)).toHaveCount(0);
  await expect(page.getByTestId('board-more')).toHaveCount(0);
  await expect(page.getByTestId('board-switch')).toHaveCount(0);
});

test('one card: one row, no button to open more, no line to switch', async ({ page, isMobile }) => {
  await open(page, [LIVE]);
  await expect(tiles(page)).toHaveCount(1);
  await expect(tiles(page).first()).toHaveAttribute('aria-pressed', 'true');
  await expect(tiles(page).first()).toContainText('LIVE');
  await expect(tiles(page).first()).toContainText('S1 ・ Leg 3 (1-1)');
  await expect(page.getByTestId('board-more')).toHaveCount(0);
  await expect(page.getByTestId('board-switch')).toHaveCount(0);
  if (isMobile) {
    const next = (await page.getByTestId('next-thrower').boundingBox())!;
    const bar = (await page.locator('.tab-bar').boundingBox())!;
    expect(next.y + next.height).toBeLessThanOrEqual(bar.y);
  }
  await noSidewaysScroll(page);
});

test('two cards: both rows are on the page — no button — and a tap chooses', async ({ page }) => {
  await open(page, [LIVE, LIVE]);
  await expect(tiles(page)).toHaveCount(2);
  await expect(page.getByTestId('board-more')).toHaveCount(0);
  for (const row of await tiles(page).all()) await expect(row).toBeInViewport();
  await expect(tiles(page).nth(0)).toHaveAttribute('aria-pressed', 'true');
  await expect(tiles(page).nth(1)).toHaveAttribute('aria-pressed', 'false');
  await tiles(page).nth(1).click();
  await expect(tiles(page).nth(1)).toHaveAttribute('aria-pressed', 'true');
  await expect(tiles(page).nth(0)).toHaveAttribute('aria-pressed', 'false');
  await expect(page.getByTestId('focus-card')).toHaveAttribute('aria-label', 'Corks 対 Doubles');
  await noSidewaysScroll(page);
});

test('LIVE, 休憩中, 開始前 and 終了 together: in progress first, each says its state, the score of one not started is "vs"', async ({ page }) => {
  // Card order on n01: over, not started, between games, live — the list puts them the other way round.
  await open(page, [{ state: 'finished' }, { state: 'pending' }, { state: 'break' }, LIVE]);
  const more = page.getByTestId('board-more');
  if (await more.count()) await more.click();
  const rows = tiles(page);
  await expect(rows).toHaveCount(4);
  expect(await names(page)).toEqual(['Giants - Hawks', 'Eagles - Falcons', 'Corks - Doubles', 'Arrows - Bulls']);
  const states = await rows.evaluateAll((all) => all.map((row) => row.querySelector('.g')!.textContent!.replace(/\s+/gu, ' ').trim()));
  expect(states[0]).toContain('LIVE');
  expect(states[1]).toContain('休憩中');
  expect(states[2]).toBe('開始前');
  expect(states[3]).toBe('終了');
  await expect(rows.nth(2).locator('.s')).toHaveText('vs');
  await expect(rows.nth(3).locator('.s')).toHaveText('2-3');
  // Which card is shown first has not changed with the order of the list: the card in progress.
  await expect(page.getByTestId('focus-card')).toHaveAttribute('aria-label', 'Giants 対 Hawks');
});

/** Rows of the folded list: one on a phone and on a screen under 800 px high, two from 800, three from 900 (wide enough to be no phone). */
const foldedRows = (page: Page): number => {
  const { width, height } = page.viewportSize()!;
  return width < 600 || height < 800 ? 1 : height < 900 ? 2 : 3;
};

test('many cards: the rows left out are counted exactly; open it and every card is there; fold it and the count is the same', async ({ page }) => {
  await open(page, MANY);
  const more = page.getByTestId('board-more');
  const shown = foldedRows(page);
  await expect(tiles(page)).toHaveCount(shown);
  await expect(more).toHaveText(`ほか ${8 - shown} カード`);
  await expect(more).toHaveAttribute('aria-expanded', 'false');
  const before = await names(page);

  await more.click();
  await expect(more).toHaveAttribute('aria-expanded', 'true');
  await expect(more).toHaveText('折りたたむ');
  await expect(tiles(page)).toHaveCount(8);
  // Every card of the night, once: teams are 16 distinct names.
  const all = (await names(page)).flatMap((row) => row.split(' - '));
  expect(new Set(all).size).toBe(16);
  // The ones shown before are the first of the list.
  expect((await names(page)).slice(0, shown)).toEqual(before);
  await noSidewaysScroll(page);

  await more.click();
  await expect(tiles(page)).toHaveCount(shown);
  await expect(more).toHaveText(`ほか ${8 - shown} カード`);
});

test('the rows of the folded list follow the height of the screen, and the points left stay above the bottom bar', async ({ page }, info) => {
  test.skip(info.project.name !== 'desktop', 'sizes are set here');
  await open(page, MANY);
  // The old row of tiles was 119 px; each row beyond the first costs 69 px: a screen has two or three only where the bar is that far down.
  for (const [width, height, rows] of [[1280, 720, 1], [1024, 768, 1], [1280, 800, 2], [1440, 900, 3], [768, 1024, 3], [600, 960, 3]] as const) {
    await page.setViewportSize({ width, height });
    await page.evaluate(() => window.scrollTo(0, 0));
    await expect(tiles(page)).toHaveCount(rows);
    await expect(page.getByTestId('board-more')).toHaveText(`ほか ${8 - rows} カード`);
    const next = (await page.getByTestId('next-thrower').boundingBox())!;
    const bar = (await page.locator('.tab-bar').boundingBox())!;
    expect(next.y + next.height, `${width} × ${height}`).toBeLessThanOrEqual(bar.y);
  }
});

test('the chosen card stays on the list when folded — also a card far down it', async ({ page }) => {
  await open(page, MANY);
  await page.getByTestId('board-more').click();
  // The last card of the list (over), chosen: the list folds again, and the card is still on it, marked.
  await tiles(page).filter({ hasText: 'Kings' }).click();
  await expect(page.getByTestId('focus-card')).toHaveAttribute('aria-label', 'Kings 対 Lions');
  const pressed = tiles(page).and(page.locator('[aria-pressed="true"]'));
  await expect(pressed).toHaveCount(1);
  await expect(pressed).toContainText('Kings');
  const rows = await tiles(page).count();
  expect(rows).toBeLessThan(8);
  await expect(page.getByTestId('board-more')).toHaveText(`ほか ${8 - rows} カード`);
});

test('a refresh of the board changes neither what is open nor what is chosen — even when the cards trade places', async ({ page }) => {
  const pending: BoardWorldCard = { state: 'pending' };
  let cards: BoardWorldCard[] = [LIVE, { state: 'break' }, pending, pending, pending, { state: 'finished' }];
  await open(page, () => cards);
  await page.getByTestId('board-more').click();
  await expect(tiles(page)).toHaveCount(6);
  // Choose a card not started (Giants – Hawks). Choosing folds the list: open it again.
  await tiles(page).filter({ hasText: 'Giants' }).click();
  await expect(page.getByTestId('focus-card')).toHaveAttribute('aria-label', 'Giants 対 Hawks');
  await page.getByTestId('board-more').click();
  const order = (): Promise<string[]> => names(page);
  const before = await order();
  expect(before.indexOf('Giants - Hawks')).toBe(3);
  // Another card not started (Ibis – Jets) goes live and jumps above the chosen one.
  cards = [LIVE, { state: 'break' }, pending, pending, LIVE, { state: 'finished' }];
  await expect.poll(async () => (await order()).indexOf('Ibis - Jets'), { timeout: 60_000 }).toBe(1);
  expect((await order()).indexOf('Giants - Hawks')).toBe(4);
  const live = await tiles(page).evaluateAll((all) => all.filter((row) => row.querySelector('.live-tag')).length);
  expect(live).toBe(2);
  // Still open, still the same card chosen, the same card shown.
  await expect(page.getByTestId('board-more')).toHaveText('折りたたむ');
  await expect(tiles(page)).toHaveCount(6);
  await expect(page.getByTestId('focus-card')).toHaveAttribute('aria-label', 'Giants 対 Hawks');
  await expect(tiles(page).and(page.locator('[aria-pressed="true"]'))).toContainText('Giants');
});

test('keyboard: the button opens and folds the list with Enter and Space; the focus goes to the first new row, and back on the button', async ({ page }) => {
  await open(page, MANY);
  const more = page.getByTestId('board-more');
  const shown = await tiles(page).count();
  await more.focus();
  await page.keyboard.press('Enter');
  await expect(more).toHaveAttribute('aria-expanded', 'true');
  // The new rows come before the button in the page, so Tab would skip them: the focus is put on the first.
  await expect(tiles(page).nth(shown)).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(tiles(page).nth(shown + 1)).toBeFocused();
  await more.focus();
  await page.keyboard.press('Space');
  await expect(more).toHaveAttribute('aria-expanded', 'false');
  await expect(more).toBeFocused();
  // Rows are buttons: Tab reaches the one before the button, Enter chooses.
  await page.keyboard.press('Shift+Tab');
  await expect(tiles(page).last()).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(tiles(page).last()).toHaveAttribute('aria-pressed', 'true');
});

test('scrolled past the list: one line keeps the chosen card; it opens the whole list; nothing on the page moves', async ({ page }) => {
  await open(page, MANY);
  const dock = page.getByTestId('board-dock');
  const sw = page.getByTestId('board-switch');
  await expect(dock).toHaveAttribute('data-docked', 'false');
  await expect(sw).toBeHidden();
  await settled(page);
  const focusTop = (): Promise<number> => page.getByTestId('focus-card').evaluate((el) => Math.round(el.getBoundingClientRect().top + window.scrollY));
  const restingAt = await focusTop();

  await page.evaluate(() => window.scrollTo(0, 900));
  await expect(dock).toHaveAttribute('data-docked', 'true');
  await switchReady(page);
  await expect(sw).toContainText('Arrows');
  await expect(sw).toContainText('対戦を切り替え');
  // The line did not take room: the card is where it was in the document.
  expect(await focusTop()).toBe(restingAt);

  const scrollClosed = await page.evaluate(() => window.scrollY);
  await sw.click();
  const panel = page.getByTestId('board-panel');
  await expect(sw).toHaveAttribute('aria-expanded', 'true');
  expect(await page.evaluate(() => window.scrollY)).toBe(scrollClosed);
  await expect(panel.getByTestId('panel-tile')).toHaveCount(8);
  const cardAt = (): Promise<number> => page.getByTestId('focus-card').evaluate((el) => Math.round(el.getBoundingClientRect().top));
  const seenAt = await cardAt();
  await tapPanelRow(page, 1);
  await expect(panel).toHaveCount(0);
  await expect(page.getByTestId('focus-card')).toHaveAttribute('aria-label', 'Corks 対 Doubles');
  await expect(sw).toContainText('Corks');
  await settled(page);
  // What is on screen stays where it was (the folded list may have changed its height off screen, and the page is moved back by it); the focus returns to the button.
  expect(Math.abs((await cardAt()) - seenAt)).toBeLessThanOrEqual(1);
  await expect(sw).toBeFocused();

  // Escape closes it too; outside the line a tap closes it.
  await sw.click();
  await expect(panel).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
  await expect(sw).toBeFocused();
  await sw.click();
  await expect(panel).toBeVisible();
  await page.evaluate(() => document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })));
  await expect(panel).toHaveCount(0);

  await page.evaluate(() => window.scrollTo(0, 0));
  await expect(dock).toHaveAttribute('data-docked', 'false');
  expect(await focusTop()).toBe(restingAt);
  await noSidewaysScroll(page);
});

test('a pick from the line leaves an opened list as it is (it is off screen); the panel does not wait open for the next scroll', async ({ page }) => {
  await open(page, MANY);
  await page.getByTestId('board-more').click();
  await expect(tiles(page)).toHaveCount(8);
  const focusTop = (): Promise<number> => page.getByTestId('focus-card').evaluate((el) => Math.round(el.getBoundingClientRect().top + window.scrollY));
  await page.evaluate(() => window.scrollTo(0, 900));
  await switchReady(page);
  const topBefore = await focusTop();
  const scrollBefore = await page.evaluate(() => window.scrollY);
  await page.getByTestId('board-switch').click();
  await tapPanelRow(page, 1);
  await expect(page.getByTestId('board-panel')).toHaveCount(0);
  await expect(tiles(page)).toHaveCount(8);
  // The card picked is read for a moment (the page is a frame or two shorter, and the browser cuts the scroll short): wait for its full height.
  await settled(page);
  expect(await page.evaluate(() => window.scrollY)).toBe(scrollBefore);
  expect(await focusTop()).toBe(topBefore);
  // Open, scrolled back to the list and down again: the panel is closed.
  await page.getByTestId('board-switch').click();
  await expect(page.getByTestId('board-panel')).toBeVisible();
  await page.evaluate(() => window.scrollTo(0, 0));
  await expect(page.getByTestId('board-dock')).toHaveAttribute('data-docked', 'false');
  await page.evaluate(() => window.scrollTo(0, 900));
  await switchReady(page);
  await expect(page.getByTestId('board-panel')).toHaveCount(0);
});

test('keyboard: with the chosen card taken to the folded list from the end, the focus still goes to the first card that was not on it', async ({ page }) => {
  await open(page, MANY);
  const more = page.getByTestId('board-more');
  await more.click();
  // Choose the last card: the folded list is then the card on show and the first ones — not the first ones alone.
  await tiles(page).last().click();
  const shown = await names(page);
  await more.focus();
  await page.keyboard.press('Enter');
  await expect(more).toHaveAttribute('aria-expanded', 'true');
  const all = await names(page);
  const first = all.findIndex((name) => !shown.includes(name));
  expect(first).toBeGreaterThanOrEqual(0);
  await expect(tiles(page).nth(first)).toBeFocused();
});

test('the line goes away while the focus is in its panel, and only the end of an opened list is on screen: the focus goes to a row that is', async ({ page }) => {
  await open(page, MANY);
  await page.getByTestId('board-more').click();
  await expect(tiles(page)).toHaveCount(8);
  // The chosen card is the first row. Scrolled so that only the last rows of the list are on screen, it is out of sight.
  const listEnd = await page.locator('ul.board').first().evaluate((el) => Math.round(el.getBoundingClientRect().bottom + window.scrollY));
  await page.evaluate(() => window.scrollTo(0, 900));
  await switchReady(page);
  const sw = page.getByTestId('board-switch');
  await sw.focus();
  await page.keyboard.press('Enter');
  await page.keyboard.press('Tab');
  await expect(page.getByTestId('panel-tile').first()).toBeFocused();
  await page.evaluate((y) => window.scrollTo(0, y), listEnd - 160);
  await expect(page.getByTestId('board-dock')).toHaveAttribute('data-docked', 'false');
  const seen = await page.evaluate(() => {
    const el = document.activeElement as HTMLElement;
    const b = el.getBoundingClientRect();
    return { inList: !!el.closest('ul.board:not(.board-panel)'), onScreen: b.bottom > 72 && b.top < window.innerHeight };
  });
  expect(seen).toEqual({ inList: true, onScreen: true });
});

test('the panel closes when Tab takes the focus out of the line; a focus inside it goes back to the chosen row when the line goes away', async ({ page }) => {
  await open(page, MANY);
  await page.evaluate(() => window.scrollTo(0, 900));
  await switchReady(page);
  const sw = page.getByTestId('board-switch');
  await sw.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('board-panel')).toBeVisible();
  // Tab through the rows to the end, and out of the line.
  await page.keyboard.press('Tab');
  await expect(page.getByTestId('panel-tile').first()).toBeFocused();
  for (let i = 0; i < 8; i++) await page.keyboard.press('Tab');
  await expect(page.getByTestId('board-panel')).toHaveCount(0);
  // Back to the line (Tab may have scrolled the page), panel open, a row focused; the page scrolls back to the list.
  await page.evaluate(() => window.scrollTo(0, 900));
  await switchReady(page);
  await sw.focus();
  await page.keyboard.press('Enter');
  await page.keyboard.press('Tab');
  await expect(page.getByTestId('panel-tile').first()).toBeFocused();
  await page.evaluate(() => window.scrollTo(0, 0));
  await expect(page.getByTestId('board-dock')).toHaveAttribute('data-docked', 'false');
  await expect(tiles(page).and(page.locator('[aria-pressed="true"]'))).toBeFocused();
});

test('a screen on its side (568 × 320): the panel ends above the tab bar and its last row can be reached', async ({ page }) => {
  await page.setViewportSize({ width: 568, height: 320 });
  await open(page, MANY);
  await page.evaluate(() => window.scrollTo(0, 900));
  await switchReady(page);
  await page.getByTestId('board-switch').click();
  const panel = page.getByTestId('board-panel');
  await expect(panel).toBeVisible();
  const [bottom, barTop] = await page.evaluate(() => [document.querySelector('[data-testid="board-panel"]')!.getBoundingClientRect().bottom, document.querySelector('.tab-bar')!.getBoundingClientRect().top]);
  expect(bottom).toBeLessThanOrEqual(barTop!);
  await page.getByTestId('panel-tile').last().scrollIntoViewIfNeeded();
  await expect(page.getByTestId('panel-tile').last()).toBeInViewport({ ratio: 1 });
});

test('a pick from the line swaps the rows of a folded list: the page moves back by the change of its height', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'a phone folds to one row, and its live row is taller than the row of a card not started');
  await page.setViewportSize({ width: 320, height: 700 });
  await open(page, [LIVE, { state: 'pending' }, LIVE, { state: 'finished' }]);
  const rowHeight = (): Promise<number> => tiles(page).first().evaluate((row) => Math.round(row.getBoundingClientRect().height));
  const live = await rowHeight();
  await page.evaluate(() => window.scrollTo(0, 420));
  await switchReady(page);
  const top = (): Promise<number> => page.getByTestId('focus-card').evaluate((el) => Math.round(el.getBoundingClientRect().top));
  const before = await top();
  await page.getByTestId('board-switch').click();
  const index = await page.getByTestId('panel-tile').evaluateAll((all) => all.findIndex((row) => row.textContent?.includes('開始前')));
  expect(index).toBeGreaterThanOrEqual(0);
  await tapPanelRow(page, index);
  await expect(page.getByTestId('board-panel')).toHaveCount(0);
  await expect(tiles(page).first()).toContainText('開始前');
  await settled(page);
  // The folded list now shows a card not started instead of the live one: a different height — and the page did not move.
  expect(await rowHeight()).not.toBe(live);
  expect(Math.abs((await top()) - before)).toBeLessThanOrEqual(1);
});

test('no sideways scroll, folded or open, at every width — and the points left stay above the bottom bar on a tall phone', async ({ page }, info) => {
  test.skip(info.project.name !== 'desktop', 'sizes are set here');
  await open(page, MANY);
  for (const [width, height] of [[320, 568], [360, 640], [390, 844], [600, 960], [768, 1024], [1024, 768], [1280, 800], [1440, 900], [1500, 900]] as const) {
    await page.setViewportSize({ width, height });
    await expect(tiles(page).first()).toBeVisible();
    await noSidewaysScroll(page);
    const more = page.getByTestId('board-more');
    if (await more.count()) {
      await more.click();
      await noSidewaysScroll(page);
      await more.click();
    }
  }
  // 390 × 844: the list folded, and the live game's points left still end above the bar.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => window.scrollTo(0, 0));
  const next = (await page.getByTestId('next-thrower').boundingBox())!;
  const bar = (await page.locator('.tab-bar').boundingBox())!;
  expect(next.y + next.height).toBeLessThanOrEqual(bar.y);
});

test.describe('PC', () => {
  test.skip(({ isMobile }) => isMobile, 'PC only');

  test('side by side: the rows are a grid that names each pane; the line holds both; no sideways scroll', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await open(page, [{ state: 'finished' }, LIVE, { state: 'pending' }, LIVE]);
    await page.getByTestId('pair-toggle').click();
    await expect(page.getByTestId('focus-pair')).toBeVisible();
    await expect(tiles(page)).toHaveCount(4);
    // The two panes are named on the rows that show them (and only those).
    await expect(page.locator('[data-testid="board-tile"][data-pane="left"]')).toHaveCount(1);
    await expect(page.locator('[data-testid="board-tile"][data-pane="right"]')).toHaveCount(1);
    await expect(page.locator('[data-testid="board-tile"][data-pane="left"] .pane-tag')).toHaveText('左');
    await expect(page.getByTestId('board-more')).toHaveCount(0);
    // A grid: more than one row of the list on a line.
    const tops = await tiles(page).evaluateAll((all) => all.map((row) => Math.round(row.getBoundingClientRect().top)));
    expect(new Set(tops).size).toBeLessThan(tops.length);
    await noSidewaysScroll(page);
    // Scrolled: the line names both panes, and the whole list opens over the page.
    await page.evaluate(() => window.scrollTo(0, 900));
    const sw = page.getByTestId('board-switch');
    await switchReady(page);
    await expect(sw.locator('.pane-tag')).toHaveText(['左', '右']);
    // Two tags, two places: neither covers the other.
    const [left, right] = await sw.locator('.pane-tag').evaluateAll((tags) => tags.map((tag) => { const b = tag.getBoundingClientRect(); return { l: b.left, r: b.right }; }));
    expect(left!.r).toBeLessThanOrEqual(right!.l);
    await sw.click();
    await expect(page.getByTestId('panel-tile')).toHaveCount(4);
    await expect(page.locator('[data-testid="panel-tile"][data-pane="left"]')).toHaveCount(1);
    // A pick goes to the pane shown longer (the right one: the left was set last by the default).
    const before = await page.locator('[data-testid="focus-card"][data-pane="right"]').getAttribute('aria-label');
    const target = page.getByTestId('panel-tile').filter({ hasNot: page.locator('.pane-tag') }).first();
    await target.click();
    await expect(page.locator('[data-testid="focus-card"][data-pane="right"]')).not.toHaveAttribute('aria-label', before!);
    await noSidewaysScroll(page);
  });

  test('side by side on a screen 720 px high: one line of the grid, and the points left of both panes stay above the bottom bar', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    await open(page, MANY);
    await page.getByTestId('pair-toggle').click();
    await expect(page.getByTestId('focus-pair')).toBeVisible();
    await expect(tiles(page)).toHaveCount(3);
    await expect(page.getByTestId('board-more')).toHaveText('ほか 5 カード');
    const bar = (await page.locator('.tab-bar').boundingBox())!;
    for (const next of await page.getByTestId('next-thrower').all()) {
      const box = (await next.boundingBox())!;
      expect(box.y + box.height).toBeLessThanOrEqual(bar.y);
    }
  });

  test('1500 px and up: the cards are a column of their own — every row, no button, no line', async ({ page }) => {
    await page.setViewportSize({ width: 1536, height: 900 });
    await open(page, MANY);
    await expect(tiles(page)).toHaveCount(8);
    await expect(page.getByTestId('board-more')).toHaveCount(0);
    await expect(page.getByTestId('board-dock')).toHaveCount(0);
    const list = (await page.locator('.board').boundingBox())!;
    const focus = (await page.getByTestId('focus-card').boundingBox())!;
    expect(list.x + list.width).toBeLessThanOrEqual(focus.x);
    const maples = tiles(page).filter({ hasText: 'Maples' });
    await maples.scrollIntoViewIfNeeded();
    await maples.click();
    await expect(page.getByTestId('focus-card')).toHaveAttribute('aria-label', 'Maples 対 Nets');
    await noSidewaysScroll(page);
  });
});

// WCAG 2.1 AA on the list in the three themes: collapsed, opened, and the switch line with its panel.
for (const theme of ['sheet', 'stadium', 'clean']) {
  test(`theme ${theme}: the list — collapsed, opened, and the switch panel — passes WCAG AA`, async ({ page }, info) => {
    await page.addInitScript((id) => window.localStorage.setItem('league-order:theme', id), theme);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await open(page, MANY);
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    await expectNoAxeViolations(page, info);
    await page.getByTestId('board-more').click();
    await expect(tiles(page)).toHaveCount(8);
    await expectNoAxeViolations(page, info);
    await page.evaluate(() => window.scrollTo(0, 900));
    await switchReady(page);
    await page.getByTestId('board-switch').click();
    await expect(page.getByTestId('panel-tile').first()).toBeVisible();
    await expectNoAxeViolations(page, info);
  });
}
