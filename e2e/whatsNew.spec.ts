import { expect, test, type Page } from '@playwright/test';
import { expectNoAxeViolations } from './axe';
import { pinFixtureClock, serveN01 } from './n01Server';
import { serveN01Canned } from './cannedN01';
import { APP_VERSION } from './whatsNewSeen';

/**
 * 更新後の初回の「今回のアップデート」。ほかの E2E は確認済みから始めるので、ここだけ記録のない端末から始める。
 * はじめての画面 (初期設定) では出さず、アプリに入ってから 1 回だけ出す。閉じたら同じ版では出さない。
 */
test.use({ serviceWorkers: 'block', storageState: { cookies: [], origins: [] } });

const notice = (page: Page) => page.getByRole('dialog', { name: '今回のアップデート' });
const seen = (page: Page) => page.evaluate(() => window.localStorage.getItem('league-order:whats-new-seen'));

async function openSample(page: Page): Promise<void> {
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'サンプルで試す' })).toBeVisible();
  // 初期設定の画面では案内しない。
  await expect(notice(page)).toHaveCount(0);
  await page.getByRole('button', { name: 'サンプルで試す' }).click();
}

test('a registered user sees it once: version, notes, keyboard, then never again for this version', async ({ page }, info) => {
  await openSample(page);
  const sheet = notice(page);
  await expect(sheet).toBeVisible();
  await expect(sheet.getByTestId('whats-new-version')).toContainText(`v${APP_VERSION}`);
  await expect(sheet.locator(`[data-version="${APP_VERSION}"]`).first()).toBeVisible();
  expect(await sheet.locator('[data-version]').evaluateAll((els, v) => els.every((el) => el.getAttribute('data-version') === v), APP_VERSION)).toBe(true);
  await expect(sheet.locator('a')).toHaveCount(0);

  // 画面に収まり、閉じる操作が見える (スマホでも本文はシートの中でスクロールする)。
  const box = await sheet.boundingBox();
  const viewport = page.viewportSize()!;
  expect(box!.y).toBeGreaterThanOrEqual(0);
  expect(box!.y + box!.height).toBeLessThanOrEqual(viewport.height + 1);
  await expect(sheet.getByRole('button', { name: '更新履歴を見る' })).toBeInViewport();

  await expectNoAxeViolations(page, info);

  // フォーカスはシートの中を巡回する。
  for (let i = 0; i < 6; i++) {
    await page.keyboard.press('Tab');
    expect(await sheet.evaluate((el) => el.contains(document.activeElement))).toBe(true);
  }
  await page.keyboard.press('Escape');
  await expect(sheet).toHaveCount(0);
  expect(await seen(page)).toBe(APP_VERSION);
  await expect(page.getByRole('heading', { name: 'サンプルチーム', level: 1 })).toBeVisible();

  await page.reload();
  await expect(page.getByRole('heading', { name: 'サンプルチーム', level: 1 })).toBeVisible();
  await expect(notice(page)).toHaveCount(0);
});

test('「更新履歴を見る」 closes the notice and opens the existing history', async ({ page }) => {
  await openSample(page);
  await notice(page).getByRole('button', { name: '更新履歴を見る' }).click();
  await expect(notice(page)).toHaveCount(0);
  const history = page.getByRole('dialog', { name: '更新履歴' });
  await expect(history).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(1);
  // PR 番号と版番号を表示する。
  await expect(history.locator('[data-pr="73"]')).toHaveText('PR #73');
  await expect(history.locator('[data-entry="pr-73"] [data-version]')).toHaveText('v1.13.0');
  expect(await seen(page)).toBe(APP_VERSION);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('a viewer without a team sees it once, after choosing what to watch', async ({ page }) => {
  await pinFixtureClock(page);
  await serveN01(page);
  await page.goto('/');
  await expect(page.getByRole('group', { name: 'よく使われるリーグ' })).toBeVisible();
  await expect(notice(page)).toHaveCount(0);
  await page.getByRole('group', { name: 'よく使われるリーグ' }).getByRole('button', { name: 'ATDO' }).click();
  await expect(page.getByTestId('watch-page')).toBeVisible();
  await expect(notice(page)).toBeVisible();
  // 閉じても観戦の画面のまま。
  await notice(page).getByRole('button', { name: '閉じる' }).last().click();
  await expect(notice(page)).toHaveCount(0);
  await expect(page.getByTestId('watch-page')).toBeVisible();

  await page.reload();
  await expect(page.getByTestId('watch-page')).toBeVisible();
  await expect(notice(page)).toHaveCount(0);
});

test('an older recorded version shows it; a newer one (rolled back) does not', async ({ page }) => {
  await page.addInitScript(() => {
    if (!sessionStorage.getItem('primed')) {
      sessionStorage.setItem('primed', '1');
      localStorage.setItem('league-order:whats-new-seen', '1.0.0');
    }
  });
  await openSample(page);
  await expect(notice(page)).toBeVisible();
  // 飛ばした版の項目も新しい順に並び、長くても閉じる操作は画面に残る。
  const versions = await notice(page).locator('[data-version]').evaluateAll((els) => els.map((el) => el.getAttribute('data-version')));
  expect(versions[0]).toBe(APP_VERSION);
  expect(versions).toContain('1.21.0');
  await expect(notice(page).getByRole('button', { name: '更新履歴を見る' })).toBeInViewport();

  await page.evaluate(() => localStorage.setItem('league-order:whats-new-seen', '99.0.0'));
  await page.reload();
  await expect(page.getByRole('heading', { name: 'サンプルチーム', level: 1 })).toBeVisible();
  await expect(notice(page)).toHaveCount(0);
  expect(await seen(page)).toBe('99.0.0');
});

test('at 320px the notice fits: no sideways scroll, the body scrolls inside, the buttons stay on screen', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await openSample(page);
  await expect(notice(page)).toBeVisible();
  const sideways = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(sideways).toBeLessThanOrEqual(1);
  const body = notice(page).locator('.sheet-body');
  // 小さい画面では本文がシートの中でスクロールでき、操作ボタンは画面内に残る。
  await body.evaluate((el) => el.scrollTo(0, el.scrollHeight));
  await expect(notice(page).getByRole('button', { name: '更新履歴を見る' })).toBeInViewport();
});

test('a shared team link: the team detail opens first, the notice comes after it closes, and the link is kept until then', async ({ page }) => {
  await pinFixtureClock(page);
  await serveN01Canned(page);
  await page.goto('/#/watch?l=lg_l3hI_3397&t=t_Test_0001&e=CCCC&o=c003');
  const team = page.getByTestId('team-sheet');
  await expect(team).toBeVisible();
  await expect(notice(page)).toHaveCount(0);
  await expect(page.getByRole('dialog')).toHaveCount(1);
  expect(page.url()).toContain('e=CCCC');
  await page.keyboard.press('Escape');
  await expect(team).toHaveCount(0);
  await expect(notice(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(notice(page)).toHaveCount(0);
  expect(await seen(page)).toBe(APP_VERSION);
});
