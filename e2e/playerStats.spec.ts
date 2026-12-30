import { expect, test, type Page } from '@playwright/test';
import { pinFixtureClock } from './n01Server';
import { whatsNewSeenState } from './whatsNewSeen';
import { c001Rows, serveN01Canned, today } from './cannedN01';
import { TDID, gameRow, list, side, tournamentDoc } from '../src/features/matches/testFixtures';

/**
 * 選手の成績を見る (2026-11-30): チーム未登録の初回から、既知リーグの選手検索まで 2 タップ。
 * スタッツはアドレスにタブが入り、再読み込み・戻るでもスタッツのまま。フィクスチャの n01 だけを使う。
 */

test.use({ serviceWorkers: 'block' });

const tabBar = (page: Page) => page.getByRole('navigation', { name: 'メインナビゲーション' });

async function openStatsFromStart(page: Page): Promise<void> {
  await pinFixtureClock(page);
  await serveN01Canned(page);
  await page.goto('/');
  // 1 タップ目: いちばん上の「選手の成績を見る」。2 タップ目: 既知のリーグ。
  await page.getByTestId('start-stats-open').click();
  await page.getByRole('group', { name: '成績を見るリーグ' }).getByRole('button', { name: 'ATDO' }).click();
  await expect(page.getByTestId('stats-tab')).toBeVisible();
}

test.describe('初回: 選手の成績を見る', () => {
  test('2 タップで選手名を入力でき、再読み込み・シーズン切り替えでもスタッツのまま', async ({ page }) => {
    await openStatsFromStart(page);
    const search = page.getByTestId('stats-tab').getByRole('searchbox').or(page.getByTestId('stats-tab').getByRole('textbox')).first();
    await expect(search).toBeEditable();
    await expect(page.getByRole('tab', { name: 'スタッツ' })).toHaveAttribute('aria-selected', 'true');
    expect(page.url()).toContain('v=stats');
    await page.reload();
    await expect(page.getByTestId('stats-tab')).toBeVisible();
    await expect(page.getByRole('tab', { name: 'スタッツ' })).toHaveAttribute('aria-selected', 'true');
    // 別のタブにしてから再読み込みすると、そのタブ。
    await page.getByRole('tab', { name: '順位' }).click();
    expect(page.url()).toContain('v=standings');
    await page.reload();
    await expect(page.getByRole('tab', { name: '順位' })).toHaveAttribute('aria-selected', 'true');
  });

  test('未登録の「観戦でスタッツを見る」は、選んでいるリーグのスタッツに着地する (日程・結果ではない)', async ({ page }) => {
    await pinFixtureClock(page);
    await serveN01Canned(page);
    await page.goto('/');
    await page.getByRole('group', { name: 'よく使われるリーグ' }).getByRole('button', { name: 'ATDO' }).click();
    await expect(page.getByTestId('watch-page')).toBeVisible();
    await tabBar(page).getByRole('button', { name: '分析', exact: true }).click();
    await page.getByRole('button', { name: '観戦でスタッツを見る' }).click();
    await expect(page.getByTestId('stats-tab')).toBeVisible();
    await expect(page.getByRole('tab', { name: 'スタッツ' })).toHaveAttribute('aria-selected', 'true');
    await page.reload();
    await expect(page.getByTestId('stats-tab')).toBeVisible();
    // 戻る: アプリが積んだリンクの 1 件だけ戻り、アプリからは出ない。
    await page.goBack();
    await expect(page.getByTestId('watch-page')).toBeVisible();
  });
});

/**
 * 通常のリーグ戦の名前 (固定データの「Test …」は分析の対象外) と、同じ名前 (A1) の別所属の選手 x1 (Corks) を差し込む。
 */
