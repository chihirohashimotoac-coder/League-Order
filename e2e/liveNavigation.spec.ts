import { expect, test, type Page } from '@playwright/test';
import { settled, switchReady, tapPanelRow } from './boardWorld';
import { serveNight } from './liveNight';

/**
 * Watching a league night (2026-11-10 review of ライブ・観戦), in a real browser on canned n01:
 * - the first screen says which leg is on and the points left, without scrolling (phone);
 * - the chosen card's ring is whole (it was clipped by the sideways-scrolling row; U-15: the list is a column now);
 * - an earlier leg of the live game, and an earlier game of the card, open in place — each with
 *   its own score sheet — and one tap returns to the live leg / game;
 * - another team's card is one tap away from anywhere on the page;
 * - the players' season figures (how strong the opponent is) sit with the scoreboard;
 * - a league whose event is a knockout tournament (JDO's opens) shows its matches.
 */

test.use({ serviceWorkers: 'block' });

async function openNight(page: Page): Promise<void> {
  await serveNight(page);
  await page.goto('/');
  await page.getByRole('group', { name: 'よく使われるリーグ' }).getByRole('button', { name: 'ATDO' }).click();
  await expect(page.getByTestId('live-board')).toBeVisible();
}

const noSidewaysScroll = async (page: Page): Promise<void> => {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
};

test('the leg in progress and the points left are on the first screen', async ({ page, isMobile }) => {
  await openNight(page);
  const focus = page.getByTestId('focus-card');
  await expect(focus.getByTestId('live-leg')).toContainText('シングルス1');
  await expect(focus.getByTestId('live-leg')).toContainText('Leg 3 進行中');
  await expect(focus.getByTestId('next-thrower')).toContainText('256');
  // Tiles: the game and leg in progress, and who is playing it.
  const tile = page.getByTestId('board-tile').first();
  await expect(tile).toContainText('LIVE');
  await expect(tile).toContainText('S1 ・ Leg 3 (1-1)');
  await expect(tile).toContainText('青木 一郎 vs 加藤 健');
  if (isMobile) {
    // Nothing to scroll for: the points left end above the bottom bar.
    const left = (await focus.getByTestId('next-thrower').boundingBox())!;
    const bar = (await page.locator('.tab-bar').boundingBox())!;
    expect(await page.evaluate(() => window.scrollY)).toBe(0);
    expect(left.y + left.height).toBeLessThanOrEqual(bar.y);
  }
  await noSidewaysScroll(page);
});

test('the chosen card’s ring is drawn whole, inside the list', async ({ page }) => {
  await openNight(page);
  for (const index of [0, 1]) {
    const tile = page.getByTestId('board-tile').nth(index);
    await tile.click();
    await expect(tile).toHaveAttribute('aria-pressed', 'true');
    const drawn = await tile.evaluate((el) => {
      const style = getComputedStyle(el);
      const row = el.closest('.board')!.getBoundingClientRect();
      const box = el.getBoundingClientRect();
      // Everything the ring is made of (border, inset shadow) is inside the tile's own box;
      // an outline would be outside it, where a box that scrolls (the cards' column on a very wide screen) clips.
      return { outline: style.outlineStyle, shadow: style.boxShadow, inside: box.top >= row.top && box.left >= row.left && box.bottom <= row.bottom };
    });
    expect(drawn.outline).toBe('none');
    expect(drawn.shadow).toContain('inset');
    expect(drawn.inside).toBe(true);
  }
});

