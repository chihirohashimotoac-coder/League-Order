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
