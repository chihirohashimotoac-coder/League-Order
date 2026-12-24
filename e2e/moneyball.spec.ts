import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { c001Rows, gameRow, list, side, tournamentDoc, TDID } from '../src/features/matches/testFixtures';
import { serveNight } from './liveNight';

/** チーム戦リーグの観戦: タブは 4 つのまま、スタッツの最上部で「公式スタッツ｜Elo+」を切り替える。 */
test.use({ serviceWorkers: 'block' });

/** 2 つ目のディビジョンの試合: c001 と同じ中身で、ID・チーム・選手を別にする。 */
const secondDivision = (): unknown[] =>
  c001Rows().map((row) => JSON.parse(JSON.stringify(row).replaceAll('_lg_0_c001_', '_lg_1_c101_').replace(/"(AAAA|BBBB)"/gu, (_, t: string) => (t === 'AAAA' ? '"CCCC"' : '"DDDD"')).replace(/"oid":"/gu, '"oid":"z').replace(/"mid":"/gu, '"mid":"z')));

const LONG_NAME = 'W'.repeat(40);
const TWO_DIVISIONS = { lg_title: ['Aディビジョン', 'Bディビジョン'], lg_table: [['AAAA', 'BBBB'], ['CCCC', 'DDDD']] };

/**
 * 5 試合以上の選手がいるシングルス。A は格上 S に 1 勝 1 敗で、決着戦は 5 戦 3 勝 (両方のタグ)。
 * B3 は決着戦が 3 戦 3 勝 (接戦に強いは 4 戦から)。
 */
function taggedRows(): unknown[] {
  const games: [string, string, number, number][] = [
    ...Array.from({ length: 6 }, (): [string, string, number, number] => [LONG_NAME, 'S', 0, 2]),
    ['A', 'S', 1, 2],
    ['A', 'S', 2, 1],
    ['A', 'Q', 2, 1],
    ['A', 'Q', 2, 1],
    ['A', 'Q', 1, 2],
    ...[1, 1, 1, 0, 0].map((decider): [string, string, number, number] => ['A3', 'B3', decider, 2]),
  ];
  return games.map(([a, b, legsA, legsB], i) =>
    gameRow(`c1${String(i).padStart(2, '0')}`, 'AAAA', 'BBBB', 'sg01', [side('AAAA', [[`o${a}`, a]], legsA, 501, 30), side('BBBB', [[`o${b}`, b]], legsB, 501, 30)], { start: 1_800_000_000 + i }),
  );
}

async function openElo(page: Page, extra: Record<string, unknown>, rows: unknown[], { all = true }: { all?: boolean } = {}): Promise<void> {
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
  // 前のシーズンがないリーグ (1 季だけ) なので、通算への切替は出ない。
  await expect(page.getByRole('group', { name: '集計の範囲' })).toHaveCount(0);
  if (all) await page.getByRole('checkbox', { name: /全選手を表示/u }).check();
}

async function fitsAndPassesAxe(page: Page): Promise<void> {
  const controls = page.getByRole('tab').or(page.getByRole('group', { name: 'スタッツの種類' }).getByRole('button')).or(page.getByRole('group', { name: '集計の範囲' }).getByRole('button'));
  for (const width of [360, 320]) {
    await page.setViewportSize({ width, height: 780 });
    const cut = await controls.evaluateAll((els) => els.filter((el) => el.scrollWidth > el.clientWidth).map((el) => el.textContent));
    expect(cut, `${width}px`).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), `${width}px`).toBeLessThanOrEqual(0);
  }
  // axe は指定の 360×800 で確かめる (上の幅の確認は 320px で終わる)。
  await page.setViewportSize({ width: 360, height: 800 });
  const { violations } = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  expect(violations).toEqual([]);
  // 呼び出し側の続きの確認 (最後に 320px) のために、幅を戻す。
  await page.setViewportSize({ width: 320, height: 780 });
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
  // 既定の表示 (5 試合以上) のまま確認する。
  await openElo(page, TWO_DIVISIONS, [...taggedRows(), ...secondDivision()], { all: false });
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
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  expect((await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()).violations).toEqual([]);
});

