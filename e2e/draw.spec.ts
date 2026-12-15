import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { serveN01Canned } from './cannedN01';
import { tab } from './nav';
import AxeBuilder from '@axe-core/playwright';
import type { TestInfo } from '@playwright/test';
import { waitForRest } from './axe';

/**
 * 大会の対戦表 (「試合」タブの既定): D-TOUR season5 GRAND SLAM (32 枠) の実データの表
 * (src/test/n01/draws、名前は ID に置き換え済み) を、通信なしの n01 として答える。
 * 記録された試合の行は、公式結果の対戦から作る (tmid の並びは表と逆にしてある)。
 */

test.use({ serviceWorkers: 'block' });

const T = 't_E7gf_0622';
type Rec = Record<string, unknown>;
const doc = JSON.parse(readFileSync('src/test/n01/draws/dtour-grand-slam.json', 'utf8')) as { result: number; tournament: Rec };
const table = doc.tournament.t_table as string[][];
const results = doc.tournament.t_result as Record<string, Record<string, { r: number }>>[];
const name = (tpid: string): string => `E${tpid}`;

// 1 回戦の最初の対戦だけ記録なし (結果だけの対戦)。
const rows = table.slice(0, -1).flatMap((slots, round) =>
  Array.from({ length: slots.length / 2 }, (_, index) => {
    const [a, b] = [slots[index * 2], slots[index * 2 + 1]];
    const r = results[round]?.[a]?.[b]?.r;
    if (!a || !b || r === undefined || (round === 0 && index === 0)) return null;
    return {
      mid: `dg${round}x${index}`,
      tdid: T,
      tmid: `${T}_t_${round}_${b}_${a}`,
      schid: '',
      match_type: '01',
      title: 'D-TOUR season5GRAND SLAM',
      startTime: 1_800_000_000 + round * 1000 + index,
      endMatch: 1,
      statsData: [
        { name: name(b), tpid: b, winLegs: results[round][b][a].r },
        { name: name(a), tpid: a, winLegs: r },
      ],
    };
  }).filter((row) => row !== null),
);

async function open(page: Page, theme?: string): Promise<void> {
  if (theme) await page.addInitScript((id) => window.localStorage.setItem('league-order:theme', id), theme);
  await serveN01Canned(page, undefined, (operation, q) => {
    if (operation === 'tournament/get' && q.get('tdid') === T) return doc;
    if (operation === 'tournament/standings' && q.get('tdid') === T) return { result: -51 };
    if (operation === 'match/list' && q.get('tdid') === T) return { result: 0, list: rows };
    if (operation === 'match/list' && q.get('mid')) return { result: 0, list: rows.filter((row) => row.mid === q.get('mid')) };
    return null;
  });
  await page.goto(`/#/watch?k=${T}`);
  await page.getByRole('tab', { name: '試合' }).click();
  await expect(page.getByTestId('draw-view')).toBeVisible();
}