const SEASON_TITLE = 'Spring League 1st';
const sameName = (operation: string, q?: URLSearchParams): unknown => {
  if (operation === 'league/tournament/list') return { result: 0, league: { lgid: 'lg_l3hI_3397', title: 'ATDO' }, list: [{ tdid: TDID, title: SEASON_TITLE, status: 30, t_date: 1_800_000_000, createTime: 1_790_000_000 }] };
  if (operation === 'tournament/get' && q?.get('tdid') === TDID) return tournamentDoc({ '0_c001': { AAAA: { BBBB: { r: 3, a: 55.5 } }, BBBB: { AAAA: { r: 2, a: 50.1 } } } }, { title: SEASON_TITLE });
  if (operation === 'tournament/stats' && (q?.get('kind') ?? 'player_stats_list') === 'player_stats_list') return { result: 0, stats: { a1: { tpid: 'AAAA', score: 3006, darts: 120, f9Score: 900, f9Darts: 36, leg: 10, winLeg: 7, ton80: 2, highOut: 120, best: 15 }, b1: { tpid: 'BBBB', score: 2400, darts: 120, leg: 10, winLeg: 3 }, x1: { tpid: 'CCCC', score: 1800, darts: 120, leg: 4, winLeg: 1 } } };
  if (operation === 'team/player/list') return { result: 0, list: [{ tpid: 'AAAA', oid: 'a1', oname: 'A1' }, { tpid: 'BBBB', oid: 'b1', oname: 'B1' }, { tpid: 'CCCC', oid: 'x1', oname: 'A1' }] };
  return null;
};

async function openA1Page(page: Page): Promise<void> {
  await pinFixtureClock(page);
  await serveN01Canned(page, undefined, sameName);
  await page.goto('/');
  await page.getByTestId('start-stats-open').click();
  await page.getByRole('group', { name: '成績を見るリーグ' }).getByRole('button', { name: 'ATDO' }).click();
  await page.getByTestId('stats-tab').getByRole('searchbox').fill('A1');
  // 同じ名前が 2 人: 所属で見分けて、Arrows の A1 を開く。
  await page.getByTestId('stats-tab').getByRole('row').filter({ hasText: 'Arrows' }).getByRole('button', { name: 'A1', exact: true }).click();
  await page.getByTestId('open-player-page').click();
  await expect(page.getByTestId('player-page')).toBeVisible();
}

