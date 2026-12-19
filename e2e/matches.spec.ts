import { expect, test, type Page } from '@playwright/test';
import { pinFixtureClock, serveN01 } from './n01Server';
import { N01_API_BASE_URL } from '../src/integrations/n01/endpoints';
import { fakeWakeLock, setPageHidden, wakeHeld, wakeRecord } from './wakeLockFake';
import { LGID, TDID, list, liveBody, tournamentDoc } from '../src/features/matches/testFixtures';
import { c001Rows, officialC001, serveN01Canned, today } from './cannedN01';

/**
 * The 2026-11 update in a real browser: the appearance-count questions, ATDO's caps applied
 * without asking, MATCH RESULTS and LIVE MATCH on canned n01 responses (no network).
 */

test.use({ serviceWorkers: 'block' });

async function openSample(page: Page): Promise<void> {
  await page.goto('/');
  await page.getByRole('button', { name: 'サンプルで試す' }).click();
  await expect(page.getByRole('heading', { name: 'サンプルチーム', level: 1 })).toBeVisible();
  await expect(page.locator('.toast')).toHaveCount(0, { timeout: 6000 });
}

async function noSidewaysScroll(page: Page): Promise<void> {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
}

test.describe('appearance-count questions (出場回数の確認)', () => {
  test('asks only the kinds played twice, generates nothing unanswered, and keeps the answer', async ({ page }) => {
    await openSample(page);
    await page.getByRole('button', { name: /^(次戦の)?オーダーを作る$/ }).click();
    // 標準6ゲーム: Singles ×3, Doubles ×2, Trios ×1.
    await expect(page.getByTestId('rule-conditions-pending')).toContainText('ダブルス・シングルス');
    await page.getByRole('button', { name: 'オーダーを生成' }).click();
    const dialog = page.getByRole('dialog', { name: '出場回数の確認' });
    await expect(dialog.getByRole('radiogroup')).toHaveCount(2);
    await expect(dialog).toContainText('同じ選手がダブルスに2回出場しても良いですか？');
    await expect(dialog).toContainText('同じ選手がシングルスに2回出場しても良いですか？');
    await expect(dialog).not.toContainText('トリオス');
    await expect(dialog.getByTestId('rule-questions-confirm')).toBeDisabled();
    await dialog.getByRole('radiogroup').nth(0).getByRole('radio', { name: 'いいえ' }).click();
    await expect(dialog.getByTestId('rule-questions-confirm')).toBeDisabled();
    await dialog.getByRole('radiogroup').nth(1).getByRole('radio', { name: 'はい' }).click();
    await dialog.getByTestId('rule-questions-confirm').click();
    await expect(page.getByRole('heading', { name: 'オーダー結果' })).toBeVisible();
    // The order keeps to it: nobody in both Doubles.
    const doubles = await page.locator('.order-game').filter({ hasText: 'Doubles' }).allInnerTexts();
    expect(doubles).toHaveLength(2);

    await page.reload();
    await expect(page.getByRole('heading', { name: 'サンプルチーム', level: 1 })).toBeVisible();
    await page.getByRole('button', { name: /^(次戦の)?オーダーを作る$/ }).click();
    await expect(page.getByTestId('rule-conditions-pending')).toHaveCount(0);
    await expect(page.getByTestId('rule-conditions-own')).toContainText('ダブルス: 1人1回まで');
    await expect(page.getByTestId('rule-conditions-own')).toContainText('シングルス: 1人2回まで');
    await noSidewaysScroll(page);
  });

  test('ATDO: Singles and Doubles are capped once per player with no question, labelled as the league’s rule', async ({ page }) => {
    await pinFixtureClock(page);
    await serveN01(page);
    await page.goto('/');
    await page.getByRole('button', { name: 'n01から作成' }).click();
    const wizard = page.getByRole('dialog', { name: 'n01から作成' });
    await wizard.getByRole('button', { name: 'ATDO', exact: true }).click();
    await wizard.getByRole('button', { name: /kalavinka/ }).click();
    await wizard.getByRole('button', { name: 'このチームを作成' }).click();
    await expect(page.getByRole('heading', { name: 'kalavinka', level: 1 })).toBeVisible();
    await page.locator('.tab-bar').getByRole('button', { name: 'オーダー', exact: true }).click();
    const league = page.getByTestId('rule-conditions-league');
    await expect(league).toContainText('大会の規則: ATDO の出場規則 (利用者の確定要件・公式規約は未確認)');
    await expect(league).toContainText('シングルス: 1人1回まで');
    await expect(league).toContainText('ダブルス: 1人1回まで');
    await expect(league).toContainText('1 対戦カード');
    await expect(page.getByTestId('rule-conditions-pending')).toHaveCount(0);
  });
});