test('並び替えの 4 ボタンは 360px / 320px / 390px / デスクトップで横 1 列 (4 等分)、選手名検索は順位を変えずに絞る', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await openElo(page, TWO_DIVISIONS, [...taggedRows(), ...secondDivision()], { all: false });
  const sorts = page.getByRole('group', { name: '並び替え' }).getByRole('button');
  await expect(sorts).toHaveText(['総合Elo', 'ジャイアントキラー', '勝負強さ', '対戦強度']);
  for (const width of [360, 320, 390, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    const boxes = await sorts.evaluateAll((els) => els.map((el) => ({ ...(el.getBoundingClientRect().toJSON() as DOMRect), cut: el.scrollWidth - el.clientWidth })));
    expect(new Set(boxes.map((box) => box.y)).size, `${width}px top`).toBe(1);
    expect(new Set(boxes.map((box) => box.height)).size, `${width}px height`).toBe(1);
    expect(Math.max(...boxes.map((box) => box.width)) - Math.min(...boxes.map((box) => box.width)), `${width}px width`).toBeLessThan(1);
    expect(boxes[0].height, `${width}px`).toBeGreaterThanOrEqual(44);
    // 長いラベルは「ジャイアント / キラー」で折り返す (語の途中で割れない)。
    const [first, second] = await sorts.nth(1).evaluate((el) =>
      [...el.querySelector('span')!.childNodes]
        .filter((node) => node.nodeType === Node.TEXT_NODE)
        .map((node) => {
          const range = document.createRange();
          range.selectNodeContents(node);
          return [...range.getClientRects()].map((rect) => rect.top);
        }),
    );
    expect([first.length, second.length], `${width}px label`).toEqual([1, 1]);
    // 狭い幅では 2 行。
    if (width < 500) expect(second[0], `${width}px label`).toBeGreaterThan(first[0]);
    expect(Math.max(...boxes.map((box) => box.cut)), `${width}px cut`).toBeLessThanOrEqual(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), `${width}px`).toBeLessThanOrEqual(0);
  }
  await page.setViewportSize({ width: 360, height: 800 });

  const rows = page.getByTestId('moneyball-row');
  const all = await rows.count();
  const second = rows.nth(1);
  const name = (await second.locator('.moneyball-name > :first-child').textContent())!;
  const rank = (await second.locator('.moneyball-rank').textContent())!;
  expect(rank).not.toBe('1');
  const input = page.getByRole('searchbox', { name: '選手名で検索' });
  await input.fill(name);
  await expect(rows.filter({ has: page.getByRole('button', { name, exact: true }) }).locator('.moneyball-rank')).toHaveText(rank);
  expect(await rows.count()).toBeLessThan(all);
  expect((await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()).violations).toEqual([]);
  await page.getByRole('button', { name: '検索をクリア' }).click();
  await expect(rows).toHaveCount(all);
});

test('タグは新しいしきい値で付き、空白のない長い名前でも横にはみ出さない (360px / 320px)', async ({ page }) => {
  await openElo(page, {}, taggedRows(), { all: false });
  const row = (name: string) => page.getByTestId('moneyball-row').filter({ has: page.getByRole('button', { name, exact: true }) });
  await expect(row('A').locator('.badge')).toHaveText(['ジャイアントキラー', '接戦に強い']);
  await expect(row('B3')).toHaveCount(1);
  await expect(row('B3')).not.toContainText('接戦に強い');
  await expect(row(LONG_NAME)).toHaveCount(1);
  await fitsAndPassesAxe(page);
  // はみ出しはページ側で切り取られるので、行そのものも確かめる (最後に 320px のまま)。
  expect(await page.getByTestId('moneyball-row').evaluateAll((rows) => rows.filter((li) => li.scrollWidth > li.clientWidth).length)).toBe(0);
});

