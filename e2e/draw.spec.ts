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
  await page.getByRole('tab', { name: '試合・結果' }).click();
  await expect(page.getByTestId('draw-view')).toBeVisible();
}

/** WCAG 2.1 AA。 */
async function expectNoAxeViolations(page: Page, info: TestInfo): Promise<void> {
  await waitForRest(page);
  const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  const violations = results.violations
    .map((violation) => ({ id: violation.id, nodes: violation.nodes.map((node) => `${node.target.join(' ')} — ${node.failureSummary ?? ''}`) }))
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

const gridZoom = (page: Page): Promise<number> => page.getByTestId('draw-bracket').locator('.draw-grid').evaluate((element) => Number(getComputedStyle(element).zoom));

test('対戦表の拡大・縮小: ボタンと + / - / 0 キー、100% に戻す。表だけが変わり、ページは横に広がらない', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await open(page);
  const zoomBar = page.getByTestId('draw-zoom');
  const reset = page.getByTestId('draw-zoom-reset');
  await expect(reset).toHaveText('100%');
  await expect(reset).toBeDisabled();
  const before = await page.getByTestId('draw-bracket').locator('button[data-testid="draw-match"]').first().boundingBox();
  await zoomBar.getByRole('button', { name: '拡大' }).click();
  await expect(reset).toHaveText('125%');
  expect(await gridZoom(page)).toBeCloseTo(1.25);
  const after = await page.getByTestId('draw-bracket').locator('button[data-testid="draw-match"]').first().boundingBox();
  expect(after!.height).toBeCloseTo(before!.height * 1.25, 0);
  await noSidewaysScroll(page);
  await reset.click();
  await expect(reset).toHaveText('100%');
  // キー: 表の枠にフォーカスがあるときだけ。
  const bracket = page.getByTestId('draw-bracket');
  await bracket.focus();
  await page.keyboard.press('-');
  await expect(reset).toHaveText('80%');
  await page.keyboard.press('0');
  await expect(reset).toHaveText('100%');
  await page.getByRole('searchbox', { name: '選手名で対戦表を検索' }).fill('-');
  await expect(reset).toHaveText('100%');
});

test('対戦表の拡大のまま: 検索・ラウンド移動・試合を開いて戻る (倍率と位置がそのまま)', async ({ page }) => {
  await open(page);
  const bracket = page.getByTestId('draw-bracket');
  await page.getByTestId('draw-zoom').getByRole('button', { name: '拡大' }).click();
  await page.getByTestId('draw-zoom').getByRole('button', { name: '拡大' }).click();
  await expect(page.getByTestId('draw-zoom-reset')).toHaveText('150%');
  await page.getByTestId('draw-round-chips').getByRole('button', { name: '決勝', exact: true }).click();
  const final = bracket.locator('[data-round="4"] [data-testid="draw-match"]');
  await expect.poll(async () => {
    const [outer, inner] = [await bracket.boundingBox(), await final.boundingBox()];
    return inner!.x >= outer!.x - 1 && inner!.x + inner!.width <= outer!.x + outer!.width + 1;
  }).toBe(true);
  await page.getByRole('searchbox', { name: '選手名で対戦表を検索' }).fill(name(table[table.length - 1][0]));
  await expect(page.getByTestId('draw-hits')).toHaveText('一致 5 件中 1 件目');
  await page.getByRole('searchbox', { name: '選手名で対戦表を検索' }).fill('');
  const target = bracket.locator('[data-round="1"] button[data-testid="draw-match"]').nth(3);
  // 検索の移動 (なめらかなスクロール) が終わってから、試合ページから戻る前の位置を決める (倍率 1 の 160, 420 と同じ所)。
  await page.waitForTimeout(800);
  await bracket.evaluate((element) => element.scrollTo(240, 630));
  await page.waitForTimeout(200);
  const kept = await bracket.evaluate((element) => [element.scrollLeft, element.scrollTop]);
  await target.click();
  await expect(page).toHaveURL(/m=dg1x3/u);
  await page.getByTestId('set-page-back').click();
  await expect(page.getByTestId('draw-view')).toBeVisible();
  await expect(page.getByTestId('draw-zoom-reset')).toHaveText('150%');
  await expect.poll(() => bracket.evaluate((element) => [element.scrollLeft, element.scrollTop])).toEqual(kept);
});