test('an earlier leg of the live game opens in place and one tap returns to the live leg', async ({ page }) => {
  await openNight(page);
  const board = page.getByTestId('live-board');
  const tabs = board.getByTestId('leg-tabs').getByRole('button');
  await expect(tabs).toHaveCount(3);
  await expect(tabs.nth(0)).toContainText('青木 18本');
  await expect(tabs.nth(1)).toContainText('加藤 18本');
  await expect(tabs.nth(2)).toContainText('進行中');
  await expect(tabs.nth(2)).toHaveAttribute('aria-pressed', 'true');

  await tabs.nth(0).click();
  const past = board.getByTestId('past-leg');
  await expect(past).toContainText('Leg 1 (終了) のスコアを表示中');
  // Leg 1's own sheet: its last visits (61, then the finish) — not the live leg's.
  await expect(past.getByTestId('score-sheet')).toContainText('261');
  await expect(past.getByTestId('score-sheet')).toContainText('x2');
  await expect(board.getByTestId('live-scroll')).toBeHidden();
  // The live points left stay in sight.
  await expect(board.getByTestId('next-thrower')).toContainText('256');

  await tabs.nth(1).click();
  await expect(past).toContainText('Leg 2 (終了)');
  await expect(past.getByTestId('score-sheet')).toContainText('361');

  await board.getByTestId('back-to-live-leg').click();
  await expect(past).toHaveCount(0);
  await expect(board.getByTestId('live-scroll')).toBeVisible();
  await expect(tabs.nth(2)).toHaveAttribute('aria-pressed', 'true');
  await noSidewaysScroll(page);
});

test('an earlier game of the card opens in place; the live game stays one tap away', async ({ page }) => {
  await openNight(page);
  const focus = page.getByTestId('focus-card');
  const games = focus.getByTestId('game-tab');
  await expect(games).toHaveCount(5);
  await expect(games.nth(0)).toContainText('1-0');
  await expect(games.nth(1)).toContainText('1-2');
  await expect(games.nth(3)).toContainText('LIVE');
  await expect(games.nth(3)).toHaveAttribute('aria-pressed', 'true');
  // 2026-11-27: a game still to come opens too (its planned players); its chip says how far its order is.
  await expect(games.nth(4)).toBeEnabled();
  await expect(games.nth(4)).toContainText('予定');

  await games.nth(1).click();
  const block = focus.getByTestId('game-block');
  await expect(block).toContainText('ダブルス1');
  await expect(block).toContainText('青木 一郎 / 井上 次郎');
  await expect(block.getByTestId('game-view')).toContainText('Legs');
  await expect(focus.getByTestId('live-board')).toBeHidden();
  // One line keeps the live game in sight, and returns to it.
  const back = focus.getByTestId('back-to-live');
  await expect(back).toContainText('シングルス1 ・ Leg 3');
  await expect(back).toContainText('残り 120 / 256');
  await back.click();
  await expect(focus.getByTestId('live-board')).toBeVisible();
  await expect(block).toHaveCount(0);
  await expect(games.nth(3)).toHaveAttribute('aria-pressed', 'true');
});

test('right after a game ends, the previous game’s tab opens that game (the list of games is a few seconds behind)', async ({ page }) => {
  let next = false;
  await serveNight(page, { nextGameStarted: () => next });
  await page.goto('/');
  await page.getByRole('group', { name: 'よく使われるリーグ' }).getByRole('button', { name: 'ATDO' }).click();
  const focus = page.getByTestId('focus-card');
  const games = focus.getByTestId('game-tab');
  await expect(games.nth(3)).toContainText('LIVE');

  // Singles 2 starts: the live game says so at once; the game list still has Singles 1 unfinished.
  next = true;
  await expect(focus.getByTestId('live-leg')).toContainText('シングルス2');
  await expect(games.nth(4)).toContainText('LIVE');
  await expect(games.nth(4)).toHaveAttribute('aria-pressed', 'true');
  await expect(games.nth(4)).toBeEnabled();
  await expect(games.nth(3)).not.toContainText('LIVE');

  // The previous game's tab opens the previous game — not the live one again.
  await games.nth(3).click();
  await expect(games.nth(3)).toHaveAttribute('aria-pressed', 'true');
  await expect(focus.getByTestId('game-block')).toContainText('シングルス1');
  await expect(focus.getByTestId('game-block')).toContainText('青木 一郎');
  await expect(focus.getByTestId('live-board')).toBeHidden();
  await focus.getByTestId('back-to-live').click();
  await expect(focus.getByTestId('live-leg')).toContainText('シングルス2');
  await expect(games.nth(4)).toHaveAttribute('aria-pressed', 'true');
});

