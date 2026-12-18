import { expect, test, type Page } from '@playwright/test';
import { serveN01Canned } from './cannedN01';
import { TDID, tournamentDoc } from '../src/features/matches/testFixtures';

/**
 * リーグのシーズンの初期選択 (v1.17.1 の利用者要望): 開催中が無ければ最新の終了シーズン。
 * 作成中 (25)・受付中 (20) の新しいシーズンが一覧の先頭でも選ばない。明示的に選べば表示し、
 * リーグ表が確定していないことを示す。作成日時は開催日として出さない。
 */

test.use({ serviceWorkers: 'block' });

const NEXT = 't_Next_0002';
const LEAGUE = 'lg_l3hI_3397';

// 公式に公開された未来の開催日 (2099-01-10 12:00 JST)。
const PLANNED = Date.parse('2099-01-10T03:00:00Z') / 1000;
const BOTH = [
  // n01 の並び (作成の新しい順)。新しいシーズンは作成中・開催日未設定。
  { tdid: NEXT, title: 'Test League 2nd', status: 25, t_date: 0, createTime: 1_800_100_000 },
  { tdid: TDID, title: 'Test League 1st', status: 40, t_date: 0, createTime: 1_790_000_000 },
];
const ONLY_BEFORE_START = [{ tdid: NEXT, title: 'Test League 2nd', status: 25, t_date: PLANNED, createTime: 1_800_100_000 }];

async function serve(page: Page, list: readonly object[] = BOTH): Promise<string[]> {
  return serveN01Canned(page, undefined, (operation, q) => {
    if (operation === 'league/tournament/list') return { result: 0, list };
    if (operation === 'tournament/get' && q.get('tdid') === TDID) {
      const doc = tournamentDoc() as { tournament: Record<string, unknown> };
      return { ...doc, tournament: { ...doc.tournament, status: 40 } };
    }
    if (operation === 'tournament/get' && q.get('tdid') === NEXT) {
      const doc = tournamentDoc() as { tournament: Record<string, unknown> };
      return { ...doc, tournament: { ...doc.tournament, tdid: NEXT, title: 'Test League 2nd', status: 25 } };
    }
    return null;
  });
}

test('作成中の新シーズンがあっても、最新の終了シーズンを開く。作成中は選べば開き、未確定と示す', async ({ page }) => {
  await serve(page);
  await page.goto(`/#/watch?l=${LEAGUE}`);
  const select = page.getByRole('combobox', { name: 'シーズン' });
  await expect(select).toHaveValue(TDID);
  await expect(page.getByTestId('season-label')).toHaveText('Test League 1st');
  await expect(select.locator('option')).toHaveText(['Test League 2nd (リーグ表作成中)', 'Test League 1st']);
  await expect(page.getByTestId('season-unfixed')).toHaveCount(0);

  await select.selectOption(NEXT);
  await expect(page.getByTestId('season-label')).toHaveText('Test League 2nd (リーグ表作成中)');
  await expect(page.getByTestId('season-unfixed')).toContainText('リーグ表作成中');
  await expect(page.getByTestId('season-unfixed')).toContainText('確定していない');
});

/** 開催前のシーズンは、日程・試合・順位・成績を読まず、どのタブでも出さない (シーズンの情報だけ)。 */
async function expectPreStartOnly(page: Page, log: readonly string[]): Promise<void> {
  const panel = page.getByTestId('season-pre-start');
  await expect(panel).toBeVisible();
  await expect(panel.getByTestId('season-unfixed')).toContainText('リーグ表作成中');
  for (const name of ['ライブ', '日程・結果', '順位', 'スタッツ']) {
    await page.getByRole('tab', { name, exact: true }).click();
    await expect(panel).toBeVisible();
    await expect(page.getByTestId('standings-tab')).toHaveCount(0);
  }
  // 開催前のシーズン本体 (tournament/get) 以外は、そのシーズンについて読まない。
  expect(log.filter((entry) => entry.includes(NEXT) && !entry.startsWith('tournament/get'))).toEqual([]);
}