test('オフライン: 保存した結果の案内だけを出し、エラーの警告を重ねない', async ({ page }) => {
  await openElo(page, {}, c001Rows());
  await expect(page.getByTestId('moneyball-row')).toHaveCount(8);
  await page.route(/\/api\/v1\//u, (route) => route.abort());
  await page.getByRole('button', { name: '最新の情報を取得' }).click();
  const stats = page.getByTestId('moneyball-stats');
  await expect(page.getByTestId('moneyball-stale')).toContainText('最新とは限りません');
  await expect(stats.locator('.notice.warn')).toHaveCount(0);
  // 画面側の取得エラー (赤) も重ねない。ほかのタブでは出す。
  await expect(page.locator('.notice.danger')).toHaveCount(0);
  await expect(page.getByTestId('moneyball-row')).not.toHaveCount(0);
});

test('ディビジョンが 1 つ: 絞り込みを出さない (360px / 320px)', async ({ page }) => {
  await openElo(page, {}, c001Rows());
  await expect(page.getByTestId('moneyball-row')).toHaveCount(8);
  await expect(page.getByRole('combobox', { name: 'ディビジョン' })).toHaveCount(0);
  await expect(page.getByTestId('moneyball-row').first()).not.toContainText('Division');
  await fitsAndPassesAxe(page);
});


/** 直近 4 シーズン (新しい順)。最新は進行中、ほかは終了。 */
const SEASONS = [
  ['t_s4', '2026 ATDO DARTS LEAGUE 3rd', 30, 1_790_000_400],
  ['t_s3', '2026 ATDO DARTS LEAGUE 2nd', 40, 1_790_000_300],
  ['t_s2', '2026 ATDO DARTS LEAGUE 1st', 40, 1_790_000_200],
  ['t_s1', '2025 ATDO DARTS LEAGUE 4th', 40, 1_790_000_100],
] as const;

/**
 * 2 つのディビジョン。t_s3 では A ディビジョンの a1 が B ディビジョンでも 3 ゲーム出る (昇降格の橋渡し)。
 * また、t_s3 だけに出る old1 は、最新のシーズンには出ない (最終: 2026 2nd)。
 */
function seasonRows(id: string): unknown[] {
  const second = id === 't_s3' ? JSON.parse(JSON.stringify(secondDivision()).replaceAll('"za1"', '"a1"').replaceAll('"za3"', '"old1"').replace(/"oname":"A3"/gu, '"oname":"OLD1"')) : secondDivision();
  return JSON.parse(JSON.stringify([...c001Rows(), ...(second as unknown[])]).replaceAll(TDID, id));
}

async function openCumulative(page: Page, { all = true, log = [] as string[] } = {}): Promise<void> {
  await serveNight(page);
  const json = (body: unknown) => ({ contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(body) });
  await page.route(/\/api\/v1\/league\/tournament\/list\?/u, (route) => route.fulfill(json({ result: 0, league: { lgid: 'lg_l3hI_3397', title: 'ATDO' }, list: SEASONS.map(([tdid, title, status, createTime]) => ({ tdid, lgid: 'lg_l3hI_3397', title, status, t_date: 0, createTime })) })));
  await page.route(/\/api\/v1\/tournament\/get\?/u, (route) => {
    const id = new URL(route.request().url()).searchParams.get('tdid');
    const season = SEASONS.find(([tdid]) => tdid === id) ?? SEASONS[0];
    return route.fulfill(json(tournamentDoc({}, { tdid: season[0], lgid: 'lg_l3hI_3397', title: season[1], status: season[2], ...TWO_DIVISIONS })));
  });
  await page.route(/\/api\/v1\/match\/list\?.*_lg_/u, (route) => route.fulfill(json(list(seasonRows(new URL(route.request().url()).searchParams.get('tdid') ?? 't_s4')))));
  // 通算の照合は、出場した全チームの名簿がそろったシーズンだけ (liveNight の名簿は 2 チーム分)。
  await page.route(/\/api\/v1\/team\/player\/list\?/u, (route) => route.fulfill(json({ result: 0, list: ['AAAA', 'BBBB', 'CCCC', 'DDDD'].map((tpid) => ({ tpid, oid: `r${tpid}`, oname: `R ${tpid}` })) })));
  page.on('request', (request) => {
    const url = new URL(request.url());
    const id = url.searchParams.get('tdid');
    if (id?.startsWith('t_s')) log.push(`${url.pathname.split('/').pop()}:${id}`);
  });
  await page.goto('/');
  await page.getByRole('group', { name: 'よく使われるリーグ' }).getByRole('button', { name: 'ATDO' }).click();
  await page.getByRole('tab', { name: 'スタッツ' }).click();
  await page.getByRole('group', { name: 'スタッツの種類' }).getByRole('button', { name: 'Elo+' }).click();
  await expect(page.getByTestId('moneyball-division-averages')).toBeVisible({ timeout: 30_000 });
  if (all) await page.getByRole('checkbox', { name: /全選手を表示/u }).check();
}

test('通算（直近4季）が初期表示: 連結なら総合順位の注記とディビジョン平均、今期未出場の選手には最終出場、今シーズンへ切り替えられる', async ({ page }) => {
  await openCumulative(page);
  const scope = page.getByRole('group', { name: '集計の範囲' });
  await expect(scope.getByRole('button', { name: '通算（直近4季）' })).toHaveAttribute('aria-pressed', 'true');
  const stats = page.getByTestId('moneyball-stats');
  await expect(stats).toContainText('直近4シーズン通算（昇降格連動・参考指標）');
  await expect(page.getByTestId('moneyball-division-averages')).toHaveText(/^A平均 \d+ \/ B平均 \d+$/u);
  const old = page.getByTestId('moneyball-row').filter({ hasText: 'OLD1' });
  await expect(old).toContainText('最終: 2026 2nd');
  // 今期に出た選手には付かない。
  await expect(page.getByTestId('moneyball-row').filter({ hasText: 'B1' }).first()).not.toContainText('最終:');
  // 今期未出場の選手も、名前から Elo+ のカードを開ける (今期の成績や選手ページはない)。
  await old.getByRole('button', { name: 'OLD1' }).click();
  const sheet = page.getByRole('dialog', { name: 'OLD1' });
  await expect(sheet.getByTestId('moneyball-card')).toContainText('通算Elo');
  await expect(sheet.getByTestId('moneyball-last-season')).toContainText('最終出場: 2026 2nd');
  await expect(sheet.getByTestId('player-card')).toHaveCount(0);
  // シートが開くアニメーションの途中は色が薄いので、終わってから検査する。
  await page.evaluate(() => Promise.all(document.getAnimations().map((animation) => animation.finished)));
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  await page.keyboard.press('Escape');
  await expect(sheet).toHaveCount(0);
  // 今シーズン (Phase 1 の表示) に切り替える。
  await scope.getByRole('button', { name: '今シーズン' }).click();
  await expect(stats).toContainText('別ディビジョンの値は比較できません');
  await expect(page.getByTestId('moneyball-division-averages')).toHaveCount(0);
  await expect(page.getByTestId('moneyball-row')).toHaveCount(16);
  await expect(page.getByTestId('moneyball-row').filter({ hasText: 'OLD1' })).toHaveCount(0);
});

test('通算の選手カード: 4 シーズンの推移 (シーズン境界の線) と、最終出場のチーム・ディビジョン', async ({ page }) => {
  await openCumulative(page, { all: false });
  await page.getByTestId('moneyball-row').first().getByRole('button').click();
  const card = page.getByTestId('moneyball-card');
  await expect(card).toContainText('通算Elo');
  await expect(page.getByTestId('moneyball-last-season')).toContainText('最終出場: 2026 3rd');
  await expect(card.locator('svg.pc-spark line.break')).toHaveCount(3);
});

test('360×800: 通算でも 1 位がスクロールなしで画面内にあり、切替は 1 行、横はみ出し 0・axe 違反 0', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await openCumulative(page, { all: false });
  await page.evaluate(() => window.scrollTo(0, 0));
  const first = page.getByTestId('moneyball-row').first();
  expect(
    await first.evaluate((row) => {
      const box = row.getBoundingClientRect();
      return box.bottom <= window.innerHeight && row.contains(document.elementFromPoint(box.left + box.width / 2, box.bottom - 2));
    }),
  ).toBe(true);
  // 実機は字幅が広く、1 位の内訳が 2 行に折り返す: 内訳の幅を狭めて 2 行にしても、固定ナビの上に収まる。
  const wrap = await page.addStyleTag({ content: '.moneyball-sub { max-width: 180px; }' });
  const item = (await first.locator('.moneyball-sub > span').first().boundingBox())!;
  expect((await first.locator('.moneyball-sub').boundingBox())!.height).toBeGreaterThan(item.height * 1.5);
  const navTop = (await page.locator('.tab-bar').boundingBox())!.y;
  const rowBox = (await first.boundingBox())!;
  expect(rowBox.y + rowBox.height, `row bottom ${rowBox.y + rowBox.height}, nav top ${navTop}`).toBeLessThanOrEqual(navTop);
  await wrap.evaluate((style) => (style as Element).remove());
  const buttons = await Promise.all(['通算（直近4季）', '今シーズン'].map(async (name) => (await page.getByRole('group', { name: '集計の範囲' }).getByRole('button', { name }).boundingBox())!));
  expect(buttons[0].y).toBe(buttons[1].y);
  expect(buttons[0].height).toBeGreaterThanOrEqual(44);
  await fitsAndPassesAxe(page);
});