test('another team’s card is one tap away from anywhere on the page', async ({ page }) => {
  await openNight(page);
  // U-15 (2026-12-20): the list is a column of rows and no longer stays under the header (a long
  // list would cover the scoreboard). Scrolled past it, one line under the header holds the chosen
  // card and opens the list over the page; the line takes no room, so nothing below moves.
  const sheet = page.getByTestId('score-sheet').first();
  const dock = page.getByTestId('board-dock');
  await expect(dock).toHaveAttribute('data-docked', 'false');
  await settled(page);
  const docTop = (): Promise<number> => sheet.evaluate((el) => Math.round(el.getBoundingClientRect().top + window.scrollY));
  const restingAt = await docTop();
  await page.evaluate(() => window.scrollTo(0, 900));
  await expect(dock).toHaveAttribute('data-docked', 'true');
  expect(await docTop()).toBe(restingAt);
  const line = page.getByTestId('board-switch');
  await switchReady(page);
  await expect(line).toBeInViewport();
  await expect(line).toContainText('Arrows');
  const scrolled = await page.evaluate(() => window.scrollY);
  await line.click();
  await expect(page.getByTestId('panel-tile').nth(1)).toBeInViewport();
  expect(await page.evaluate(() => window.scrollY)).toBe(scrolled);
  await tapPanelRow(page, 1);
  await expect(page.getByTestId('focus-card')).toHaveAttribute('aria-label', 'Bulls 対 Doubles');
  await expect(page.getByTestId('focus-card').getByTestId('live-leg')).toContainText('ダブルス1');
  await page.evaluate(() => window.scrollTo(0, 0));
  await expect(dock).toHaveAttribute('data-docked', 'false');
  // (Not compared with the first position: another card is on the list now, and its row may be a line taller or shorter.)
  await noSidewaysScroll(page);
});

test('the players’ season figures sit with the scoreboard and open the player card', async ({ page }) => {
  await openNight(page);
  const focus = page.getByTestId('focus-card');
  const levels = focus.getByTestId('player-levels');
  await expect(levels).toContainText('75.15');
  await expect(levels).toContainText('Leg 21/30');
  await expect(levels).toContainText('60.00');
  await expect(levels).toContainText('Leg 13/30');
  // Who plays next, with their season average.
  // 2026-11-27: 「このあとの出場予定」 is now the order list (オーダー一覧, closed at first), with the same averages.
  await focus.getByTestId('order-overview-toggle').click();
  const sg02 = focus.getByTestId('order-overview-panel').locator('tbody').filter({ hasText: 'シングルス2' });
  await expect(sg02).toContainText('井上 次郎 (60.0)');
  await expect(sg02).toContainText('木村 守 (49.1)');
  await focus.getByTestId('order-overview-toggle').click();
  await levels.getByRole('button', { name: '加藤 健' }).click();
  await expect(page.getByRole('dialog')).toContainText('加藤 健');
});

test('a league whose event is a knockout tournament (JDO) shows its matches', async ({ page }) => {
  await serveNight(page);
  await page.goto('/');
  await page.getByRole('button', { name: 'JDO の大会・リーグを探す' }).click();
  await page.getByRole('button', { name: /Sample Open Darts Tournament/ }).click();
  await expect(page.getByTestId('watch-page')).toBeVisible();
  const hub = page.getByTestId('tournament-hub');
  await expect(hub).toBeVisible();
  // ウェルカム画面の検索から選んだ、対戦表のある大会: 「試合」タブの対戦表で開く。従来の一覧へも切り替えられる。
  await expect(page.getByRole('tab', { name: '試合・結果' })).toHaveAttribute('aria-selected', 'true');
  await expect(hub.getByTestId('draw-view')).toBeVisible();
  await hub.getByTestId('results-view').getByRole('radio', { name: '試合一覧' }).click();
  await expect(hub.getByTestId('competition-match')).toContainText('山田 太郎');
  await expect(hub.getByTestId('competition-match')).toContainText('3 - 1');
  await noSidewaysScroll(page);
});