/** WCAG 2.1 AA。観戦タブの既知の指摘 (aria-pressed、themes.spec.ts と同じ・今回の範囲外) だけを除く。 */
async function expectNoAxeViolations(page: Page, info: TestInfo): Promise<void> {
  await waitForRest(page);
  const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  const violations = results.violations
    .map((violation) => ({ id: violation.id, nodes: violation.nodes.filter((node) => !(violation.id === 'aria-allowed-attr' && /^#watch-tab-/u.test(node.target.join(' ')))).map((node) => `${node.target.join(' ')} — ${node.failureSummary ?? ''}`) }))
    .filter((violation) => violation.nodes.length > 0);
  if (violations.length > 0) await info.attach('axe-violations.json', { body: JSON.stringify(results.violations, null, 2), contentType: 'application/json' });
  expect(violations).toEqual([]);
}

const noSidewaysScroll = async (page: Page): Promise<void> => {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
};

test('対戦表: 32 枠の表、結果だけの対戦は押せず、ページは横に広がらない (表の中で縦横にスクロール)', async ({ page }, info) => {
  await open(page);
  const bracket = page.getByTestId('draw-bracket');
  await expect(bracket.locator('[data-round="0"] [data-testid="draw-match"]')).toHaveCount(16);
  await expect(bracket.locator('[data-round="4"] [data-testid="draw-match"]')).toHaveCount(1);
  await expect(page.getByTestId('draw-champion')).toHaveText(name(table[table.length - 1][0]));
  // 記録のない最初の対戦は結果だけ、それ以外はボタン。
  await expect(bracket.locator('[data-round="0"] [data-testid="draw-match"]').first()).not.toHaveRole('button');
  await expect(bracket.locator('[data-round="0"] button[data-testid="draw-match"]')).toHaveCount(15);
  await noSidewaysScroll(page);
  const overflow = await bracket.evaluate((element) => ({ x: element.scrollWidth > element.clientWidth, y: element.scrollHeight > element.clientHeight }));
  expect(overflow.y).toBe(true);
  if (info.project.name === 'mobile') expect(overflow.x).toBe(true);
  // タップ領域: 押せる対戦の高さは 44px 以上。
  const box = (await bracket.locator('button[data-testid="draw-match"]').first().boundingBox())!;
  expect(box.height).toBeGreaterThanOrEqual(44);
  await expectNoAxeViolations(page, info);
});

test('対戦表: ラウンドへ移動・選手検索 (強調と移動、表の対戦は減らない)', async ({ page }) => {
  await open(page);
  const bracket = page.getByTestId('draw-bracket');
  await page.getByTestId('draw-round-chips').getByRole('button', { name: '決勝', exact: true }).click();
  await expect.poll(() => bracket.evaluate((element) => element.scrollLeft + element.scrollTop)).toBeGreaterThan(0);
  const champion = name(table[table.length - 1][0]);
  await page.getByRole('searchbox', { name: '選手名で対戦表を検索' }).fill(champion);
  await expect(page.getByTestId('draw-hits')).toHaveText('一致 5 件中 1 件目');
  await expect(bracket.getByTestId('draw-match')).toHaveCount(31);
  await expect(bracket.locator('.draw-card.current')).toHaveCount(1);
  await page.getByRole('button', { name: '次の一致' }).click();
  await expect(page.getByTestId('draw-hits')).toHaveText('一致 5 件中 2 件目');
});

test('対戦表から試合を開いて戻ると、表の位置がそのまま', async ({ page }) => {
  await open(page);
  const bracket = page.getByTestId('draw-bracket');
  await bracket.evaluate((element) => element.scrollTo(160, 420));
  await page.waitForTimeout(200);
  const before = await bracket.evaluate((element) => [element.scrollLeft, element.scrollTop]);
  const target = bracket.locator('[data-round="1"] button[data-testid="draw-match"]').nth(3);
  await target.click();
  await expect(page.getByTestId('set-page-back')).toBeVisible();
  await expect(page).toHaveURL(/m=dg1x3/u);
  await page.getByTestId('set-page-back').click();
  await expect(page.getByTestId('draw-view')).toBeVisible();
  await expect.poll(() => bracket.evaluate((element) => [element.scrollLeft, element.scrollTop])).toEqual(before);
  await expect(target).toBeFocused();
});

test('対戦表から試合一覧に切り替えられる', async ({ page }) => {
  await open(page);
  await page.getByTestId('results-view').getByRole('radio', { name: '試合一覧' }).click();
  await expect(page.getByTestId('rounds')).toBeVisible();
  await expect(page.getByTestId('competition-match')).toHaveCount(rows.length);
});

for (const theme of ['stadium', 'clean']) {
  test(`theme ${theme}: 対戦表が WCAG AA`, async ({ page }, info) => {
    await open(page, theme);
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    await expectNoAxeViolations(page, info);
  });
}

test('主要大会から探して選んだ大会は、対戦表 (「試合」タブ) で開く。リンクから開いたときはこれまでどおり', async ({ page }) => {
  const log = await serveN01Canned(page, undefined, (operation, q) => {
    if (operation === 'league/list' && q.get('keyword') === 'D-TOUR') return { result: 0, list: [] };
    if (operation === 'tournament/list' && q.get('keyword') === 'D-TOUR') return { result: 0, list: [{ tdid: T, title: 'D-TOUR season5GRAND SLAM', status: 40 }] };
    if (operation === 'tournament/get' && q.get('tdid') === T) return doc;
    if (operation === 'tournament/standings' && q.get('tdid') === T) return { result: -51 };
    if (operation === 'match/list' && q.get('tdid') === T) return { result: 0, list: rows };
    return null;
  });
  await page.goto('/#/watch');
  await page.getByTestId('major-events').getByRole('button', { name: 'D-TOUR の大会・リーグを探す' }).click();
  await page.getByRole('button', { name: /D-TOUR season5GRAND SLAM/u }).click();
  await expect(page.getByTestId('draw-view')).toBeVisible();
  await expect(page.getByRole('tab', { name: '試合' })).toHaveAttribute('aria-selected', 'true');
  expect(log.some((entry) => entry.startsWith('tournament/list') && entry.includes('keyword=D-TOUR'))).toBe(true);
  // 直接のリンク: 最初のタブ (ライブ) のまま。
  await page.goto(`/#/watch?k=${T}`);
  await page.reload();
  await expect(page.getByTestId('tournament-hub')).toBeVisible();
  await expect(page.getByRole('tab', { name: 'ライブ' })).toHaveAttribute('aria-selected', 'true');
});

test('同じ大会グループの部門へ: 移る前にほかの大会へ移ったら、遅れて届いた部門一覧でその選択を上書きしない', async ({ page }) => {
  const LG = 'lg_Race_0001';
  const inLeague = { ...doc, tournament: { ...doc.tournament, lgid: LG } };
  await serveN01Canned(page, undefined, (operation, q) => {
    if (operation === 'tournament/get' && q.get('tdid') === T) return inLeague;
    if (operation === 'tournament/standings' && q.get('tdid') === T) return { result: -51 };
    if (operation === 'match/list' && q.get('tdid') === T) return { result: 0, list: rows };
    return null;
  });
  // 部門一覧 (league/tournament/list) の応答を、合図があるまで止める。
  let release = (): void => undefined;
  let held = new Promise<void>((resolve) => (release = resolve));
  await page.route('**/api/v1/league/tournament/list**', async (route) => {
    await held;
    await route.fallback();
  });
  await page.goto('/#/watch?k=t_Tour_0001');
  await expect(page.getByTestId('tournament-hub')).toContainText('Autumn Open');
  await page.evaluate((id) => (window.location.hash = `#/watch?k=${id}`), T);
  await page.getByTestId('hub-league').click();
  // 部門一覧を読んでいる間に、前の大会へ戻る。
  await page.goBack();
  await expect(page.getByTestId('tournament-hub')).toContainText('Autumn Open');
  release();
  await page.waitForTimeout(500);
  await expect(page).toHaveURL(/k=t_Tour_0001/u);
  await expect(page).not.toHaveURL(/l=lg_Race_0001/u);
  await expect(page.getByTestId('tournament-hub')).toContainText('Autumn Open');
  // 読んでいる間に観戦を離れた (ホームへ): 遅れて届いても観戦へ連れ戻さない。
  held = new Promise<void>((resolve) => (release = resolve));
  await page.evaluate((id) => (window.location.hash = `#/watch?k=${id}`), T);
  await page.getByTestId('hub-league').click();
  await tab(page, 'ホーム').click();
  await expect(page.getByTestId('watch-page')).toHaveCount(0);
  release();
  await page.waitForTimeout(500);
  await expect(page.getByTestId('watch-page')).toHaveCount(0);
  await expect(page).not.toHaveURL(/l=lg_Race_0001/u);
  // 移らずに待てば、その大会グループの部門へ移る。
  await tab(page, '観戦').click();
  await page.evaluate((id) => (window.location.hash = `#/watch?k=${id}`), T);
  await page.getByTestId('hub-league').click();
  await expect(page).toHaveURL(new RegExp(`l=${LG}`, 'u'));
});

test('大会の ID・リンクを検索欄に直接入力したときは、リンクから開いたときと同じく最初のタブのまま', async ({ page }) => {
  await serveN01Canned(page, undefined, (operation, q) => {
    if (operation === 'tournament/get' && q.get('tdid') === T) return doc;
    if (operation === 'tournament/standings' && q.get('tdid') === T) return { result: -51 };
    if (operation === 'match/list' && q.get('tdid') === T) return { result: 0, list: rows };
    return null;
  });
  await page.goto('/#/watch');
  await page.getByRole('searchbox', { name: 'リーグ・大会を検索' }).or(page.getByRole('textbox', { name: 'リーグ・大会を検索' })).fill(T);
  await page.getByRole('searchbox', { name: 'リーグ・大会を検索' }).or(page.getByRole('textbox', { name: 'リーグ・大会を検索' })).press('Enter');
  await expect(page.getByTestId('tournament-hub')).toBeVisible();
  await expect(page.getByTestId('tournament-hub')).toContainText('取得');
  await expect(page.getByRole('tab', { name: 'ライブ' })).toHaveAttribute('aria-selected', 'true');
});