test.describe('選手ページ', () => {
  test('選手情報・今季の成績・直近の出場・履歴。同名の別所属は候補として出し、試合へ移動して戻れる', async ({ page }) => {
    await openA1Page(page);
    const player = page.getByTestId('player-page');
    await expect(player.getByRole('heading', { name: 'A1' })).toBeVisible();
    await expect(page.getByTestId('player-page-scope')).toContainText('Arrows');
    await expect(page.getByTestId('player-page-scope')).toContainText(SEASON_TITLE);
    await expect(page.getByTestId('same-name')).toContainText('Corks');
    const stats = page.getByTestId('player-season-stats');
    await expect(stats).toContainText('75.15');
    await expect(stats).toContainText('(120 本)');
    // Cricket の枠を含む季: Leg は 01 のゲームから数え直す (公式の 7/10 は Cricket を含むので出さない)。
    await expect(stats).toContainText('85.7%');
    await expect(stats).toContainText('6/7 Leg');
    await expect(stats).toContainText('01 のゲーム記録から数え直し');
    await expect(stats).not.toContainText('7/10');
    // 直近: 本人の出場した終了ゲームのうち最新 (c001 のシングルス1)。進行中の c003 ダブルスは数えない。
    await expect(page.getByTestId('player-latest')).toContainText('vs Bulls');
    await expect(page.getByTestId('player-latest')).toContainText('シングルス');
    await expect(page.getByTestId('latest-state')).toContainText('新しい順に確認した最新');
    // 取得範囲に問題がない: 今季全体として表示 (参考値の注記なし)。
    await expect(page.getByTestId('history-incomplete')).toHaveCount(0);
    await expect(page.getByTestId('player-history').getByTestId('player-appearance')).toHaveCount(4);
    await expect(page.getByTestId('player-history')).toContainText('個人成績なし');
    // 履歴から目的のゲームを開き、戻ると選手ページ。
    await page.getByTestId('player-history').getByTestId('player-appearance').filter({ hasText: 'シングルス' }).click();
    await expect(page.getByTestId('player-page')).toHaveCount(0);
    expect(page.url()).toContain('m=c001_sg01');
    await page.goBack();
    await expect(page.getByTestId('player-page')).toBeVisible();
    // 同名の別所属の候補へ。
    await page.getByTestId('same-name').getByRole('button', { name: 'Corks' }).click();
    await expect(page.getByTestId('player-page-scope')).toContainText('Corks');
    const width = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(width).toBeLessThanOrEqual(1);
  });

  test('共有リンクは新しいブラウザ (チーム未登録・保存なし) でも同じ選手ページを開き、再読み込み・戻るでも保つ', async ({ page, browser }) => {
    await openA1Page(page);
    const url = page.url();
    expect(url).toMatch(/#\/watch\?l=lg_l3hI_3397&t=t_Test_0001&p=a1&e=AAAA$/u);
    const fresh = await browser.newContext({ serviceWorkers: 'block', storageState: whatsNewSeenState(test.info().project.use.baseURL!) });
    const other = await fresh.newPage();
    await pinFixtureClock(other);
    await serveN01Canned(other, undefined, sameName);
    await other.goto(url);
    await expect(other.getByTestId('player-page')).toBeVisible();
    await expect(other.getByTestId('player-page-scope')).toContainText('Arrows');
    await other.reload();
    await expect(other.getByTestId('player-page')).toBeVisible();
    // 直接開いたページの「戻る」は、アプリを出ずにスタッツへ。
    await other.getByTestId('player-page-back').click();
    await expect(other.getByTestId('stats-tab')).toBeVisible();
    // 見つからない選手: 検索へ戻れる。
    await other.goto(url.replace('p=a1', 'p=zz9'));
    await expect(other.getByTestId('player-missing')).toBeVisible();
    await other.getByRole('button', { name: '選手名で検索する' }).click();
    await expect(other.getByTestId('stats-tab')).toBeVisible();
    await fresh.close();
  });

  test('自分として保存 → ホームの「自分の成績」から 1 タップ、解除・再選択。注目選手の追加・解除', async ({ page }) => {
    await openA1Page(page);
    await page.getByTestId('save-me').click();
    await expect(page.getByTestId('unsave-me')).toBeVisible();
    await page.getByRole('button', { name: '注目選手に追加' }).click();
    await expect(page.getByRole('button', { name: '注目選手から外す' })).toBeVisible();
    // 表示は保存より先に変わる。保存先に入ってから読み込み直す。
    await expect.poll(() => storedFollowed(page)).toEqual(['A1']);
    await page.reload();
    await expect(page.getByTestId('unsave-me')).toBeVisible();
    await tabBar(page).getByRole('button', { name: 'ホーム', exact: true }).click();
    await expect(page.getByTestId('viewer-home')).toContainText('A1');
    await page.getByTestId('open-my-stats').click();
    await expect(page.getByTestId('player-page')).toBeVisible();
    // 別の選手 (同名の Corks) に変更 → 解除。
    await page.getByTestId('same-name').getByRole('button', { name: 'Corks' }).click();
    // 注目選手は名前で照合するので、同名の別所属は「別人かもしれない」と出し、自動で紐付け直さない。
    await expect(page.getByTestId('follow-ambiguous')).toBeVisible();
    await page.getByTestId('save-me').click();
    await expect(page.getByText('この端末の「自分の成績」に保存しています。')).toBeVisible();
    await page.getByTestId('unsave-me').click();
    await expect(page.getByTestId('save-me')).toHaveText('自分として保存');
  });

  test('古い保存データ (名前だけの注目選手) も読み込め、同じ所属なら注目中として外せる', async ({ page }) => {
    await pinFixtureClock(page);
    await serveN01Canned(page, undefined, sameName);
    await page.goto('/');
    await page.evaluate(async () => {
      // 旧形式: { name, team } だけ。設定の保存先 (IndexedDB) に直接書く。
      const open = indexedDB.open('darts-league-order');
      await new Promise<void>((resolve, reject) => {
        open.onsuccess = () => {
          const db = open.result;
          const tx = db.transaction('settings', 'readwrite');
          const store = tx.objectStore('settings');
          // settings には設定の行 (`app`) のほかに、データの世代の行もある。
          const get = store.get('app');
          get.onsuccess = () => {
            const row = (get.result as Record<string, unknown> | undefined) ?? { id: 'app' };
            store.put({ ...row, followed: [{ name: 'A1', team: 'Arrows' }], watch: { kind: 'league', id: 'lg_l3hI_3397', title: 'ATDO' } });
          };
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error);
        };
        open.onerror = () => reject(open.error);
      });
    });
    await page.goto('/#/watch?l=lg_l3hI_3397&t=t_Test_0001&p=a1&e=AAAA');
    await page.reload();
    await expect(page.getByTestId('player-page')).toBeVisible();
    await expect(page.getByRole('button', { name: '注目選手から外す' })).toBeVisible();
    await page.getByRole('button', { name: '注目選手から外す' }).click();
    await expect(page.getByRole('button', { name: '注目選手に追加' })).toBeVisible();
  });
});

