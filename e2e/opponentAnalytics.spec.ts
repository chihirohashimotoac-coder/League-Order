import { expect, test, type Page } from '@playwright/test';
import { pinFixtureClock, serveN01 } from './n01Server';
import { serveAnalyticsExtras } from './analyticsServer';
import { serveN01Canned } from './cannedN01';

/**
 * 次戦の相手と、登録不要の分析 (2026-11-30)。フィクスチャの n01 だけを使う。
 */

test.use({ serviceWorkers: 'block' });

const tabBar = (page: Page) => page.getByRole('navigation', { name: 'メインナビゲーション' });

test.describe('次戦の「相手を見る」', () => {
  test('次戦カードの相手は ID (シーズン・相手チーム・カード) で開く', async ({ page }) => {
    await pinFixtureClock(page);
    await serveN01(page);
    await page.goto('/');
    await page.getByRole('button', { name: 'n01から作成' }).click();
    const wizard = page.getByRole('dialog', { name: 'n01から作成' });
    await wizard.getByRole('button', { name: 'ATDO', exact: true }).click();
    await wizard.getByRole('button', { name: /kalavinka/ }).click();
    await wizard.getByRole('button', { name: 'このチームを作成' }).click();
    const card = page.getByTestId('next-match-card');
    await expect(card).toContainText('vs スピンコブラ');
    await card.getByTestId('see-opponent').click();
    await expect(page.getByTestId('watch-page')).toBeVisible();
    // 名前ではなく ID だけがアドレスに入る。
    expect(decodeURIComponent(page.url())).toMatch(/#\/watch\?l=lg_[A-Za-z0-9]+_\d+&t=t_[A-Za-z0-9]+_\d+&e=[A-Za-z0-9_-]+&o=[A-Za-z0-9_-]+$/u);
    expect(decodeURIComponent(page.url())).not.toContain('スピンコブラ');
    // 既存のオーダー作成に戻れる (オーダータブ)。
    await tabBar(page).getByRole('button', { name: 'オーダー', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'オーダー設定' })).toBeVisible();
  });

  test('相手: チームと今季成績 → 出場傾向 (過去の実績) → 当日の公開済みオーダー (別見出し) → 選手ページ', async ({ page }) => {
    await pinFixtureClock(page);
    await serveN01Canned(page);
    await page.goto('/#/watch?l=lg_l3hI_3397&t=t_Test_0001&e=CCCC&o=c003');
    const sheet = page.getByTestId('team-sheet');
    await expect(sheet).toBeVisible();
    await expect(page.getByTestId('team-sheet-versus')).toContainText('次戦の相手');
    await expect(sheet).toContainText('過去の出場傾向 (今季の実績)');
    const planned = page.getByTestId('team-sheet-planned');
    await expect(planned.getByRole('heading', { name: '当日の公開済みオーダー' })).toBeVisible();
    await expect(planned).toContainText('過去の実績で、当日の出場者ではありません');
    // 当日予定は既存の対戦カード (公開条件・判定はそのまま) で見る。
    await planned.getByTestId('open-next-card').click();
    await expect(page.getByTestId('team-sheet')).toHaveCount(0);
    expect(page.url()).toContain('c=0_c003');
    await page.goBack();
    await expect(page.getByTestId('team-sheet')).toBeVisible();
    // 選手 → 選手ページ。戻るとチームの表示。
    await page.getByTestId('player-forms').getByRole('button', { name: 'C1' }).click();
    await expect(page.getByTestId('player-page')).toBeVisible();
    await expect(page.getByTestId('player-page-scope')).toContainText('Corks');
    await page.getByTestId('player-page-back').click();
    await expect(page.getByTestId('team-sheet')).toBeVisible();
  });

  test('相手のチームがシーズンにない (古い次戦情報) ときは、名前で探さずにそう表示する', async ({ page }) => {
    await pinFixtureClock(page);
    await serveN01Canned(page);
    await page.goto('/#/watch?l=lg_l3hI_3397&t=t_Test_0001&e=ZZZZ&o=c003');
    await expect(page.getByTestId('team-missing')).toBeVisible();
  });
});

test.describe('公開リーグの分析 (チーム未登録)', () => {
  test('未登録 → 公開リーグ → チーム → 選手・チーム分析。比較 → 保存 → 再読み込みで復元', async ({ page }) => {
    await pinFixtureClock(page);
    await serveN01(page);
    await serveAnalyticsExtras(page);
    await page.goto('/');
    await page.getByRole('group', { name: 'よく使われるリーグ' }).getByRole('button', { name: 'ATDO' }).click();
    await expect(page.getByTestId('watch-page')).toBeVisible();
    await tabBar(page).getByRole('button', { name: '分析', exact: true }).click();
    const target = page.getByTestId('analytics-target');
    await target.getByRole('group', { name: '分析するリーグ' }).getByRole('button', { name: 'ATDO' }).click();
    await expect(page.getByTestId('analytics-pick-team')).toBeVisible();
    const select = page.getByTestId('analytics-team-select');
    await expect(select).toBeEnabled();
    await select.selectOption({ label: 'kalavinka' });
    await expect(page.getByTestId('analytics-target-summary')).toContainText('kalavinka');
    const roster = page.locator('.analytics-roster');
    await expect(roster.getByRole('button').first()).toBeEnabled({ timeout: 30_000 });
    await expect(page.getByTestId('season-roster-note')).toContainText('kalavinka');
    // 比較: 1 人追加して保存。
    const compare = page.getByRole('combobox', { name: /比較する選手を追加/ });
    const option = await compare.locator('option').nth(1).textContent();
    await compare.selectOption({ index: 1 });
    await expect(page.getByTestId('compare-table')).toContainText(option ?? '');
    await page.getByTestId('save-compare').click();
    await expect(page.getByTestId('save-compare-status')).toContainText('保存済み');
    await page.reload();
    await tabBar(page).getByRole('button', { name: '分析', exact: true }).click();
    await expect(page.getByTestId('analytics-target-summary')).toContainText('kalavinka');
    await expect(page.getByTestId('compare-table')).toContainText(option ?? '', { timeout: 30_000 });
    await expect(page.getByTestId('save-compare-status')).toContainText('保存済み');
    // チーム分析も同じ対象で開ける。
    await page.getByRole('radio', { name: 'チーム' }).or(page.getByRole('button', { name: 'チーム', exact: true })).first().click();
    await expect(page.getByTestId('analytics-page')).toContainText('kalavinka');
    const width = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(width).toBeLessThanOrEqual(1);
  });
});
