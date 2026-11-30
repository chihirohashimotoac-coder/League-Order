import { expect, test, type Page } from '@playwright/test';
import { tab } from '../e2e/nav';

/**
 * レビュー用プレビュー (`PREVIEW_DEMO_N01=1`、架空の模擬データ) で、2026-11-30 の 3 つの流れを確かめる:
 * 未登録から選手の成績・同名候補、公開リーグの分析と比較条件の保存、次戦の相手。
 * 模擬データはプレビューにしかない (本番のビルドには入らない) ので、それ以外のビルドでは飛ばす。
 */

const DEMO = process.env.PREVIEW_DEMO_N01 === '1';

async function open(page: Page): Promise<void> {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/index.html');
}

test.describe('preview (demo n01): 選手の成績・相手・分析', () => {
  test.skip(!DEMO, 'PREVIEW_DEMO_N01=1 のプレビューだけ');

  test('未登録 → 選手の成績 (2 タップ) → 同じ名前の 2 人 → 選手ページで別所属の候補', async ({ page }) => {
    await open(page);
    await page.getByTestId('start-stats-open').click();
    await page.getByRole('group', { name: '成績を見るリーグ' }).getByRole('button', { name: 'ATDO' }).click();
    const stats = page.getByTestId('stats-tab');
    await stats.getByRole('searchbox').fill('橋本');
    const rows = stats.getByRole('row').filter({ hasText: '橋本 千尋' });
    await expect(rows).toHaveCount(2);
    await rows.filter({ hasText: 'kalavinka' }).getByRole('button', { name: '橋本 千尋' }).click();
    await page.getByTestId('open-player-page').click();
    await expect(page.getByTestId('player-page-scope')).toContainText('kalavinka');
    await expect(page.getByTestId('same-name')).toContainText('スピンコブラ');
    await expect(page.getByTestId('player-latest')).toBeVisible();
    await expect(page.getByTestId('player-history').getByTestId('player-appearance').first()).toBeVisible();
  });

  test('未登録 → 分析 → 公開リーグ・チーム → 比較を保存 → 再読み込みで復元', async ({ page }) => {
    await open(page);
    await page.getByRole('group', { name: 'よく使われるリーグ' }).getByRole('button', { name: 'ATDO' }).click();
    await tab(page, '分析').click();
    await page.getByTestId('analytics-target').getByRole('group', { name: '分析するリーグ' }).getByRole('button', { name: 'ATDO' }).click();
    await page.getByTestId('analytics-team-select').selectOption({ label: 'kalavinka' });
    const compare = page.getByRole('combobox', { name: /比較する選手を追加/ });
    await expect(compare.locator('option').nth(1)).toBeAttached({ timeout: 30_000 });
    const name = (await compare.locator('option').nth(1).textContent()) ?? '';
    await compare.selectOption({ index: 1 });
    await page.getByTestId('save-compare').click();
    await page.reload();
    await tab(page, '分析').click();
    await expect(page.getByTestId('compare-table')).toContainText(name, { timeout: 30_000 });
  });

  test('登録チーム → 次戦カードの「相手を見る」→ 相手チーム → 当日の公開済みオーダーの見出し', async ({ page }) => {
    await open(page);
    await page.getByRole('button', { name: 'n01から作成' }).click();
    const wizard = page.getByRole('dialog', { name: 'n01から作成' });
    await wizard.getByRole('button', { name: 'ATDO', exact: true }).click();
    await wizard.getByRole('button', { name: /kalavinka/ }).click();
    await wizard.getByRole('button', { name: 'このチームを作成' }).click();
    await page.getByTestId('see-opponent').click();
    await expect(page.getByTestId('team-sheet-versus')).toContainText('次戦の相手');
    await expect(page.getByTestId('team-sheet-planned')).toContainText('当日の公開済みオーダー');
  });
});
