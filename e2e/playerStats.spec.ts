import { expect, test, type Page } from '@playwright/test';
import { pinFixtureClock } from './n01Server';
import { serveN01Canned } from './cannedN01';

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

/** 同じ名前 (A1) の別所属の選手 x1 (Corks) を、選手成績と名簿に差し込む。 */
const sameName = (operation: string): unknown => {
  if (operation === 'tournament/stats') return { result: 0, stats: { a1: { tpid: 'AAAA', score: 3006, darts: 120, f9Score: 900, f9Darts: 36, leg: 10, winLeg: 7, ton80: 2, highOut: 120, best: 15 }, b1: { tpid: 'BBBB', score: 2400, darts: 120, leg: 10, winLeg: 3 }, x1: { tpid: 'CCCC', score: 1800, darts: 120, leg: 4, winLeg: 1 } } };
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
    await expect(page.getByTestId('player-page-scope')).toContainText('Test League 1st');
    await expect(page.getByTestId('same-name')).toContainText('Corks');
    const stats = page.getByTestId('player-season-stats');
    await expect(stats).toContainText('75.15');
    await expect(stats).toContainText('(120 本)');
    await expect(stats).toContainText('7/10 Leg');
    // 直近: 本人の出場した終了ゲームのうち最新 (c001 のシングルス1)。進行中の c003 ダブルスは数えない。
    await expect(page.getByTestId('player-latest')).toContainText('vs Bulls');
    await expect(page.getByTestId('player-latest')).toContainText('シングルス');
    await expect(page.getByTestId('latest-state')).toContainText('新しい順に確認した最新');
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
    const fresh = await browser.newContext({ serviceWorkers: 'block' });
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
          const get = store.getAll();
          get.onsuccess = () => {
            const row = (get.result as Record<string, unknown>[])[0] ?? { id: 'app' };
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