test('終了と開催前が共存: 開催前を選ぶと、未確定の日程・順位・成績は読まず出さない', async ({ page }) => {
  const log = await serve(page);
  await page.goto(`/#/watch?l=${LEAGUE}`);
  const select = page.getByRole('combobox', { name: 'シーズン' });
  await expect(select).toHaveValue(TDID);
  await expect(page.getByTestId('season-pre-start')).toHaveCount(0);
  await select.selectOption(NEXT);
  await expectPreStartOnly(page, log);
  await expect(page.getByTestId('season-pre-start')).toContainText('Test League 2nd');
});

test('開催前のシーズンしかないリーグ: 空にせず、状態・公式の開催予定日・部門とエントリーを出す (日程・順位・成績は出さない)', async ({ page }) => {
  const log = await serve(page, ONLY_BEFORE_START);
  await page.goto(`/#/watch?l=${LEAGUE}`);
  await expect(page.getByRole('combobox', { name: 'シーズン' })).toHaveValue(NEXT);
  const panel = page.getByTestId('season-pre-start');
  await expect(panel.getByRole('heading', { level: 3 })).toContainText('リーグ表作成中・開催予定 1/10');
  await expect(panel.getByRole('heading', { level: 4 }).first()).toBeVisible();
  await expectPreStartOnly(page, log);
});

test('シーズンを指定したリンクは、作成中のシーズンでもそのまま開く', async ({ page }) => {
  await serve(page);
  await page.goto(`/#/watch?l=${LEAGUE}&t=${NEXT}`);
  await expect(page.getByRole('combobox', { name: 'シーズン' })).toHaveValue(NEXT);
  await expect(page.getByTestId('season-unfixed')).toBeVisible();
  // リンクで開いても、未確定の日程・順位は出さない。
  await expect(page.getByTestId('season-pre-start')).toBeVisible();
  await expect(page.getByTestId('standings-tab')).toHaveCount(0);
});

test('大会のリンク (k=) で開いても、開催前のリーグのシーズンは確定扱いしない。一般の大会はそのまま', async ({ page }) => {
  const log = await serveN01Canned(page, undefined, (operation, q) => {
    if (operation === 'league/tournament/list') return { result: 0, list: BOTH };
    if (operation !== 'tournament/get') return null;
    const doc = tournamentDoc() as { tournament: Record<string, unknown> };
    if (q.get('tdid') === NEXT) return { ...doc, tournament: { ...doc.tournament, tdid: NEXT, title: 'Test League 2nd', status: 25 } };
    // 一般の大会 (リーグに属さない) は、受付中でも従来どおり表示する。
    if (q.get('tdid') === TDID) return { ...doc, tournament: { ...doc.tournament, lgid: undefined, status: 20 } };
    return null;
  });
  await page.goto(`/#/watch?k=${NEXT}`);
  const hub = page.getByTestId('tournament-hub');
  await expect(hub.getByTestId('season-unfixed')).toContainText('リーグ表作成中');
  await expect(hub.getByTestId('hub-league')).toBeVisible();
  for (const tab of await page.getByRole('tab').all()) {
    await tab.click();
    await expect(hub.getByTestId('season-unfixed')).toBeVisible();
    await expect(hub.getByTestId('competition-live-empty')).toHaveCount(0);
    await expect(hub.getByTestId('rounds')).toHaveCount(0);
    await expect(hub.locator('table')).toHaveCount(0);
  }
  // 成績 (スタッツ) は読まない。
  expect(log.filter((entry) => entry.includes(NEXT) && entry.startsWith('tournament/stats'))).toEqual([]);

  await page.evaluate((id) => (window.location.hash = `#/watch?k=${id}`), TDID);
  await expect(page.getByTestId('tournament-hub').getByTestId('hub-league')).toHaveCount(0);
  await expect(page.getByTestId('tournament-hub').getByTestId('season-unfixed')).toHaveCount(0);
  // ライブのタブ: 進行中の試合か、「進行中の試合はありません」の案内 (確定扱いのまま表示)。
  await page.getByRole('tab').first().click();
  await expect(page.getByTestId('tournament-hub').locator('.match-list, [data-testid="competition-live-empty"]').first()).toBeVisible();
});