async function watchWithoutTeam(page: Page): Promise<void> {
  await page.goto('/');
  // 「リーグ・大会を見る」: no team needed.
  await page.getByRole('group', { name: 'よく使われるリーグ' }).getByRole('button', { name: 'ATDO' }).click();
  await expect(page.getByTestId('watch-page')).toBeVisible();
}

test.describe('player card (選手カード)', () => {
  test('a registered team’s player: season figures from the throws, and the next order one tap away', async ({ page }) => {
    // A team made from n01 (ATDO) ...
    await pinFixtureClock(page);
    await serveN01(page);
    await page.goto('/');
    await page.getByRole('button', { name: 'n01から作成' }).click();
    const wizard = page.getByRole('dialog', { name: 'n01から作成' });
    await wizard.getByRole('button', { name: 'ATDO', exact: true }).click();
    await wizard.getByRole('button', { name: /kalavinka/ }).click();
    await wizard.getByRole('button', { name: 'このチームを作成' }).click();
    await expect(page.getByRole('heading', { name: 'kalavinka', level: 1 })).toBeVisible();
    // ... found by its exact name in a season of the same league (Arrows renamed kalavinka).
    await page.unroute(`${N01_API_BASE_URL}/**`);
    await serveN01Canned(page);
    await page.route(
      (url) => url.pathname.endsWith('/tournament/get') && url.searchParams.get('tdid') === TDID,
      (route) =>
        route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(tournamentDoc(officialC001)).replaceAll('"Arrows"', '"kalavinka"').replaceAll(LGID, 'lg_l3hI_3397') }),
    );
    await page.getByTestId('home-results').click();
    await page.getByRole('tab', { name: 'スタッツ' }).click();
    await page.getByTestId('stats-tab').getByRole('button', { name: 'A1', exact: true }).click();
    const card = page.getByTestId('player-card');
    await expect(card).toContainText('Singles 01 平均');
    await expect(card).toContainText('上がり圏');
    await expect(card).not.toContainText('集計中');
    await expect(card).toContainText('180');
    await noSidewaysScroll(page);
    await card.getByRole('button', { name: 'kalavinka の次戦オーダーを作る' }).click();
    await expect(page.getByTestId('rule-conditions-league')).toBeVisible();
  });
});