test('過去シーズンは端末に残り、二度目の表示では n01 に聞かない。オフラインでも保存した通算を出す', async ({ page }) => {
  const log: string[] = [];
  await openCumulative(page, { log });
  for (const id of ['t_s1', 't_s2', 't_s3']) expect(log.filter((entry) => entry.endsWith(`:${id}`)).length, id).toBeGreaterThan(0);
  expect(log.filter((entry) => entry.endsWith(':t_s4')).length).toBeGreaterThan(0);
  // 保存の完了を待ってから、もう一度開く。
  await page.waitForTimeout(500);
  log.length = 0;
  await page.goto('/');
  // 選んだリーグは覚えている (すでに開いていれば、選び直さない)。
  const pick = page.getByRole('group', { name: 'よく使われるリーグ' }).getByRole('button', { name: 'ATDO' });
  const statsTab = page.getByRole('tab', { name: 'スタッツ' });
  await pick.or(statsTab).first().waitFor();
  if (await pick.isVisible()) await pick.click();
  await statsTab.click();
  await page.getByRole('group', { name: 'スタッツの種類' }).getByRole('button', { name: 'Elo+' }).click();
  await expect(page.getByTestId('moneyball-division-averages')).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => log.includes('stats:t_s4')).toBe(true);
  await expect(page.getByTestId('moneyball-stale')).toHaveCount(0);
  for (const id of ['t_s1', 't_s2', 't_s3']) expect(log.filter((entry) => entry.endsWith(`:${id}`)), id).toEqual([]);
  // オフライン: 最新を取りに行けなくても、保存した結果を案内つきで出し、エラーの警告は重ねない。
  await page.route(/\/api\/v1\//u, (route) => route.abort());
  await page.getByRole('button', { name: '最新の情報を取得' }).click();
  await expect(page.getByTestId('moneyball-stale')).toContainText('最新とは限りません');
  await expect(page.getByTestId('moneyball-stats').locator('.notice.warn')).toHaveCount(0);
  await expect(page.locator('.notice.danger')).toHaveCount(0);
  await page.getByRole('tab', { name: '順位' }).click();
  await expect(page.locator('.notice.danger')).not.toHaveCount(0);
  await page.getByRole('tab', { name: 'スタッツ' }).click();
  await expect(page.getByTestId('moneyball-row')).not.toHaveCount(0);
});

