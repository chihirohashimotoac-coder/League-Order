import { expect, test } from '@playwright/test';
import { tournamentDoc } from '../src/features/matches/testFixtures';
import { serveNight } from './liveNight';

/** ATDO の観戦: タブは 4 つのまま、スタッツの最上部で「公式スタッツ｜Elo+」を切り替える。 */
test.use({ serviceWorkers: 'block' });

test('観戦のタブは 4 つのまま、スタッツで Elo+ に切り替えられる (360px / 320px)', async ({ page }) => {
  await serveNight(page);
  // Elo+ はシーズン本体のリーグ ID が開いているリーグと同じときだけ出る (liveNight の合成シーズンは別の ID)。
  await page.route(/\/api\/v1\/tournament\/get\?/u, (route) =>
    route.fulfill({ contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(tournamentDoc({}, { lgid: 'lg_l3hI_3397' })) }),
  );
  await page.goto('/');
  await page.getByRole('group', { name: 'よく使われるリーグ' }).getByRole('button', { name: 'ATDO' }).click();
  const tabs = page.getByRole('tab');
  await expect(tabs).toHaveText(['ライブ', '試合・結果', '順位', 'スタッツ']);
  await page.getByRole('tab', { name: 'スタッツ' }).click();
  const kinds = page.getByRole('group', { name: 'スタッツの種類' });
  await kinds.getByRole('button', { name: 'Elo+' }).click();
  await expect(page.getByTestId('moneyball-stats')).toBeVisible();
  await expect(page.getByTestId('stats-tab')).toHaveCount(0);
  for (const width of [360, 320]) {
    await page.setViewportSize({ width, height: 780 });
    const cut = await tabs.or(kinds.getByRole('button')).evaluateAll((els) => els.filter((el) => el.scrollWidth > el.clientWidth).map((el) => el.textContent));
    expect(cut, `${width}px`).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), `${width}px`).toBeLessThanOrEqual(0);
  }
});
