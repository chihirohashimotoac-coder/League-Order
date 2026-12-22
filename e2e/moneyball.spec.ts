import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { c001Rows, list, tournamentDoc } from '../src/features/matches/testFixtures';
import { serveNight } from './liveNight';

/** ATDO の観戦: タブは 4 つのまま、スタッツの最上部で「公式スタッツ｜Elo+」を切り替える。 */
test.use({ serviceWorkers: 'block' });

/** 2 つ目のディビジョンの試合: c001 と同じ中身で、ID・チーム・選手を別にする。 */
const secondDivision = (): unknown[] =>
  c001Rows().map((row) => JSON.parse(JSON.stringify(row).replaceAll('_lg_0_c001_', '_lg_1_c101_').replace(/"(AAAA|BBBB)"/gu, (_, t: string) => (t === 'AAAA' ? '"CCCC"' : '"DDDD"')).replace(/"oid":"/gu, '"oid":"z').replace(/"mid":"/gu, '"mid":"z')));

async function openElo(page: Page, extra: Record<string, unknown>, rows: unknown[]): Promise<void> {
  await serveNight(page);
  // Elo+ はシーズン本体のリーグ ID が開いているリーグと同じときだけ出る (liveNight の合成シーズンは別の ID)。
  const json = (body: unknown) => ({ contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(body) });
  await page.route(/\/api\/v1\/tournament\/get\?/u, (route) => route.fulfill(json(tournamentDoc({}, { lgid: 'lg_l3hI_3397', ...extra }))));
  await page.route(/\/api\/v1\/match\/list\?.*_lg_/u, (route) => route.fulfill(json(list(rows))));
  await page.goto('/');
  await page.getByRole('group', { name: 'よく使われるリーグ' }).getByRole('button', { name: 'ATDO' }).click();
  await expect(page.getByRole('tab')).toHaveText(['ライブ', '試合・結果', '順位', 'スタッツ']);
  await page.getByRole('tab', { name: 'スタッツ' }).click();
  await page.getByRole('group', { name: 'スタッツの種類' }).getByRole('button', { name: 'Elo+' }).click();
  await expect(page.getByTestId('moneyball-stats')).toBeVisible();
  await expect(page.getByTestId('stats-tab')).toHaveCount(0);
  await page.getByRole('checkbox', { name: /全選手を表示/u }).check();
}

async function fitsAndPassesAxe(page: Page): Promise<void> {
  const controls = page.getByRole('tab').or(page.getByRole('group', { name: 'スタッツの種類' }).getByRole('button'));
  for (const width of [360, 320]) {
    await page.setViewportSize({ width, height: 780 });
    const cut = await controls.evaluateAll((els) => els.filter((el) => el.scrollWidth > el.clientWidth).map((el) => el.textContent));
    expect(cut, `${width}px`).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), `${width}px`).toBeLessThanOrEqual(0);
  }
  const { violations } = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  expect(violations).toEqual([]);
}

test('ディビジョンが 2 つ: 絞り込むとそのディビジョン内の順位になる (360px / 320px)', async ({ page }) => {
  await openElo(page, { lg_title: ['Aディビジョン', 'Bディビジョン'], lg_table: [['AAAA', 'BBBB'], ['CCCC', 'DDDD']] }, [...c001Rows(), ...secondDivision()]);
  const rows = page.getByTestId('moneyball-row');
  await expect(rows).toHaveCount(16);
  await expect(rows.first()).toContainText('ディビジョン');
  await page.getByRole('combobox', { name: 'ディビジョン' }).selectOption({ label: 'Bディビジョン' });
  await expect(rows).toHaveCount(8);
  await expect(rows.first().locator('.moneyball-rank')).toHaveText('1');
  await expect(rows.first()).not.toContainText('ディビジョン');
  await fitsAndPassesAxe(page);
});

test('すべてのディビジョンでチームを選んでも、順位は所属ディビジョン内の順位', async ({ page }) => {
  await openElo(page, { lg_title: ['Aディビジョン', 'Bディビジョン'], lg_table: [['AAAA', 'BBBB'], ['CCCC', 'DDDD']] }, [...c001Rows(), ...secondDivision()]);
  const ranks = page.getByTestId('moneyball-row').locator('.moneyball-rank');
  const division = page.getByRole('combobox', { name: 'ディビジョン' });
  const team = page.getByRole('combobox', { name: 'チーム' });
  await division.selectOption({ label: 'Bディビジョン' });
  await team.selectOption({ index: 1 });
  const inDivision = await ranks.allTextContents();
  await team.selectOption({ index: 0 });
  await division.selectOption({ index: 0 });
  // 「すべて」のままチーム (2 つ目のディビジョンの 1 チーム目) を選ぶ。
  await team.selectOption({ index: 3 });
  await expect(ranks).toHaveText(inDivision);
});

test('360×800: スクロールしなくても 1 位が画面内にあり、絞り込みは横 2 列、行の項目は途中で折り返さない', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await openElo(page, { lg_title: ['Aディビジョン', 'Bディビジョン'], lg_table: [['AAAA', 'BBBB'], ['CCCC', 'DDDD']] }, [...c001Rows(), ...secondDivision()]);
  await page.evaluate(() => window.scrollTo(0, 0));
  const first = page.getByTestId('moneyball-row').first();
  // 下の端が、画面内で別の要素 (固定のナビなど) に隠れていない。
  expect(
    await first.evaluate((row) => {
      const box = row.getBoundingClientRect();
      return box.bottom <= window.innerHeight && row.contains(document.elementFromPoint(box.left + box.width / 2, box.bottom - 2));
    }),
  ).toBe(true);
  const boxes = await Promise.all(['ディビジョン', 'チーム'].map(async (name) => (await page.getByRole('combobox', { name }).boundingBox())!));
  expect(boxes[0].y).toBe(boxes[1].y);
  const items = first.locator('.moneyball-sub > span');
  await expect(items).toHaveCount(4);
  for (const item of await items.all()) await expect(item).toHaveCSS('white-space', 'nowrap');
  const toggle = await page.getByRole('group', { name: 'スタッツの種類' }).getByRole('button', { name: 'Elo+' }).boundingBox();
  expect(toggle!.height).toBe(44);
});

test('オフライン: 保存した結果の案内だけを出し、エラーの警告を重ねない', async ({ page }) => {
  await openElo(page, {}, c001Rows());
  await expect(page.getByTestId('moneyball-row')).toHaveCount(8);
  await page.route(/\/api\/v1\//u, (route) => route.abort());
  await page.getByRole('button', { name: '最新の情報を取得' }).click();
  const stats = page.getByTestId('moneyball-stats');
  await expect(page.getByTestId('moneyball-stale')).toContainText('最新とは限りません');
  await expect(stats.locator('.notice.warn')).toHaveCount(0);
  await expect(page.getByTestId('moneyball-row')).not.toHaveCount(0);
});

test('ディビジョンが 1 つ: 絞り込みを出さない (360px / 320px)', async ({ page }) => {
  await openElo(page, {}, c001Rows());
  await expect(page.getByTestId('moneyball-row')).toHaveCount(8);
  await expect(page.getByRole('combobox', { name: 'ディビジョン' })).toHaveCount(0);
  await expect(page.getByTestId('moneyball-row').first()).not.toContainText('Division');
  await fitsAndPassesAxe(page);
});