/** 保存先 (IndexedDB) の設定に入っている注目選手の名前。 */
const storedFollowed = (page: Page): Promise<string[]> =>
  page.evaluate(
    () =>
      new Promise<string[]>((resolve, reject) => {
        const open = indexedDB.open('darts-league-order');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const get = open.result.transaction('settings').objectStore('settings').get('app');
          get.onerror = () => reject(get.error);
          get.onsuccess = () => {
            open.result.close();
            resolve(((get.result as { followed?: { name: string }[] } | undefined)?.followed ?? []).map((entry) => entry.name));
          };
        };
      }),
  );

/** 試合一覧のうち、観戦の古い順の一覧 (`fields` 付き・昇順) と、分析のゲーム一覧 (`fields` なし) を見分ける。 */
const isOldestList = (operation: string, q?: URLSearchParams): boolean => operation === 'match/list' && q?.get('tmid__regex') === '_lg_' && q.get('order') === 'asc' && !!q.get('fields');
const isAnalyticsGames = (operation: string, q?: URLSearchParams): boolean => operation === 'match/list' && q?.get('tmid__regex') === '_lg_' && !q.get('fields');
const FAILED = { result: -51, error: 'temporarily unavailable' };
const PLAYER_URL = `/#/watch?l=lg_l3hI_3397&t=${TDID}&p=a1&e=AAAA`;