/** 2 本指のピンチ (CDP のタッチ)。`from`・`to` は 2 本の指の間隔 (px)。 */
async function pinch(page: Page, center: { x: number; y: number }, from: number, to: number, axis: 'x' | 'y' = 'x'): Promise<void> {
  const cdp = await page.context().newCDPSession(page);
  const points = (gap: number) => [
    { x: center.x - (axis === 'x' ? gap / 2 : 0), y: center.y - (axis === 'y' ? gap / 2 : 0), id: 0 },
    { x: center.x + (axis === 'x' ? gap / 2 : 0), y: center.y + (axis === 'y' ? gap / 2 : 0), id: 1 },
  ];
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: points(from) });
  for (let step = 1; step <= 8; step += 1) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: points(from + ((to - from) * step) / 8) });
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await cdp.detach();
}

test('スマホ: 表の中の 2 本指のピンチで、指の間を中心に拡大・縮小。直後のタップで試合は開かない', async ({ page }, info) => {
  test.skip(info.project.name !== 'mobile', 'タッチはスマホの設定だけ');
  await open(page);
  const bracket = page.getByTestId('draw-bracket');
  await bracket.scrollIntoViewIfNeeded();
  const box = (await bracket.boundingBox())!;
  const center = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  // 指の間の点の下にある表の点 (倍率 1 の座標)。
  const pointBefore = await bracket.evaluate((element, c) => {
    const rect = element.getBoundingClientRect();
    return { x: element.scrollLeft + c.x - rect.left - element.clientLeft, y: element.scrollTop + c.y - rect.top - element.clientTop };
  }, center);
  await pinch(page, center, 80, 160);
  await expect(page.getByTestId('draw-zoom-reset')).toHaveText('200%');
  // 枠の中の 2 本指は表だけ: ページ全体は拡大しない。
  expect(await page.evaluate(() => window.visualViewport?.scale ?? 1)).toBe(1);
  const pointAfter = await bracket.evaluate((element, c) => {
    const rect = element.getBoundingClientRect();
    return { x: (element.scrollLeft + c.x - rect.left - element.clientLeft) / 2, y: (element.scrollTop + c.y - rect.top - element.clientTop) / 2 };
  }, center);
  expect(Math.abs(pointAfter.x - pointBefore.x)).toBeLessThanOrEqual(2);
  expect(Math.abs(pointAfter.y - pointBefore.y)).toBeLessThanOrEqual(2);
  // ピンチの直後のタップは試合を開かない。
  const match = bracket.locator('button[data-testid="draw-match"]').first();
  await page.evaluate(() => {
    const element = document.querySelector('[data-testid="draw-bracket"] button[data-testid="draw-match"]') as HTMLElement;
    // 指のタップと同じ detail 1 の click (detail 0 はキーボードの操作として止めない)。
    element.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
  });
  await expect(page).not.toHaveURL(/m=/u);
  await noSidewaysScroll(page);
  // 縮小のピンチ、100% に戻す。
  await pinch(page, center, 200, 100);
  await expect(page.getByTestId('draw-zoom-reset')).toHaveText('100%');
  await page.waitForTimeout(500);
  await match.click();
  await expect(page).toHaveURL(/m=/u);
});

test('スマホ: 1 本でも表の枠の外で始まった 2 本指では、表を拡大しない (ページ全体の拡大はブラウザのまま)', async ({ page }, info) => {
  test.skip(info.project.name !== 'mobile', 'タッチはスマホの設定だけ');
  await open(page);
  const bracket = page.getByTestId('draw-bracket');
  await bracket.scrollIntoViewIfNeeded();
  const box = (await bracket.boundingBox())!;
  // 上の指は枠の外 (枠の上端より上)、下の指は枠の中。
  const prevented = await page.evaluate(() => {
    const record = { value: false };
    document.querySelector('[data-testid="draw-bracket"]')!.addEventListener('touchstart', (event) => queueMicrotask(() => (record.value ||= event.defaultPrevented)));
    (window as unknown as { __record: typeof record }).__record = record;
    return record.value;
  });
  expect(prevented).toBe(false);
  await pinch(page, { x: box.x + box.width / 2, y: box.y }, 60, 260, 'y');
  expect(await page.evaluate(() => (window as unknown as { __record: { value: boolean } }).__record.value)).toBe(false);
  await expect(page.getByTestId('draw-zoom-reset')).toHaveText('100%');
  // ページ全体の拡大 (ブラウザ) は効く: 枠に touch-action: pan-x pan-y を付けると、ここで止まる。
  await expect.poll(() => page.evaluate(() => window.visualViewport?.scale ?? 1)).toBeGreaterThan(1);
});