test.describe('watching without a team (リーグ・大会を見る)', () => {
  test('live: today’s cards, the card’s flow, scoreboard, estimate, upcoming lineup; it stops when the card ends', async ({ page }) => {
    let n = 0;
    const log = await serveN01Canned(page, () => {
      n += 1;
      const body = liveBody({ mid: 'c003_db01', schid: 'db01', title: 'Test League A Division ダブルス1', sets: [1, 0] });
      if (n < 3) return body;
      return { ...body, updateTime: 1_800_000_020_000, end_match: 1, end_schedule: 1, sets: [3, 2] };
    });
    await watchWithoutTeam(page);
    await expect(page.getByTestId('board-tile')).toHaveCount(1);
    await expect(page.getByTestId('board-tile')).toContainText('Arrows');
    await expect(page.getByTestId('board-tile')).toContainText('1-0');
    const focus = page.getByTestId('focus-card');
    await expect(focus.getByTestId('game-tab')).toHaveCount(5);
    await expect(focus.getByTestId('estimate')).toContainText('予測');
    await focus.getByTestId('estimate').click();
    await expect(focus.getByTestId('card-trail')).toContainText('Arrows の勝率 (予測) の推移');
    await expect(focus.getByTestId('next-thrower')).toContainText('C1');
    // 2026-11-27: 「このあとの出場予定」 is now the order list (オーダー一覧, closed at first), with the same season averages.
    await focus.getByTestId('order-overview-toggle').click();
    const sg01 = focus.getByTestId('order-overview-panel').locator('tbody').filter({ hasText: 'シングルス1' });
    await expect(sg01).toContainText('A1 (75.2)');
    await expect(sg01).toContainText('C1');
    await expect(sg01).toContainText('開始前・確定済み');
    await focus.getByTestId('order-overview-toggle').click();
    // The game in progress as a scoreboard: Scored / To Go, the points left, the game's figures,
    // then League Order's own figures (leg / game chance).
    const board = focus.getByTestId('live-board');
    await expect(board.getByTestId('score-sheet')).toContainText('To Go');
    await expect(board.getByTestId('score-sheet')).toContainText('321');
    await expect(board.getByTestId('race-chart')).toContainText('点先行');
    await expect(board).toContainText('3 Darts');
    await expect(board.getByTestId('league-order-plus')).toBeVisible();
    await expect(board.getByTestId('leg-chance')).toContainText('%');
    await expect(focus.getByTestId('live-status')).toContainText('終了しました', { timeout: 15_000 });
    await expect(focus.locator('.focus-head')).toContainText('3 - 2');
    const lives = log.filter((entry) => entry.startsWith('match/live'));
    expect(lives.slice(1).every((entry) => entry.includes('since='))).toBe(true);
    const count = lives.length;
    await page.waitForTimeout(3500);
    expect(log.filter((entry) => entry.startsWith('match/live')).length).toBe(count);
    await noSidewaysScroll(page);
  });

  test('live: the screen stays on while a card is followed — through a failed read, not while hidden or on another tab — and lets go when the card ends', async ({ page }) => {
    await fakeWakeLock(page);
    let stage: 'on' | 'failing' | 'ended' = 'on';
    const body = liveBody({ mid: 'c003_db01', schid: 'db01', title: 'Test League A Division ダブルス1', sets: [1, 0] });
    await serveN01Canned(page, () => (stage === 'failing' ? { result: -51, error: 'temporarily unavailable' } : stage === 'ended' ? { ...body, updateTime: 1_800_000_020_000, end_match: 1, end_schedule: 1, sets: [3, 2] } : body));
    await watchWithoutTeam(page);
    const focus = page.getByTestId('focus-card');
    await expect(focus.getByTestId('live-status')).toContainText('自動更新中');
    await expect.poll(() => wakeHeld(page)).toBe(1);

    stage = 'failing'; // n01 に一時的につながらない: 最後に確認した状態 (進行中) のまま
    await expect(focus.getByTestId('live-status')).toContainText('取得エラー');
    expect(await wakeHeld(page)).toBe(1);
    stage = 'on';
    await expect(focus.getByTestId('live-status')).toContainText('自動更新中', { timeout: 20_000 });
    expect(await wakeHeld(page)).toBe(1);

    await setPageHidden(page, true);
    await expect(focus.getByTestId('live-status')).toContainText('一時停止中');
    expect(await wakeHeld(page)).toBe(0);
    await setPageHidden(page, false);
    await expect.poll(() => wakeHeld(page)).toBe(1);

    await page.getByRole('tab', { name: '順位', exact: true }).click(); // 同じ画面の別のタブ
    await expect.poll(() => wakeHeld(page)).toBe(0);
    await page.getByRole('tab', { name: 'ライブ', exact: true }).click();
    await expect(focus.getByTestId('live-status')).toContainText('自動更新中');
    await expect.poll(() => wakeHeld(page)).toBe(1);

    stage = 'ended'; // end_schedule: 対戦の終了
    await expect(focus.getByTestId('live-status')).toContainText('終了しました');
    await expect.poll(() => wakeHeld(page)).toBe(0);
    expect((await wakeRecord(page)).max).toBe(1);
  });

  test('results → match center → a game’s Details and score sheet; standings with the round robin; stats', async ({ page }) => {
    const log = await serveN01Canned(page);
    await watchWithoutTeam(page);
    await page.getByRole('tab', { name: '試合・結果' }).click();
    const cards = page.getByTestId('match-card');
    await expect(cards).toHaveCount(4);
    await expect(page.getByTestId('results-tab')).toContainText('第1戦');
    await cards.filter({ hasText: '結果確定' }).first().click();
    const detail = page.getByTestId('match-detail');
    await expect(detail).toContainText('公式結果 (n01)');
    await detail.getByTestId('game-tab').nth(3).click();
    const view = detail.getByTestId('game-view');
    await expect(view).toContainText('180');
    await expect(view).toContainText('High Out');
    await expect(view.getByTestId('score-sheet')).toContainText('x3');
    // League Order's own figures: the points-left race of the leg, the visits started on a finish.
    await expect(view.getByTestId('race-chart')).toContainText('15 本で上がり');
    await expect(view.getByTestId('finish-chances')).toContainText('1/2');
    // 見どころ: read from every finished game's throws; a line opens that leg with the visit marked.
    const highlights = detail.getByTestId('highlights');
    await expect(highlights).toContainText('180');
    await expect(highlights).toContainText('最短');
    await expect(detail.getByTestId('card-trail')).toContainText('このカードを除く');
    await highlights.locator('.hl-row').filter({ hasText: '180' }).first().click();
    await expect(detail.getByTestId('game-view').locator('tr.marked td.mark')).toHaveText('180');
    // 起用傾向: who each team put in which game, from the games played.
    await detail.locator('.focus-head').getByRole('button').first().click();
    await expect(page.getByTestId('slot-usage')).toContainText('起用傾向');
    await expect(page.getByTestId('slot-usage')).toContainText('A1');
    await page.getByRole('button', { name: '閉じる' }).click();
    await expect(detail.getByTestId('intel-opponent')).toContainText('対戦 (公式)');
    await noSidewaysScroll(page);
    await detail.getByRole('button', { name: /一覧に戻る/ }).click();

    await page.getByRole('tab', { name: '順位' }).click();
    await expect(page.getByTestId('standings-tab')).toContainText('Arrows');
    await page.getByText('星取表 (獲得ゲーム数 ・ n01 公式結果)').first().click();
    await expect(page.getByTestId('round-robin')).toContainText('3-2');
    await page.getByRole('tab', { name: 'スタッツ' }).click();
    await expect(page.getByTestId('stats-tab').locator('tbody tr').first()).toContainText('A1');
    await expect(page.getByTestId('stats-tab').locator('tbody tr').first()).toContainText('75.15');
    await noSidewaysScroll(page);
    // Read operations only.
    expect(log.every((entry) => /^(league\/tournament\/list|tournament\/(get|standings|stats)|league\/schedule\/get|match\/(list|get|live|throws)|team\/(order|player)\/list)\?/u.test(entry))).toBe(true);
  });

  test('a tournament by id: matches by stage, a game on its own page, round-robin standings', async ({ page }) => {
    await serveN01Canned(page);
    await watchWithoutTeam(page);
    await page.getByRole('button', { name: /見るものを変更/ }).click();
    await page.getByLabel('リーグ・大会を検索').fill('https://n01darts.com/n01/tournament/comp.php?id=t_Tour_0001');
    await page.getByRole('button', { name: '検索' }).click();
    const hub = page.getByTestId('tournament-hub');
    await expect(hub).toContainText('Autumn Open');
    await expect(hub.getByTestId('competition-match')).toHaveCount(1);
    await page.getByRole('tab', { name: '試合・結果' }).click();
    await expect(hub).toContainText('ラウンドロビン Group A');
    await expect(hub.getByTestId('competition-match')).toHaveCount(2);
    await hub.getByTestId('competition-match').filter({ hasText: '終了' }).click();
    // A page of its own (phone and PC alike), no sheet; back returns to the rounds as they were left.
    const setPage = page.getByTestId('set-page');
    await expect(setPage.getByTestId('score-sheet')).toBeVisible();
    await expect(page.getByTestId('match-sheet')).toHaveCount(0);
    await expect(hub).toBeHidden();
    await page.getByTestId('set-page-back').click();
    await expect(hub).toBeVisible();
    await expect(hub.getByTestId('competition-match')).toHaveCount(2);
    await page.getByRole('tab', { name: '順位' }).click();
    await expect(hub).toContainText('Ann');
    await noSidewaysScroll(page);
  });

  test('a followed player (注目選手) is listed first on the live board, and stays followed after a reload', async ({ page }) => {
    await serveN01Canned(page, () => liveBody({ mid: 'c003_db01', schid: 'db01', title: 'Test League A Division ダブルス1', sets: [1, 0] }));
    await watchWithoutTeam(page);
    await page.getByRole('tab', { name: 'スタッツ' }).click();
    await page.getByTestId('stats-tab').getByRole('button', { name: 'A1', exact: true }).click();
    await page.getByTestId('player-card').getByRole('button', { name: /注目選手に追加/ }).click();
    await expect(page.getByTestId('player-card').getByRole('button', { name: /注目選手から外す/ })).toHaveAttribute('aria-pressed', 'true');
    await page.getByRole('button', { name: '閉じる' }).click();
    await page.getByRole('tab', { name: 'ライブ', exact: true }).click();
    const followed = page.getByTestId('followed-now');
    await expect(followed).toContainText('A1');
    await expect(followed).toContainText('ダブルス1 出場中');
    await page.reload();
    await page.getByRole('tab', { name: 'ライブ', exact: true }).click();
    await expect(page.getByTestId('followed-now')).toContainText('A1');
    await noSidewaysScroll(page);
  });

  test('a season past 3,000 games: no season figure or prediction from the part read; official results and the games stay', async ({ page }) => {
    // n01 がシーズンに 3,001 試合以上を返す: 30 ページ (3,000 件) を読んでも、その先に 1 件ある。
    const filler = (n: number): unknown => ({ ...(c001Rows()[3] as object), mid: `fill_${n}`, tmid: `${TDID}_lg_0_zfill_AAAA_BBBB`, startTime: 1_700_000_000 + n });
    const log = await serveN01Canned(
      page,
      () => liveBody({ mid: 'c003_db01', schid: 'db01', title: 'Test League A Division ダブルス1', sets: [1, 0] }),
      (operation, q) => {
        if (operation !== 'match/list' || q.get('tdid') !== TDID || q.get('tmid__regex') !== '_lg_' || q.get('startTime__gte')) return null;
        const skip = Number(q.get('skip') ?? 0);
        const count = Number(q.get('count'));
        const head = skip === 0 ? [...c001Rows(), ...today()] : [];
        return list([...head, ...Array.from({ length: count - head.length }, (_, i) => filler(skip + head.length + i))]);
      },
    );
    await watchWithoutTeam(page);
    // ライブ: 予測は出さず、理由を出す。
    const focus = page.getByTestId('focus-card');
    await expect(focus.getByTestId('game-tab')).toHaveCount(5);
    await expect(focus.getByTestId('estimate-note')).toContainText('シーズンの全試合を取得できていない');
    await expect(focus.getByTestId('estimate')).toHaveCount(0);
    // 日程・結果: 公式の結果・直接対戦と個々の試合は見られる。種別勝率・平均・勝率の推移は「—」と理由。
    await page.getByRole('tab', { name: '試合・結果' }).click();
    await page.getByTestId('match-card').filter({ hasText: '結果確定' }).first().click();
    const detail = page.getByTestId('match-detail');
    await expect(detail).toContainText('公式結果 (n01)');
    await detail.getByTestId('game-tab').nth(3).click();
    await expect(detail.getByTestId('game-view')).toContainText('High Out');
    await expect(detail.getByTestId('card-trail-note')).toContainText('シーズンの全試合を取得できていない');
    await expect(detail.getByTestId('card-trail')).toHaveCount(0);
    await expect(detail.getByTestId('intel-opponent')).toContainText('対戦 (公式)');
    await expect(detail.getByTestId('intel-games-note')).toContainText('シーズンの全試合を取得できていない');
    await expect(detail.getByTestId('intel-h2h')).toContainText('3-2');
    // チーム: 公式の戦績と対戦は出し、種別勝率・メンバーの成績・起用傾向は出さない。
    await detail.locator('.focus-head').getByRole('button').first().click();
    const sheet = page.getByTestId('team-sheet');
    await expect(sheet).toContainText('1勝 0分 0敗 (公式) ・ 種別勝率 —');
    await expect(sheet.getByTestId('team-sheet-games-note')).toContainText('シーズンの全試合を取得できていない');
    await expect(sheet.getByTestId('player-forms')).toHaveCount(0);
    await expect(sheet.getByTestId('slot-usage')).toHaveCount(0);
    await noSidewaysScroll(page);
    await page.getByRole('button', { name: '閉じる' }).click();
    // 選手カード: シーズンの数字は「—」(0 にしない)。投擲記録も読まない。
    await page.getByRole('tab', { name: 'スタッツ' }).click();
    await page.getByTestId('stats-tab').getByRole('button', { name: 'A1', exact: true }).click();
    const card = page.getByTestId('player-card');
    await expect(card.getByTestId('player-card-games-note')).toContainText('シーズンの全試合を取得できていない');
    await expect(card.locator('.pc-big')).toHaveText('—');
    await expect(card.locator('.pc-grid dd').first()).toHaveText('—');
    // 選手ページ: 新しい順のチームの一覧を最後まで読めれば今季を確かめられるので、Singles 01 平均と推移を出す。
    await card.getByTestId('open-player-page').click();
    await expect(page.getByTestId('player-season-stats')).toContainText('Singles 01 平均');
    await expect(page.getByTestId('player-season-stats')).toContainText('試合');
    await expect(page.getByTestId('player-trend-note')).toHaveCount(0);
    // 1 シーズン 31 回 (30 ページ + 終端の 1 件) で止まり、終端の確認は 1 件だけ読む。
    const seasonReads = log.filter((entry) => entry.startsWith('match/list?') && entry.includes('tmid__regex=_lg_') && !entry.includes('startTime__gte'));
    expect(seasonReads).toHaveLength(31);
    expect(seasonReads.filter((entry) => entry.includes('skip=3000')).map((entry) => /[?&]count=1(&|$)/u.test(entry))).toEqual([true]);
    expect(log.some((entry) => entry.startsWith('match/throws?') && entry.includes('fill_'))).toBe(false);
  });

  test('the season game list fails: the team shows its official record and the reason, nothing counted from games', async ({ page }) => {
    await serveN01Canned(page, undefined, (operation, q) =>
      operation === 'match/list' && q.get('tdid') === TDID && q.get('tmid__regex') === '_lg_' && !q.get('startTime__gte') ? { result: -1, error: 'not found' } : null,
    );
    await watchWithoutTeam(page);
    await page.getByRole('tab', { name: '試合・結果' }).click();
    await page.getByTestId('match-card').filter({ hasText: '結果確定' }).first().click();
    const detail = page.getByTestId('match-detail');
    await expect(detail.getByTestId('intel-games-note')).toContainText('試合一覧を取得できませんでした');
    await detail.locator('.focus-head').getByRole('button').first().click();
    const sheet = page.getByTestId('team-sheet');
    await expect(sheet).toContainText('1勝 0分 0敗 (公式) ・ 種別勝率 —');
    await expect(sheet).toContainText('第1戦: vs Bulls 3-2');
    await expect(sheet.getByTestId('team-sheet-games-note')).toContainText('試合一覧を取得できませんでした');
    await expect(sheet.getByTestId('player-forms')).toHaveCount(0);
  });

  test('only the fixtures fail: the team shows no official record (never 0 wins), the figures from a whole game list stay', async ({ page }) => {
    await serveN01Canned(page, undefined, (operation) => (operation === 'league/schedule/get' ? { result: -1, error: 'not found' } : null));
    await watchWithoutTeam(page);
    await page.getByRole('tab', { name: 'スタッツ' }).click();
    await page.getByTestId('stats-tab').getByRole('button', { name: 'A1', exact: true }).click();
    await page.getByTestId('player-card').getByRole('button', { name: 'Arrows' }).click();
    const sheet = page.getByTestId('team-sheet');
    await expect(sheet).toContainText('公式の戦績 —');
    await expect(sheet).not.toContainText('0勝');
    await expect(sheet.getByTestId('team-sheet-fixtures-note')).toContainText('日程を取得できませんでした');
    await expect(sheet.getByTestId('player-forms')).toContainText('A1');
    await expect(sheet.getByTestId('team-sheet-games-note')).toHaveCount(0);
  });

  test('a season past 3,000 games and the team list failing too: the player page shows no Singles average or trend, the games stay', async ({ page }) => {
    const filler = (n: number): unknown => ({ ...(c001Rows()[3] as object), mid: `fill_${n}`, tmid: `${TDID}_lg_0_zfill_AAAA_BBBB`, startTime: 1_700_000_000 + n });
    await serveN01Canned(page, undefined, (operation, q) => {
      if (operation !== 'match/list' || q.get('tdid') !== TDID || q.get('startTime__gte')) return null;
      if (q.get('tmid__regex') !== '_lg_') return { result: -1, error: 'not found' }; // 新しい順のチームの一覧
      const skip = Number(q.get('skip') ?? 0);
      const count = Number(q.get('count'));
      const head = skip === 0 ? c001Rows() : [];
      return list([...head, ...Array.from({ length: count - head.length }, (_, i) => filler(skip + head.length + i))]);
    });
    await watchWithoutTeam(page);
    await page.getByRole('tab', { name: 'スタッツ' }).click();
    await page.getByTestId('stats-tab').getByRole('button', { name: 'A1', exact: true }).click();
    await page.getByTestId('player-card').getByTestId('open-player-page').click();
    const stats = page.getByTestId('player-season-stats');
    await expect(stats).toContainText('Singles 01 平均— (シーズンの全試合を取得できていない');
    await expect(page.getByTestId('player-trend-note')).toContainText('シーズンの全試合を取得できていない');
    await expect(page.getByTestId('player-history').locator('li')).not.toHaveCount(0);
    await expect(page.getByTestId('history-incomplete')).toContainText('履歴は取得範囲の参考値');
  });

  test('a failed read says so and offers a retry, never an empty season', async ({ page }) => {
    await page.route(`${N01_API_BASE_URL}/**`, (route) => route.abort('internetdisconnected'));
    await watchWithoutTeam(page);
    await expect(page.getByRole('alert').first()).toContainText('取得エラー');
    await expect(page.getByRole('button', { name: '再試行' }).first()).toBeVisible();
    await expect(page.getByTestId('match-card')).toHaveCount(0);
  });
});