test.describe('独立検証 (2026-11-30) の回帰', () => {
  test('1. 01 Leg 勝率: 01 のゲーム記録を読めないときは「—」。Cricket を含む公式の Leg を 01 として出さない', async ({ page }) => {
    await pinFixtureClock(page);
    await serveN01Canned(page, undefined, (operation, q) => (isAnalyticsGames(operation, q) ? FAILED : sameName(operation, q)));
    await page.goto(PLAYER_URL);
    const stats = page.getByTestId('player-season-stats');
    await expect(stats).toContainText('75.15');
    const leg = stats.locator('div').filter({ hasText: '01 Leg 勝率' });
    await expect(leg).toContainText('—', { timeout: 30_000 });
    await expect(leg).toContainText('確定できません');
    await expect(stats).not.toContainText('7/10');
    await expect(stats).not.toContainText('70.0%');
  });

  test('2. 何も設定のないブラウザで共有リンクから自分として保存 → ホーム・トップ URL の「自分の成績」から同じ選手ページ', async ({ page }) => {
    await pinFixtureClock(page);
    await serveN01Canned(page, undefined, sameName);
    await page.goto(PLAYER_URL);
    await page.getByTestId('save-me').click();
    await expect(page.getByTestId('unsave-me')).toBeVisible();
    await tabBar(page).getByRole('button', { name: 'ホーム', exact: true }).click();
    await page.getByTestId('open-my-stats').click();
    await expect(page.getByTestId('player-page-scope')).toContainText('Arrows');
    // 次回: トップ URL を開き直す。
    await page.goto('/');
    await page.reload();
    await expect(page.getByTestId('viewer-home')).toBeVisible();
    await page.getByTestId('open-my-stats').click();
    await expect(page.getByTestId('player-page')).toBeVisible();
    const link = new URL(page.url()).hash;
    expect(link).toContain('p=a1');
    expect(link).toContain('e=AAAA');
    expect(link).toContain(`t=${TDID}`);
  });

  test('3. 古い順の試合一覧が失敗しても、2 タップで選手名を入力でき、公式スタッツと選手ページの基本情報を見られる', async ({ page }) => {
    await pinFixtureClock(page);
    await serveN01Canned(page, undefined, (operation, q) => (isOldestList(operation, q) ? FAILED : sameName(operation, q)));
    await page.goto('/');
    await page.getByTestId('start-stats-open').click();
    await page.getByRole('group', { name: '成績を見るリーグ' }).getByRole('button', { name: 'ATDO' }).click();
    const search = page.getByTestId('stats-tab').getByRole('searchbox');
    await expect(search).toBeEditable();
    await search.fill('A1');
    await page.getByTestId('stats-tab').getByRole('row').filter({ hasText: 'Arrows' }).getByRole('button', { name: 'A1', exact: true }).click();
    await expect(page.getByTestId('player-card-games-note')).toContainText('試合一覧を取得できませんでした');
    await page.getByTestId('open-player-page').click();
    await expect(page.getByTestId('player-season-stats')).toContainText('75.15');
    // 試合一覧のエラーは、それを使う箇所 (日程・結果のタブ) に出す。
    await page.getByTestId('player-page-back').click();
    await page.getByRole('tab', { name: '試合・結果' }).click();
    await expect(page.getByRole('alert')).toContainText('試合一覧');
  });

  test('3. 古い順の試合一覧が返らない (遅延) 間も、選手名を入力して公式スタッツを開ける', async ({ page }) => {
    await pinFixtureClock(page);
    await serveN01Canned(page, undefined, sameName);
    // 後から登録した route が先に照会される: 古い順の一覧だけ、応答を返さない。
    await page.route((url) => url.pathname.endsWith('/match/list') && url.searchParams.get('order') === 'asc' && !!url.searchParams.get('fields') && url.searchParams.get('tmid__regex') === '_lg_', () => undefined);
    await page.goto('/');
    await page.getByTestId('start-stats-open').click();
    await page.getByRole('group', { name: '成績を見るリーグ' }).getByRole('button', { name: 'ATDO' }).click();
    await expect(page.getByTestId('stats-tab').getByRole('searchbox')).toBeEditable();
    await expect(page.getByTestId('stats-tab').getByRole('button', { name: 'B1', exact: true })).toBeVisible();
  });

  test('4. 新旧両方の一覧に読めない行があれば、Singles 01 平均と履歴を取得範囲の参考値と出す', async ({ page }) => {
    await pinFixtureClock(page);
    const broken = { mid: 'broken_row', tdid: TDID, tmid: `${TDID}_lg_0_c009_AAAA_BBBB`, statsData: 'x' };
    await serveN01Canned(page, undefined, (operation, q) => (operation === 'match/list' && q?.get('fields') && q.get('tmid__regex') && !q.get('startTime__gte') ? list([...c001Rows(), ...today(), broken]) : sameName(operation, q)));
    await page.goto(PLAYER_URL);
    await expect(page.getByTestId('history-incomplete')).toContainText('取得範囲の参考値');
    await expect(page.getByTestId('history-incomplete')).toContainText('読めない行');
    await expect(page.getByTestId('player-season-stats')).toContainText('取得範囲の参考値');
  });
});

test.describe('選手ページの公式値: 分析の集計を使えない季 (Codex 監査、2026-11-30)', () => {
  test('分析の対象外の季 (固定データの「Test …」) でも、取得済みの公式の選手値を出す (Cricket を含むので Leg は「—」)', async ({ page }) => {
    await pinFixtureClock(page);
    await serveN01Canned(page);
    await page.goto(PLAYER_URL);
    const stats = page.getByTestId('player-season-stats');
    await expect(stats).toContainText('75.15');
    await expect(stats.locator('div').filter({ hasText: '01 Leg 勝率' })).toContainText('—');
    await expect(stats).not.toContainText('7/10');
    await expect(page.getByTestId('player-figures-reason')).toContainText('n01 公式の選手スタッツから');
  });

  test('チーム集計 (stats_list) だけが失敗しても、公式の選手値は出す', async ({ page }) => {
    await pinFixtureClock(page);
    await serveN01Canned(page, undefined, (operation, q) => (operation === 'tournament/stats' && q?.get('kind') === 'stats_list' ? FAILED : sameName(operation, q)));
    await page.goto(PLAYER_URL);
    await expect(page.getByTestId('player-season-stats')).toContainText('75.15');
    await expect(page.getByTestId('player-season-stats')).not.toContainText('7/10');
  });
});