test('スマホ: ピンチの 2 本の組が崩れたら (1 本離して別の指が残っても) 表の拡大は止まる', async ({ page }, info) => {
  test.skip(info.project.name !== 'mobile', 'タッチはスマホの設定だけ');
  await open(page);
  const bracket = page.getByTestId('draw-bracket');
  await bracket.scrollIntoViewIfNeeded();
  const box = (await bracket.boundingBox())!;
  const cy = box.y + box.height / 2;
  const a = { x: box.x + box.width / 2 - 30, y: cy, id: 0 };
  const b = { x: box.x + box.width / 2 + 30, y: cy, id: 1 };
  const outside = { x: box.x + box.width / 2, y: box.y - 20, id: 2 };
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [a, b] });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [a, b, outside] });
  // 枠の中の 1 本 (a) を離し、残った b と枠の外の指を広げる。
  // CDP の touchEnd は、離した指を並べる。
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [a] });
  for (let step = 1; step <= 6; step += 1) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ ...b, x: b.x + step * 20 }, { ...outside, y: outside.y - step * 20 }] });
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [b, outside] });
  await cdp.detach();
  await expect(page.getByTestId('draw-zoom-reset')).toHaveText('100%');
  expect(await gridZoom(page)).toBeCloseTo(1);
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
  await expect(page.getByRole('tab', { name: '試合・結果' })).toHaveAttribute('aria-selected', 'true');
  expect(log.some((entry) => entry.startsWith('tournament/list') && entry.includes('keyword=D-TOUR'))).toBe(true);
  // 直接のリンク: 最初のタブ (ライブ) のまま。
  await page.goto(`/#/watch?k=${T}`);
  await page.reload();
  await expect(page.getByTestId('tournament-hub')).toBeVisible();
  await expect(page.getByRole('tab', { name: 'ライブ' })).toHaveAttribute('aria-selected', 'true');
});

/** 同じ大会グループの部門へ: 部門一覧 (league/tournament/list) の応答を `release` まで止め、大会 T を開いた状態から。 */
const LG = 'lg_Race_0001';
async function openHeld(page: Page): Promise<() => void> {
  const inLeague = { ...doc, tournament: { ...doc.tournament, lgid: LG } };
  await serveN01Canned(page, undefined, (operation, q) => {
    if (operation === 'tournament/get' && q.get('tdid') === T) return inLeague;
    if (operation === 'tournament/standings' && q.get('tdid') === T) return { result: -51 };
    if (operation === 'match/list' && q.get('tdid') === T) return { result: 0, list: rows };
    return null;
  });
  let release = (): void => undefined;
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route('**/api/v1/league/tournament/list**', async (route) => {
    await held;
    await route.fallback();
  });
  await page.goto('/#/watch?k=t_Tour_0001');
  await expect(page.getByTestId('tournament-hub')).toContainText('Autumn Open');
  await page.evaluate((id) => (window.location.hash = `#/watch?k=${id}`), T);
  await expect(page.getByTestId('hub-league')).toBeVisible();
  return release;
}

/** 遅れて届いた部門一覧が、その後の移動を上書きしていない (部門へ移っていない)。 */
async function notMoved(page: Page): Promise<void> {
  await page.waitForTimeout(500);
  await expect(page).not.toHaveURL(/l=lg_Race_0001/u);
}

test('同じ大会グループの部門へ: 待てば部門へ移る', async ({ page }) => {
  const release = await openHeld(page);
  await page.getByTestId('hub-league').click();
  release();
  await expect(page).toHaveURL(new RegExp(`l=${LG}`, 'u'));
});

test('同じ大会グループの部門へ: 読んでいる間にほかの大会へ移ったら、遅れた応答で上書きしない', async ({ page }) => {
  const release = await openHeld(page);
  await page.getByTestId('hub-league').click();
  await page.goBack();
  await expect(page.getByTestId('tournament-hub')).toContainText('Autumn Open');
  release();
  await notMoved(page);
  await expect(page).toHaveURL(/k=t_Tour_0001/u);
  await expect(page.getByTestId('tournament-hub')).toContainText('Autumn Open');
});

test('同じ大会グループの部門へ: ほかの大会へ移って元の大会へ戻ってきても、遅れた応答では移らない', async ({ page }) => {
  const release = await openHeld(page);
  await page.getByTestId('hub-league').click();
  await page.goBack();
  await expect(page.getByTestId('tournament-hub')).toContainText('Autumn Open');
  await page.goForward();
  await expect(page).toHaveURL(new RegExp(`k=${T}`, 'u'));
  release();
  await notMoved(page);
  await expect(page).toHaveURL(new RegExp(`k=${T}`, 'u'));
});

test('同じ大会グループの部門へ: 読んでいる間に観戦を離れたら (ホームへ)、観戦へ連れ戻さない', async ({ page }) => {
  const release = await openHeld(page);
  await page.getByTestId('hub-league').click();
  await tab(page, 'ホーム').click();
  await expect(page.getByTestId('watch-page')).toHaveCount(0);
  release();
  await notMoved(page);
  await expect(page.getByTestId('watch-page')).toHaveCount(0);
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