test('on a large screen two cards sit side by side; phones keep one', async ({ page, isMobile }) => {
  const log = await serveNight(page);
  await page.goto('/');
  await page.getByRole('group', { name: 'よく使われるリーグ' }).getByRole('button', { name: 'ATDO' }).click();
  await expect(page.getByTestId('live-board')).toBeVisible();
  const toggle = page.getByTestId('pair-toggle');
  if (isMobile) {
    await expect(toggle).toHaveCount(0);
    await expect(page.getByTestId('focus-card')).toHaveCount(1);
    return;
  }
  await page.setViewportSize({ width: 1280, height: 900 });
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  const left = page.locator('[data-testid="focus-card"][data-pane="left"]');
  const right = page.locator('[data-testid="focus-card"][data-pane="right"]');
  await expect(left).toHaveAttribute('aria-label', '左: Arrows 対 Corks');
  await expect(right).toHaveAttribute('aria-label', '右: Bulls 対 Doubles');
  // Both live, each followed by its own card: the leg in progress and the points left.
  await expect(left.getByTestId('live-leg')).toContainText('シングルス1');
  await expect(right.getByTestId('live-leg')).toContainText('ダブルス1');
  await expect(left.getByTestId('next-thrower')).toContainText('256');
  await expect(right.getByTestId('next-thrower')).toBeVisible();
  await expect.poll(() => log.some((entry) => entry.startsWith('match/live') && entry.includes('c004'))).toBe(true);
  // The tiles say which pane holds them; side by side, with no sideways scroll.
  const tiles = page.getByTestId('board-tile');
  await expect(tiles.nth(0)).toHaveAttribute('data-pane', 'left');
  await expect(tiles.nth(1)).toHaveAttribute('data-pane', 'right');
  const a = (await left.boundingBox())!;
  const b = (await right.boundingBox())!;
  expect(b.x).toBeGreaterThanOrEqual(a.x + a.width);
  expect(Math.abs(a.y - b.y)).toBeLessThan(2);
  await noSidewaysScroll(page);
  // An earlier game opens in its own pane only.
  await left.getByTestId('game-tab').nth(1).click();
  await expect(left.getByTestId('game-block')).toContainText('ダブルス1');
  await expect(right.getByTestId('live-board')).toBeVisible();
  // Narrower than the pair width: one card again, the choice kept for when there is room.
  await page.setViewportSize({ width: 1000, height: 900 });
  await expect(page.getByTestId('focus-card')).toHaveCount(1);
  await expect(toggle).toHaveCount(0);
  await page.setViewportSize({ width: 1280, height: 900 });
  await expect(page.getByTestId('focus-card')).toHaveCount(2);
  await toggle.click();
  await expect(page.getByTestId('focus-card')).toHaveCount(1);
});

test('side by side: a card picked while one card was shown counts as the latest pick', async ({ page, isMobile }) => {
  test.skip(isMobile, 'two cards side by side are for large screens');
  await serveNight(page, { thirdCard: true });
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/');
  await page.getByRole('group', { name: 'よく使われるリーグ' }).getByRole('button', { name: 'ATDO' }).click();
  await expect(page.getByTestId('live-board')).toBeVisible();
  const tile = (name: string) => page.getByTestId('board-tile').filter({ hasText: name });
  const left = page.locator('[data-testid="focus-card"][data-pane="left"]');
  const right = page.locator('[data-testid="focus-card"][data-pane="right"]');
  await expect(page.getByTestId('board-tile')).toHaveCount(3);
  await page.getByTestId('pair-toggle').click();
  await expect(left).toHaveAttribute('aria-label', '左: Arrows 対 Corks');
  await expect(right).toHaveAttribute('aria-label', '右: Bulls 対 Doubles');

  // The third card (between games) goes to the right (the left was set last).
  await tile('休憩中').click();
  await expect(right).toHaveAttribute('aria-label', '右: Corks 対 Bulls');
  // Narrower: one card. Picking Bulls – Doubles there makes it the latest pick.
  await page.setViewportSize({ width: 1000, height: 900 });
  await expect(page.getByTestId('focus-card')).toHaveCount(1);
  await tile('Doubles').click();
  await expect(page.getByTestId('focus-card')).toHaveAttribute('aria-label', 'Bulls 対 Doubles');
  // Wider again: it stays, and the next pick replaces the older pane (the finished card).
  await page.setViewportSize({ width: 1280, height: 900 });
  await expect(left).toHaveAttribute('aria-label', '左: Bulls 対 Doubles');
  await expect(right).toHaveAttribute('aria-label', '右: Corks 対 Bulls');
  await tile('Arrows').click();
  await expect(left).toHaveAttribute('aria-label', '左: Bulls 対 Doubles');
  await expect(right).toHaveAttribute('aria-label', '右: Arrows 対 Corks');
});
