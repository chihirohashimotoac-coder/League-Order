import { expect, test, type Locator } from '@playwright/test';
import { N01_API_BASE_URL } from '../src/integrations/n01/endpoints';
import { serveNight, type Unmatched } from './liveNight';

/**
 * AUD-01 (Critical): ライブ観戦の左右。対戦カード Arrows – Corks のシングルスを、n01 が逆の順
 * (Corks が左) で返しても、画面はカードの順 (左 Arrows・右 Corks) のまま — 見出し・ライブスコア・
 * スコア表・ライブに戻る・イベントログ・終了後のゲーム詳細のどれも。n01 がカードと同じ順で返す夜と
 * 同じ画面になることを、同じテストを両方の順で通して確かめる (左右で違う値: 残り 120 / 256、2-1、3-2)。
 */

test.use({ serviceWorkers: 'block' });

const rowText = (row: Locator): Promise<string> => row.evaluate((tr) => [...tr.children].map((cell) => cell.textContent ?? '').join(' ').replace(/\s+/gu, ' ').trim());

async function expectLiveSheetInCardOrder(scope: Locator): Promise<void> {
  const board = scope.getByTestId('live-board');
  await expect(board.getByTestId('ns-name')).toHaveText(['* 青木 一郎', '加藤 健']);
  await expect(board.locator('.ns-big')).toHaveText(['120', '256加藤 健']);
  await expect(board.locator('.ns-col.side-1').getByTestId('next-thrower')).toContainText('256');
  await expect(board.locator('strong.ns-legs')).toHaveAttribute('aria-label', 'Leg 1 対 1');
  // ライブの Leg の 1 ラウンド目: 左に Arrows 60 → 441、右に Corks 85 → 416。
  expect(await rowText(board.getByTestId('live-scroll').locator('tbody tr').nth(1))).toBe('60 441 3 85 416');
  const tabs = board.getByTestId('leg-tabs').getByRole('button');
  await expect(tabs.nth(0)).toContainText('青木 18本');
  await expect(tabs.nth(1)).toContainText('加藤 18本');
}