test('照合できない行 (投順が名前だけ): 実際の行から数え、直近と履歴を確定と言わない (Codex 監査 2 回目)', async ({ page }) => {
  await pinFixtureClock(page);
  // 本人の所属 (AAAA) 側の投順が名前だけ (oid なし) の終了ゲームが、本人の最新の出場より新しい。
  const nameOnly = gameRow('c010', 'AAAA', 'BBBB', 'sg02', [{ name: 'AAAA', tpid: 'AAAA', order: [{ oname: 'A1' }], winLegs: 2, winSets: 0, allScore: 1002, allDarts: 45 }, side('BBBB', [['b1', 'B1']], 0, 700, 42)], { start: 1_800_000_950, mid: 'name_only' });
  await serveN01Canned(page, undefined, (operation, q) => (operation === 'match/list' && q?.get('fields') && q.get('tmid__regex') && !q.get('startTime__gte') ? list([...c001Rows(), ...today(), nameOnly]) : sameName(operation, q)));
  await page.goto(PLAYER_URL);
  await expect(page.getByTestId('latest-state')).toContainText('確かめられない終了ゲームが 1 件');
  await expect(page.getByTestId('history-incomplete')).toContainText('投順の記録がなく');
  await expect(page.getByTestId('player-season-stats')).toContainText('取得範囲の参考値');
});

test.describe('01 Leg 勝率: 本人の所属側に選手 ID のない投順 (PR #70 の独立検証、2026-11-30)', () => {
  // A1 の所属 (AAAA) 側の投順が名前と opid だけで oid がない、01 の終了ゲーム。観戦用・分析用の試合一覧の両方に返す。
  const unresolved = gameRow('c002', 'AAAA', 'BBBB', 'sg01', [{ name: 'AAAA', tpid: 'AAAA', order: [{ opid: 'unresolved', oname: 'A1' }], winLegs: 2, winSets: 0, allScore: 1002, allDarts: 45, allMarks: 0 }, side('BBBB', [['b1', 'B1']], 0, 700, 42)], { start: 1_800_000_600 });
  const withUnresolved = (operation: string, q: URLSearchParams): unknown => {
    if (operation === 'match/list' && !q.get('startTime__gte') && !q.get('mid') && q.get('tdid') !== 't_Tour_0001') return list([...c001Rows(), unresolved, ...today()]);
    return sameName(operation, q);
  };

  test('数え直した 85.7% (6/7 Leg) を出さず「—」「確定できません」と理由を出す', async ({ page }) => {
    await pinFixtureClock(page);
    await serveN01Canned(page, undefined, withUnresolved);
    await page.goto('/');
    await page.getByTestId('start-stats-open').click();
    await page.getByRole('group', { name: '成績を見るリーグ' }).getByRole('button', { name: 'ATDO' }).click();
    await page.getByTestId('stats-tab').getByRole('searchbox').fill('A1');
    await page.getByTestId('stats-tab').getByRole('row').filter({ hasText: 'Arrows' }).getByRole('button', { name: 'A1', exact: true }).click();
    await page.getByTestId('open-player-page').click();
    const stats = page.getByTestId('player-season-stats');
    const leg = stats.locator('div').filter({ hasText: '01 Leg 勝率' });
    await expect(leg).toContainText('投順の選手 ID が欠けていて、出場を確認できない', { timeout: 30_000 });
    await expect(leg).toContainText('—');
    await expect(leg).toContainText('確定できません');
    await expect(leg).not.toContainText('%');
    await expect(leg).not.toContainText('Leg)');
    await expect(stats).not.toContainText('85.7%');
    await expect(stats).not.toContainText('6/7 Leg');
    // 3DA は範囲外 (公式値のまま)。履歴は本人を照合できない行を示す。
    await expect(stats).toContainText('75.15');
    await expect(page.getByTestId('history-incomplete')).toBeVisible();
  });
});
