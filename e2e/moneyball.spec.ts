import { expect, test } from '@playwright/test';
import { serveNight } from './liveNight';

/** ATDO の観戦は「裏ランキング」が増えて 5 タブになる。狭いスマホでもラベルが「…」に欠けないこと。 */
test.use({ serviceWorkers: 'block' });

test('観戦の 5 タブは 360px / 320px でも全文表示される', async ({ page }) => {
  await serveNight(page);
  await page.goto('/');
  await page.getByRole('group', { name: 'よく使われるリーグ' }).getByRole('button', { name: 'ATDO' }).click();
  const tabs = page.getByRole('tab');
  await expect(tabs).toHaveText(['ライブ', '試合・結果', '順位', 'スタッツ', '裏ランキング']);
  for (const width of [360, 320]) {
    await page.setViewportSize({ width, height: 780 });
    const cut = await tabs.evaluateAll((els) => els.filter((el) => el.scrollWidth > el.clientWidth).map((el) => el.textContent));
    expect(cut, `${width}px`).toEqual([]);
  }
});