for (const reversedSingles of [false, true]) {
  const order = reversedSingles ? 'n01 reversed' : 'n01 in the card’s order';

  test(`ライブ: the focus card, its live sheet, an earlier leg and an earlier game in the card’s order (${order})`, async ({ page }) => {
    await serveNight(page, { reversedSingles });
    await page.goto('/');
    await page.getByRole('group', { name: 'よく使われるリーグ' }).getByRole('button', { name: 'ATDO' }).click();
    const focus = page.getByTestId('focus-card');
    await expect(focus.locator('.focus-head')).toContainText('Arrows');
    await expect(focus.locator('.focus-head strong')).toHaveText('2 - 1');
    await expect(page.getByTestId('board-tile').first()).toContainText('S1 ・ Leg 3 (1-1)');
    await expect(page.getByTestId('board-tile').first()).toContainText('青木 一郎 vs 加藤 健');
    await expectLiveSheetInCardOrder(focus);
    // このまま終わった場合の順位 (予測) は従来どおり出る。
    await expect(focus.getByTestId('live-standings')).toBeVisible();
    await expect(focus.getByTestId('score-unsettled')).toHaveCount(0);

    // シーズン成績: 左に Arrows の選手。名前からその選手自身のカードが開く。
    const levels = focus.getByTestId('player-levels').locator('ul');
    await expect(levels.nth(0)).toContainText('青木 一郎');
    await expect(levels.nth(0)).toContainText('75.15');
    await expect(levels.nth(1)).toContainText('加藤 健');
    await expect(levels.nth(1)).toContainText('60.00');

    // 過去の Leg: Leg 1 のスコア表もカードの順 (Arrows 100 → 401、Corks 60 → 441)。そのあとライブへ戻る。
    const board = focus.getByTestId('live-board');
    await board.getByTestId('leg-tabs').getByRole('button').nth(0).click();
    expect(await rowText(board.getByTestId('past-leg').locator('tbody tr').nth(1))).toBe('100 401 3 60 441');
    await board.getByTestId('back-to-live-leg').click();
    await expectLiveSheetInCardOrder(focus);

    // 過去のゲーム (n01 でもカードの順) を開いてライブへ戻る: 二重に反転しない。
    await focus.getByTestId('game-tab').nth(1).click();
    await expect(focus.getByTestId('game-block')).toContainText('青木 一郎 / 井上 次郎');
    await expect(focus.getByTestId('back-to-live')).toContainText('シングルス1 ・ Leg 3 ・ 1-1 ・ 残り 120 / 256');
    await focus.getByTestId('back-to-live').click();
    await expectLiveSheetInCardOrder(focus);
    // ライブのゲームのチップ。
    await expect(focus.getByTestId('game-tab').nth(3)).toContainText('LIVE');

    await levels.nth(1).getByRole('button', { name: '加藤 健' }).click();
    await expect(page.getByRole('dialog')).toContainText('加藤 健');
    await expect(page.getByRole('dialog')).toContainText('Corks');
  });

  test(`ライブ: the next game, its end and the card’s end — score, chips and the event log in the card’s order (${order})`, async ({ page }) => {
    let phase = 0; // 0: シングルス1、1: シングルス2 の途中、2: 対戦終了 (Arrows 3-2、シングルス2 は 1-2)
    await serveNight(page, { reversedSingles, nextGameStarted: () => phase >= 1, cardEnded: () => phase >= 2 });
    await page.goto('/');
    await page.getByRole('group', { name: 'よく使われるリーグ' }).getByRole('button', { name: 'ATDO' }).click();
    const focus = page.getByTestId('focus-card');
    await expectLiveSheetInCardOrder(focus);

    phase = 1;
    await expect(focus.getByTestId('live-leg')).toContainText('シングルス2');
    await expect(focus.getByTestId('live-board').getByTestId('ns-name')).toHaveText(['* 井上 次郎', '木村 守']);
    await expect(focus.getByTestId('live-board').locator('.ns-big')).toHaveText(['441', '501木村 守']);
    await expect(focus.locator('.focus-head strong')).toHaveText('3 - 1');

    phase = 2;
    await expect(focus.locator('.focus-head strong')).toHaveText('3 - 2');
    await expect(focus.getByTestId('game-tab').nth(4)).toContainText('1-2');
    const events = focus.getByTestId('events');
    await expect(events).toContainText('シングルス2 決着 (1-2)');
    await expect(events).toContainText('対戦終了 3-2');
  });

  test(`日程・結果: the card followed live, then its last game over — the same sides throughout (${order})`, async ({ page }) => {
    let phase = 0;
    await serveNight(page, { reversedSingles, nextGameStarted: () => phase >= 1, cardEnded: () => phase >= 2 });
    await page.goto('/');
    await page.getByRole('group', { name: 'よく使われるリーグ' }).getByRole('button', { name: 'ATDO' }).click();
    await page.getByRole('tab', { name: '試合・結果' }).click();
    await page.getByTestId('match-card').filter({ hasText: 'Corks' }).filter({ hasText: '進行中' }).first().click();
    const detail = page.getByTestId('match-detail');
    await expect(detail.locator('.focus-head strong')).toHaveText('2 - 1');
    await expectLiveSheetInCardOrder(detail);
    await detail.getByTestId('game-tab').nth(1).click();
    await expect(detail.getByTestId('back-to-live')).toContainText('シングルス1 ・ Leg 3 ・ 1-1 ・ 残り 120 / 256');
    await detail.getByTestId('back-to-live').click();
    await expectLiveSheetInCardOrder(detail);

    phase = 1;
    await expect(detail.getByTestId('live-board').getByTestId('ns-name')).toHaveText(['* 井上 次郎', '木村 守']);
    phase = 2;
    // ライブのスコアボードから終了したゲームの詳細へ: 左は Arrows の選手のまま。
    await expect(detail.getByTestId('game-tab').nth(4)).toContainText('1-2');
    await expect(detail.locator('.focus-head strong')).toHaveText('3 - 2');
    const panel = detail.getByTestId('game-panel');
    await expect(panel).toContainText('シングルス2');
    await expect(panel.locator('table.gv-compare thead th').first()).toHaveText('井上 次郎');
    await expect(panel.locator('table.gv-compare tbody tr').filter({ hasText: 'Legs' })).toHaveText(/^\s*1\s*Legs\s*2\s*$/u);
  });
}