test('Elo算出定義: 解説と計算式を出し、閉じる・Escape・背景で閉じる (320px・360px・390px は縦積み、768px 以上は 2 列)', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await openCumulative(page, { all: false });
  const button = page.getByRole('button', { name: 'Elo算出定義' });
  await expect(button).toHaveAttribute('aria-haspopup', 'dialog');
  const box = (await button.boundingBox())!;
  expect(box.height).toBeGreaterThanOrEqual(44);
  // 切替と同じ行にある (行を増やさない)。
  expect(box.y).toBe((await page.getByRole('button', { name: '今シーズン' }).boundingBox())!.y);

  const dialog = page.getByRole('dialog', { name: 'Elo算出定義' });
  const easy = dialog.getByRole('region', { name: '解説', exact: true });
  const formula = dialog.getByRole('region', { name: '計算式', exact: true });
  const overflow = (): Promise<number[]> =>
    page.evaluate(() => [document.documentElement.scrollWidth - window.innerWidth, ...[...document.querySelectorAll('.sheet.elo-help .sheet-body')].map((el) => el.scrollWidth - el.clientWidth)]);
  // 開くアニメーション中でもずれないように、2 つの枠は同時に測る。
  const boxes = (): Promise<DOMRect[]> => dialog.locator('section').evaluateAll((els) => els.map((el) => el.getBoundingClientRect().toJSON() as DOMRect));
  await button.click();
  await expect(easy).toContainText('+24');
  await expect(easy).toContainText('A 1575 / B 1500 / C 1425');
  await expect(easy).toContainText('1520 → 1522.75');
  await expect(formula).toContainText('K_eff = 32 / N');
  const stacked = await boxes();
  expect(stacked[1].y).toBeGreaterThanOrEqual(stacked[0].y + stacked[0].height);
  expect(Math.max(...(await overflow()))).toBeLessThanOrEqual(0);
  expect(await page.evaluate(() => getComputedStyle(document.body).overflow)).toBe('hidden');
  const { violations } = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  expect(violations).toEqual([]);
  // 最後まで中でスクロールして読める。
  await formula.getByText('重み付けした平均。').last().scrollIntoViewIfNeeded();
  await expect(formula.getByText('重み付けした平均。').last()).toBeInViewport();

  await dialog.getByRole('button', { name: '閉じる' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(button).toBeFocused();
  await button.click();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await button.click();
  await page.mouse.click(4, 4);
  await expect(dialog).toHaveCount(0);
  await fitsAndPassesAxe(page);

  for (const size of [
    { width: 390, height: 844 },
    { width: 320, height: 640 },
  ]) {
    await page.setViewportSize(size);
    await button.click();
    await expect(formula).toBeVisible();
    const narrow = await boxes();
    expect(narrow[1].y).toBeGreaterThanOrEqual(narrow[0].y + narrow[0].height);
    expect(Math.max(...(await overflow()))).toBeLessThanOrEqual(0);
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
  }

  await page.setViewportSize({ width: 768, height: 800 });
  await button.click();
  await expect(formula).toBeVisible();
  const columns = await boxes();
  expect(columns[1].x).toBeGreaterThanOrEqual(columns[0].x + columns[0].width);
  expect(columns[1].y).toBe(columns[0].y);
  expect(Math.max(...(await overflow()))).toBeLessThanOrEqual(0);
});

/** よく使われるリーグ以外 (検索・リンクで開いたリーグ) の `lgid`。 */
const OTHER_LEAGUE = 'lg_Any0_0001';

interface OtherSeason {
  id: string;
  title: string;
  status: number;
  rows: unknown[];
  doc?: Record<string, unknown>;
}

/** 任意のリーグをリンクで開き、スタッツまで進む。戻り値は n01 に聞いたシーズンごとの記録。 */
async function openLeague(page: Page, seasons: OtherSeason[]): Promise<string[]> {
  const log: string[] = [];
  await serveNight(page);
  const json = (body: unknown) => ({ contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(body) });
  const seasonOf = (url: string) => {
    const id = new URL(url).searchParams.get('tdid');
    const season = seasons.find((entry) => entry.id === id) ?? seasons[0];
    log.push(`${new URL(url).pathname.split('/').pop()}:${season.id}`);
    return season;
  };
  await page.route(/\/api\/v1\/league\/tournament\/list\?/u, (route) =>
    route.fulfill(json({ result: 0, league: { lgid: OTHER_LEAGUE, title: 'Any League' }, list: seasons.map(({ id, title, status }, i) => ({ tdid: id, lgid: OTHER_LEAGUE, title, status, t_date: 0, createTime: 1_790_000_900 - i * 100 })) })),
  );
  await page.route(/\/api\/v1\/tournament\/get\?/u, (route) => {
    const { id, title, status, doc } = seasonOf(route.request().url());
    return route.fulfill(json(tournamentDoc({}, { tdid: id, lgid: OTHER_LEAGUE, title, status, ...doc })));
  });
  await page.route(/\/api\/v1\/match\/list\?.*_lg_/u, (route) => route.fulfill(json(list(seasonOf(route.request().url()).rows))));
  await page.route(/\/api\/v1\/team\/player\/list\?/u, (route) => {
    const { doc } = seasonOf(route.request().url());
    const teams = (doc?.entry_list as { tpid: string }[] | undefined)?.map(({ tpid }) => tpid) ?? ['AAAA', 'BBBB', 'CCCC', 'DDDD'];
    return route.fulfill(json({ result: 0, list: teams.map((tpid) => ({ tpid, oid: `r${tpid}`, oname: `R ${tpid}` })) }));
  });
  await page.route(/\/api\/v1\/tournament\/stats\?/u, (route) => {
    const { doc } = seasonOf(route.request().url());
    const teams = doc?.entry_list as { tpid: string }[] | undefined;
    // 出場チームを差し替えたときは、個人成績もそのチームのものにする (既定は liveNight の値)。
    return teams ? route.fulfill(json({ result: 0, stats: Object.fromEntries(teams.map(({ tpid }) => [`r${tpid}`, { tpid, score: 6600, darts: 330, leg: 24, winLeg: 12 }])) })) : route.fallback();
  });
  await page.goto(`/#/watch?l=${OTHER_LEAGUE}`);
  await page.getByRole('tab', { name: 'スタッツ' }).click();
  return log;
}

const rowsOf = (id: string, rows: unknown[] = c001Rows()): unknown[] => JSON.parse(JSON.stringify(rows).replaceAll(TDID, id));
/** 終了したシーズンに残る、未終了のゲームと、片側のメンバーがいないゲーム (不戦・公式手入力)。 */
const leftovers = [
  gameRow('c002', 'CCCC', 'DDDD', 'sg01', [side('CCCC', [['c1', 'C1']], 0, 100, 6), side('DDDD', [['d1', 'D1']], 0, 100, 6)], { start: 1_800_000_500, finished: false }),
  gameRow('c002', 'CCCC', 'DDDD', 'sg02', [side('CCCC', [['c1', 'C1']], 2, 1002, 60), side('DDDD', [], 0, 0, 0)], { start: 1_800_000_600 }),
];

test('任意のチーム戦リーグ (3 季・部門 1 つ): 実際の季数で通算し、軽微な欠けのある終了済みの季も保存して二度目は聞かない', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  const log = await openLeague(page, [
    { id: 't_o3', title: '2026 Any League 後期', status: 30, rows: rowsOf('t_o3') },
    { id: 't_o2', title: '2026 Any League 中期', status: 40, rows: rowsOf('t_o2', [...c001Rows(), leftovers[0]]) },
    { id: 't_o1', title: '2026 Any League 前期', status: 40, rows: rowsOf('t_o1', [...c001Rows(), ...leftovers]) },
  ]);
  const elo = page.getByRole('group', { name: 'スタッツの種類' }).getByRole('button', { name: 'Elo+' });
  await elo.click();
  const stats = page.getByTestId('moneyball-stats');
  await expect(stats).toContainText('直近3シーズン通算（参考指標）', { timeout: 30_000 });
  await expect(page.getByRole('group', { name: '集計の範囲' }).getByRole('button')).toHaveText(['通算（直近3季）', '今シーズン']);
  // 部門が 1 つ: 昇降格の説明・部門の絞り込み・平均の行は出さない。
  await expect(stats).not.toContainText('昇降格連動');
  await expect(page.getByRole('combobox', { name: 'ディビジョン' })).toHaveCount(0);
  await expect(page.getByTestId('moneyball-division-averages')).toHaveCount(0);
  await expect(page.getByTestId('moneyball-row').first()).toBeInViewport();
  await fitsAndPassesAxe(page);

  for (const id of ['t_o2', 't_o1']) expect(log.filter((entry) => entry.endsWith(id)).length, id).toBeGreaterThan(0);
  await page.waitForTimeout(500);
  log.length = 0;
  await page.reload();
  await page.getByRole('tab', { name: 'スタッツ' }).click();
  await elo.click();
  await expect(stats).toContainText('直近3シーズン通算（参考指標）', { timeout: 30_000 });
  // 保存した結果から、今季を読み直した結果に替わる (計算まで終わった) のを待つ。
  await expect.poll(() => log.some((entry) => entry.endsWith('stats:t_o3'))).toBe(true);
  await expect(page.getByTestId('moneyball-stale')).toHaveCount(0);
  expect(log.filter((entry) => !entry.endsWith('t_o3'))).toEqual([]);
});

