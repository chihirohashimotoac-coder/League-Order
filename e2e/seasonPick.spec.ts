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

async function serve(page: Page): Promise<string[]> {
  return serveN01Canned(page, undefined, (operation, q) => {
    if (operation === 'league/tournament/list')
      return {
        result: 0,
        list: [
          // n01 の並び (作成の新しい順)。新しいシーズンは作成中・開催日未設定。
          { tdid: NEXT, title: 'Test League 2nd', status: 25, t_date: 0, createTime: 1_800_100_000 },
          { tdid: TDID, title: 'Test League 1st', status: 40, t_date: 0, createTime: 1_790_000_000 },
        ],
      };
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
  await expect(page.getByTestId('season-unfixed')).toContainText('確定していません');
});

test('シーズンを指定したリンクは、作成中のシーズンでもそのまま開く', async ({ page }) => {
  await serve(page);
  await page.goto(`/#/watch?l=${LEAGUE}&t=${NEXT}`);
  await expect(page.getByRole('combobox', { name: 'シーズン' })).toHaveValue(NEXT);
  await expect(page.getByTestId('season-unfixed')).toBeVisible();
});