/**
 * 両側のチーム ID でカードの 2 チームと照合できないシングルス (n01 は [Corks, Arrows] の順で、tpid が
 * 欠ける・カードにない・重複する)。片側の ID からもう片側を推測せず、スコアをどちらのチームにも結び付けない:
 * カードの獲得ゲーム・ボードの Leg 数・「ライブに戻る」の Leg 数と残り点数・イベントログのスコアを出さず、
 * スコアボードは n01 の順のまま、照合できないことを示す。照合できたゲーム (チーム戦・ダブルス) はそのまま。
 */
for (const unmatched of ['left', 'right', 'both', 'foreign', 'duplicate'] as Unmatched[]) {
  test(`ライブ: チームを照合できないシングルス (${unmatched}) — スコアをどちらのチームにも結び付けない`, async ({ page }) => {
    let phase = 0;
    await serveNight(page, { reversedSingles: true, unmatchedSingles: unmatched, nextGameStarted: () => phase >= 1, cardEnded: () => phase >= 2 });
    await page.goto('/');
    await page.getByRole('group', { name: 'よく使われるリーグ' }).getByRole('button', { name: 'ATDO' }).click();
    const focus = page.getByTestId('focus-card');
    // 獲得ゲーム: 終了ゲームはどれも照合できる (シングルス1 は進行中) ので、従来どおり 2-1。予測も出る。
    await expect(focus.locator('.focus-head strong')).toHaveText('2 - 1');
    await expect(focus.getByTestId('live-standings')).toBeVisible();
    const tile = page.getByTestId('board-tile').first();
    await expect(tile).toContainText('S1 ・ Leg 3');
    await expect(tile).not.toContainText('(1-1)');
    await expect(tile).not.toContainText('vs');
    // スコアボード: n01 の順 (選手名と値の対応は n01 のまま) で、照合できないことを示す。
    const board = focus.getByTestId('live-board');
    await expect(focus.getByTestId('unmatched-sides')).toBeVisible();
    await expect(board.getByTestId('ns-name')).toHaveText(['加藤 健', '* 青木 一郎']);
    await expect(board.locator('.ns-big')).toHaveText(['256加藤 健', '120']);
    // シーズン成績 (チーム ID と選手名で引く) は、どのチームか確かめられないので出さない。
    await expect(focus.getByTestId('player-levels')).toHaveCount(0);

    await focus.getByTestId('game-tab').nth(1).click();
    await expect(focus.getByTestId('back-to-live')).toHaveText(/シングルス1 ・ Leg 3\s*ライブに戻る/u);
    await focus.getByTestId('back-to-live').click();
    await expect(focus.getByTestId('unmatched-sides')).toBeVisible();

    phase = 1;
    await expect(board.getByTestId('ns-name')).toHaveText(['木村 守', '* 井上 次郎']);
    phase = 2;
    const events = focus.getByTestId('events');
    await expect(events).toContainText('対戦終了');
    await expect(events).toContainText('シングルス2 決着');
    await expect(events).not.toContainText(/決着\s*\(/u);
    await expect(events).not.toContainText(/対戦終了\s*\d+-\d+/u);
    // 照合できない終了ゲームがあるので、対戦全体の獲得ゲームは集計未確定 (2-1 を確定スコアとして出さない)。順位予測も保留。
    await expect(focus.locator('.focus-head strong')).toHaveText('— - —');
    await expect(focus.getByTestId('score-unsettled')).toBeVisible();
    await expect(focus.getByTestId('live-standings')).toHaveCount(0);
    await expect(focus.getByTestId('standings-held')).toContainText('順位予測なし');
    // シングルス2 のチップ: Leg 数も勝者も出さない。
    await expect(focus.getByTestId('game-tab').nth(4)).not.toContainText(/\d-\d/u);
  });
}

test('日程・結果: チームを照合できないシングルス (left) — ライブも終了後のゲーム詳細も n01 の順で、照合できないことを示す', async ({ page }) => {
  let phase = 0;
  await serveNight(page, { reversedSingles: true, unmatchedSingles: 'left', nextGameStarted: () => phase >= 1, cardEnded: () => phase >= 2 });
  await page.goto('/');
  await page.getByRole('group', { name: 'よく使われるリーグ' }).getByRole('button', { name: 'ATDO' }).click();
  await page.getByRole('tab', { name: '試合・結果' }).click();
  await page.getByTestId('match-card').filter({ hasText: 'Corks' }).filter({ hasText: '進行中' }).first().click();
  const detail = page.getByTestId('match-detail');
  await expect(detail.getByTestId('unmatched-sides')).toBeVisible();
  await expect(detail.getByTestId('live-board').getByTestId('ns-name')).toHaveText(['加藤 健', '* 青木 一郎']);
  await detail.getByTestId('game-tab').nth(1).click();
  await expect(detail.getByTestId('back-to-live')).toHaveText(/シングルス1 ・ Leg 3\s*ライブに戻る/u);
  await detail.getByTestId('back-to-live').click();

  phase = 1;
  await expect(detail.getByTestId('live-board').getByTestId('ns-name')).toHaveText(['木村 守', '* 井上 次郎']);
  phase = 2;
  await expect(detail.getByTestId('game-tab').nth(4)).not.toContainText(/\d-\d/u);
  const panel = detail.getByTestId('game-panel');
  await expect(panel).toContainText('シングルス2');
  await expect(panel.getByTestId('unmatched-sides')).toBeVisible();
  // 終了後のゲーム詳細も n01 の順 (n01 の左 = 木村 守)。
  await expect(panel.locator('table.gv-compare thead th').first()).toHaveText('木村 守');
  // 対戦全体の獲得ゲームは集計未確定 (ライブタブと同じ)。
  await expect(detail.locator('.focus-head strong')).toHaveText('— - —');
  await expect(detail.getByTestId('score-unsettled')).toBeVisible();
});

test('ライブ: 同じディビジョンの別の対戦に照合できない終了ゲームがあれば、順位予測を保留して理由を示す', async ({ page }) => {
  await serveNight(page, { unmatchedOtherCard: true });
  await page.goto('/');
  await page.getByRole('group', { name: 'よく使われるリーグ' }).getByRole('button', { name: 'ATDO' }).click();
  const focus = page.getByTestId('focus-card');
  // 見ている対戦は正常: 獲得ゲームはそのまま。
  await expect(focus.locator('.focus-head strong')).toHaveText('2 - 1');
  await expect(focus.getByTestId('score-unsettled')).toHaveCount(0);
  await expect(focus.getByTestId('live-standings')).toHaveCount(0);
  await expect(focus.getByTestId('standings-held')).toContainText('順位予測なし');
  // 別の対戦 (Bulls – Doubles) のボードは集計未確定。
  await expect(page.getByTestId('board-tile').filter({ hasText: 'Bulls' })).toContainText('未確定');
});

// フィクスチャ自体の確認: 逆順の夜は本当に n01 の逆の順で返す (そうでなければ上のテストは何も確かめていない)。
test('the reversed night answers Corks first, as n01 may', async ({ page }) => {
  await serveNight(page, { reversedSingles: true });
  await page.goto('/');
  const live = await page.evaluate(async (base) => (await fetch(`${base}/match/live?tmid=t_Test_0001_lg_0_c003_AAAA_CCCC`)).json(), N01_API_BASE_URL);
  expect(live.players.map((p: { tpid: string }) => p.tpid)).toEqual(['CCCC', 'AAAA']);
  expect(live.leg.left).toEqual([256, 120]);
});

test('the unmatched night answers the singles with the team ids replaced', async ({ page }) => {
  await serveNight(page, { reversedSingles: true, unmatchedSingles: 'foreign' });
  await page.goto('/');
  const live = await page.evaluate(async (base) => (await fetch(`${base}/match/live?tmid=t_Test_0001_lg_0_c003_AAAA_CCCC`)).json(), N01_API_BASE_URL);
  expect(live.players.map((p: { tpid: string; name: string }) => [p.tpid, p.name])).toEqual([['ZZZZ', 'Corks'], ['AAAA', 'Arrows']]);
});