test('360×800: ディビジョンが 9 つ (TDO の形) でタグが折り返しても、1 位は固定ナビの上に収まる', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  // 部門ごとに c001 と同じ中身の試合を置く。a1 は次の季に隣の部門でも出る (昇降格の橋渡し)。
  const letters = ['AA (水)', 'AB (水)', 'AC (水)', 'AD (火)', 'AE (火)', 'AF (火)', 'BA (月)', 'BB (月)', 'BC (月)'];
  const doc = {
    lg_title: letters.map((name) => `Division ${name}`),
    lg_table: letters.map((_, d) => [`A${d}`, `B${d}`]),
    entry_list: letters.flatMap((_, d) => [`A${d}`, `B${d}`].map((tpid) => ({ tpid, name: tpid }))),
  };
  const rows = (id: string, shift: number) =>
    letters.flatMap((_, d) => rowsOf(id, JSON.parse(JSON.stringify(c001Rows()).replaceAll('_lg_0_c001_', `_lg_${d}_c${d}01_`).replaceAll('AAAA', `A${d}`).replaceAll('BBBB', `B${d}`).replace(/"oid":"/gu, `"oid":"p${(d + shift) % letters.length}`).replace(/"mid":"/gu, `"mid":"m${d}`))));
  await openLeague(page, [
    { id: 't_n2', title: 'TDO 2026/2nd', status: 30, rows: rows('t_n2', 0), doc },
    { id: 't_n1', title: 'TDO 2026/1st', status: 40, rows: rows('t_n1', 1), doc },
  ]);
  await page.getByRole('group', { name: 'スタッツの種類' }).getByRole('button', { name: 'Elo+' }).click();
  await expect(page.getByTestId('moneyball-division-averages')).toContainText('BC (月)平均', { timeout: 30_000 });
  // タグが 2 行になる 1 位 (実データの TDA・TDO と同じ高さ)。
  await page.addStyleTag({ content: '.moneyball-list li:first-child { min-height: 66px; }' });
  await page.evaluate(() => window.scrollTo(0, 0));
  const row = (await page.getByTestId('moneyball-row').first().boundingBox())!;
  const nav = (await page.locator('.tab-bar').boundingBox())!;
  expect(row.y + row.height, `row bottom ${row.y + row.height}, nav top ${nav.y}`).toBeLessThanOrEqual(nav.y);
});

for (const [name, season] of [
  ['個人戦のリーグ', { rows: [gameRow('c001', 'AAAA', 'BBBB', 'sg01', [side('AAAA', [], 2, 1002, 60), side('BBBB', [], 1, 900, 60)])], doc: { team_games: 0 } }],
  ['終了した試合がまだないチーム戦リーグ', { rows: [] }],
  ['開催前のチーム戦リーグ', { rows: [], status: 20 }],
] as const)
  test(`${name}: 「公式スタッツ｜Elo+」の切替を出さず、エラーも出さない`, async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    const log = await openLeague(page, [{ id: 't_p1', title: '2026 Any League', status: 'status' in season ? season.status : 30, rows: rowsOf('t_p1', [...season.rows]), ...('doc' in season ? { doc: season.doc } : {}) }]);
    if ('status' in season) await expect(page.getByText('このシーズンは受付中です。')).toBeVisible();
    else {
      await expect(page.getByTestId('stats-tab')).toBeVisible();
      await expect.poll(() => log.includes('list:t_p1')).toBe(true);
    }
    await expect(page.getByRole('group', { name: 'スタッツの種類' })).toHaveCount(0);
    await expect(page.getByTestId('moneyball-stats')).toHaveCount(0);
    await expect(page.locator('.notice.danger')).toHaveCount(0);
    expect(errors).toEqual([]);
  });
