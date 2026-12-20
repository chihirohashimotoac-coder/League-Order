import { expect, test, type Page } from '@playwright/test';
import { N01_API_BASE_URL } from '../src/integrations/n01/endpoints';
import { serveNight } from './liveNight';
import { serveN01Canned } from './cannedN01';
import { expectNoAxeViolations, waitForRest } from './axe';

/**
 * 観戦ヘッダーと観戦対象の選択画面 (UI/UX 刷新 第 2 フェーズ PR 1: U-06・U-07・U-14・U-16・U-21)。
 * - ヘッダー: 見ている対象を文字で出し、「変更」はそれと別のボタン。シーズンは別のドロップダウン。
 * - 選択画面: 1023px 以下は全画面、1024px 以上は中央のダイアログ。Esc で閉じ、フォーカスは「変更」に戻る。
 *   開いている間は後ろの画面がスクロールしない。
 * - タブ: リーグも大会も「試合・結果」。
 * - 注目選手の試合: 0 人でも入口があり、登録方法を案内する。
 * fixture の n01 だけ (ライブの n01 には接続しない)。
 */

test.use({ serviceWorkers: 'block' });

const LONG = 'とても長い名前のダーツリーグ 2026 年度 秋季 オープン ディビジョン 1 ・ 東日本ブロック予選会場 A';

async function openAtdo(page: Page): Promise<string[]> {
  const log = await serveNight(page);
  await page.goto('/#/watch');
  await page.getByRole('group', { name: 'よく使われるリーグ' }).getByRole('button', { name: 'ATDO' }).click();
  await expect(page.getByTestId('watch-head')).toBeVisible();
  return log;
}

const noSidewaysScroll = async (page: Page, label: string): Promise<void> => {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), label).toBeLessThanOrEqual(1);
};

const change = (page: Page) => page.getByRole('button', { name: /^見るものを変更/ });
const picker = (page: Page) => page.getByRole('dialog', { name: '観戦するリーグ・大会を選ぶ' });

test('ヘッダー: 対象を文字で出し、「変更」とシーズンを分ける。タブは「試合・結果」', async ({ page }) => {
  await openAtdo(page);
  const head = page.getByTestId('watch-head');
  await expect(head.getByRole('heading', { name: 'ATDO', level: 2 })).toBeVisible();
  await expect(head).toContainText('リーグ');
  // 「変更」は対象の名前とは別のボタン (名前は押す部品ではない)。
  await expect(change(page)).toHaveText('変更');
  await expect(change(page)).toHaveAccessibleName('見るものを変更 (現在 ATDO)');
  await expect(head.getByRole('heading', { name: 'ATDO' }).locator('xpath=ancestor-or-self::button')).toHaveCount(0);
  // シーズンは別のドロップダウン。
  const season = page.getByRole('combobox', { name: 'シーズン' });
  await expect(season).toBeVisible();
  await expect(head.getByTestId('season-label')).toContainText('Test League 1st');
  expect(await change(page).evaluate((button, select) => button.contains(select as Node), await season.elementHandle())).toBe(false);
  await expect(page.getByRole('tab')).toHaveText(['ライブ', '試合・結果', '順位', 'スタッツ']);
});

test('大会: タブは同じく「試合・結果」、ヘッダーは「大会」', async ({ page }) => {
  await serveN01Canned(page);
  await page.goto('/#/watch?k=t_Tour_0001');
  const head = page.getByTestId('watch-head');
  await expect(head.getByRole('heading', { name: 'Autumn Open', level: 2 })).toBeVisible();
  await expect(head).toContainText('大会');
  await expect(page.getByRole('combobox', { name: 'シーズン' })).toHaveCount(0);
  await expect(page.getByRole('tab', { name: '試合・結果' })).toBeVisible();
  await expect(page.getByRole('tab', { name: '試合', exact: true })).toHaveCount(0);
});

for (const [width, kind] of [
  [320, 'full'],
  [1023, 'full'],
  [1024, 'dialog'],
  [1440, 'dialog'],
] as const) {
  test(`選択画面 ${width}px: ${kind === 'full' ? '全画面' : '中央のダイアログ'}。Esc で閉じてフォーカスは「変更」へ、後ろはスクロールしない`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await openAtdo(page);
    await change(page).click();
    const dialog = picker(page);
    await expect(dialog).toBeVisible();
    await expect(dialog).toBeFocused();
    await waitForRest(page);
    const box = (await dialog.boundingBox())!;
    if (kind === 'full') {
      expect(box.x).toBe(0);
      expect(box.y).toBe(0);
      expect(box.width).toBe(width);
      expect(box.height).toBe(800);
    } else {
      expect(box.width).toBeLessThanOrEqual(720);
      expect(Math.abs(box.x + box.width / 2 - width / 2)).toBeLessThanOrEqual(1);
      expect(box.y).toBeGreaterThan(0);
      expect(box.y + box.height).toBeLessThan(800);
    }
    await noSidewaysScroll(page, `${width}px open`);
    // 後ろの画面はスクロールしない。選択画面の中は、収まらなければスクロールする。
    expect(await page.evaluate(() => getComputedStyle(document.documentElement).overflowY)).toBe('hidden');
    const body = dialog.locator('.sheet-body');
    expect(await body.evaluate((element) => getComputedStyle(element).overflowY)).toBe('auto');
    // Tab は選択画面の中を回る。
    for (let i = 0; i < 30; i += 1) {
      await page.keyboard.press('Tab');
      expect(await dialog.evaluate((element) => element.contains(document.activeElement))).toBe(true);
    }
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(change(page)).toBeFocused();
    expect(await page.evaluate(() => getComputedStyle(document.documentElement).overflowY)).not.toBe('hidden');
  });
}

test('1023px と 1024px の切り替え: 開いたまま幅を変えても、全画面とダイアログが入れ替わる', async ({ page }) => {
  await page.setViewportSize({ width: 1023, height: 800 });
  await openAtdo(page);
  await change(page).click();
  const dialog = picker(page);
  await expect(dialog).not.toHaveClass(/\bmodal\b/u);
  await page.setViewportSize({ width: 1024, height: 800 });
  await expect(dialog).toHaveClass(/\bmodal\b/u);
  await page.setViewportSize({ width: 1023, height: 800 });
  await expect(dialog).not.toHaveClass(/\bmodal\b/u);
});

test('選択画面: 直接選ぶ・一覧へ移る・検索するを分け、キーボードで選べる。別の形の対象を選んでもフォーカスは「変更」へ', async ({ page }) => {
  const log = await openAtdo(page);
  await change(page).click();
  const dialog = picker(page);
  await expect(dialog.getByRole('heading', { level: 3 })).toHaveText(['表示中・保存・連携', 'よく使われるリーグ', '一覧から探す', '名前・ID・URL で検索']);
  await expect(dialog.getByRole('region', { name: '表示中・保存・連携' }).getByRole('button')).toContainText(['ATDO']);
  await expect(dialog.getByRole('region', { name: '表示中・保存・連携' }).getByRole('button')).toContainText(['表示中']);
  await expect(dialog.getByRole('group', { name: 'n01 の一覧から探す' }).locator('.picker-row-title')).toHaveText(['n01オンライン', 'n01トーナメント', 'n01リーグ', '注目選手の試合']);
  // 開いただけでは何も読まない。
  const before = log.length;
  await page.waitForTimeout(300);
  expect(log.length).toBe(before);
  // キーボードで TDO を選ぶ。
  await dialog.getByRole('group', { name: 'よく使われるリーグ' }).getByRole('button', { name: 'TDO', exact: true }).focus();
  await page.keyboard.press('Enter');
  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId('watch-head').getByRole('heading', { level: 2 })).toHaveText('TDO');
  await expect(change(page)).toBeFocused();
});

test('リーグから大会へ選び替えても (「変更」が作り直されても)、フォーカスは新しい「変更」へ', async ({ page }) => {
  await serveN01Canned(page);
  await page.goto('/#/watch');
  await page.getByRole('group', { name: 'よく使われるリーグ' }).getByRole('button', { name: 'ATDO' }).click();
  await expect(page.getByTestId('watch-head')).toBeVisible();
  await change(page).click();
  await picker(page).getByRole('textbox', { name: 'リーグ・大会を検索' }).fill('t_Tour_0001');
  await page.keyboard.press('Enter');
  await expect(picker(page)).toHaveCount(0);
  await expect(page.getByTestId('watch-head')).toContainText('大会');
  await expect(change(page)).toBeFocused();
});

test('ID で選んだ大会も、ヘッダーは ID ではなく n01 の大会名', async ({ page }) => {
  await serveN01Canned(page);
  await page.goto('/#/watch');
  await page.getByRole('textbox', { name: 'リーグ・大会を検索' }).fill('t_Tour_0001');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('watch-target-name')).toHaveText('Autumn Open');
  await expect(change(page)).toHaveAccessibleName('見るものを変更 (現在 Autumn Open)');
});

test('ブラウザの戻る・進むで画面が変わったら、選択画面は閉じる (後ろのスクロールも戻る)', async ({ page }) => {
  await openAtdo(page);
  await change(page).click();
  await picker(page).getByTestId('browse-entries').getByRole('button', { name: /n01オンライン/ }).click();
  await expect(picker(page)).toHaveCount(0);
  await page.goBack();
  await expect(page.getByTestId('watch-head')).toBeVisible();
  await change(page).click();
  await expect(picker(page)).toBeVisible();
  await page.goForward();
  await expect(picker(page)).toHaveCount(0);
  expect(await page.evaluate(() => getComputedStyle(document.documentElement).overflow)).not.toBe('hidden');
  // 「変更」がない画面へ移ったときは、移った先の「戻る」へ (フォーカスを失わない)。
  await expect(page.getByTestId('browse-back')).toBeFocused();
});

test('注目選手が 0 人: 入口と登録方法「スタッツ → 選手 → ☆」が出て、開ける', async ({ page }) => {
  await openAtdo(page);
  await expect(page.getByTestId('followed-entry')).toHaveCount(0); // 観戦画面の下の入口は従来どおり (U-10 で扱う)
  await change(page).click();
  const entry = picker(page).getByTestId('picker-followed');
  await expect(entry).toContainText('注目選手の試合');
  await expect(entry).toContainText('スタッツ → 選手 → ☆');
  await entry.click();
  await expect(page.getByTestId('followed-view')).toBeVisible();
  await expect(page.getByTestId('followed-back')).toBeFocused();
  await expect(page.getByTestId('followed-none')).toContainText('スタッツ → 選手 → ☆');
  expect(page.url()).toContain('f=1');
  await page.getByTestId('followed-back').click();
  await expect(page.getByTestId('watch-head').getByRole('heading', { name: 'ATDO' })).toBeVisible();
});

for (const width of [320, 375, 390, 600, 768, 1023, 1024, 1280, 1440]) {
  test(`長い名前 ${width}px: ヘッダーも選択画面も横にはみ出さず、名前は 2 行まで (全文は見出しの文字・ツールチップ・選択画面に)`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await serveN01Canned(page, undefined, (operation) => (operation === 'league/list' ? { result: 0, list: [{ lgid: 'lg_Long_0001', title: LONG }] } : operation === 'tournament/list' ? { result: 0, list: [] } : null));
    await page.goto('/#/watch');
    await page.getByRole('textbox', { name: 'リーグ・大会を検索' }).fill('とても長い');
    await page.getByRole('button', { name: '検索', exact: true }).click();
    await page.getByTestId('league-hits-league').getByRole('button').first().click();
    const name = page.getByTestId('watch-target-name');
    await expect(name).toHaveText(LONG);
    await expect(name).toHaveAttribute('title', LONG);
    await expect(page.getByTestId('watch-head').getByRole('heading', { level: 2, name: LONG })).toBeVisible();
    const box = (await name.boundingBox())!;
    expect(box.x + box.width).toBeLessThanOrEqual(width);
    const lineHeight = await name.evaluate((element) => parseFloat(getComputedStyle(element).lineHeight));
    expect(box.height).toBeLessThanOrEqual(lineHeight * 2 + 1);
    await expect(change(page)).toBeInViewport();
    await noSidewaysScroll(page, `${width}px watch`);
    await change(page).click();
    await expect(picker(page).getByRole('region', { name: '表示中・保存・連携' })).toContainText(LONG);
    await noSidewaysScroll(page, `${width}px picker`);
  });
}

test('長い名前のリーグでも、ライブの残り点数は最初の画面に入る (スマホ)', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'スマホの最初の画面の確認 (liveNavigation.spec.ts と同じ条件)');
  await serveNight(page);
  await page.route(`${N01_API_BASE_URL}/**`, (route) => (route.request().url().includes('/league/list') ? route.fulfill({ json: { result: 0, list: [{ lgid: 'lg_l3hI_3397', title: LONG }] } }) : route.fallback()));
  await page.goto('/#/watch');
  await page.getByRole('textbox', { name: 'リーグ・大会を検索' }).fill('とても長い');
  await page.keyboard.press('Enter');
  await page.getByTestId('league-hits-league').getByRole('button').first().click();
  await expect(page.getByTestId('watch-target-name')).toHaveText(LONG);
  const left = page.getByTestId('focus-card').getByTestId('next-thrower');
  await expect(left).toContainText('256');
  await page.evaluate(() => window.scrollTo(0, 0));
  const box = (await left.boundingBox())!;
  const bar = (await page.locator('.tab-bar').boundingBox())!;
  expect(box.y + box.height).toBeLessThanOrEqual(bar.y);
});

for (const theme of ['sheet', 'stadium', 'clean'] as const) {
  test(`テーマ ${theme}: ヘッダーと選択画面が WCAG 2.1 AA を満たす`, async ({ page }, info) => {
    test.skip(info.project.name !== 'mobile' && theme !== 'sheet', '色の確認は 1 プロジェクトで足りる (既定テーマは両方)');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.addInitScript((value) => window.localStorage.setItem('league-order:theme', value), theme);
    await openAtdo(page);
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    // ライブのスコアボード (保護対象、今回は変えない) は、表示直後に axe が Leg タブの文字色を混ざった色で
    // 読むことがある (変更前の main でも同じ。PR に記載)。変えたヘッダー・タブ・選択画面を確かめるため、順位タブで見る。
    await page.getByRole('tab', { name: '順位', exact: true }).click();
    await expect(page.getByTestId('standings-tab')).toBeVisible();
    await expectNoAxeViolations(page, info);
    await change(page).click();
    await expect(picker(page)).toBeVisible();
    await expectNoAxeViolations(page, info);
  });
}

// ── 最終修正 (Codex 3 回目の指摘): 表示名・表示中の区別・狭い幅 ──

test('名前を確認できないリーグ (ID で開いた) は、ID と分かる形で出す (正式名に見せない)', async ({ page }) => {
  await serveN01Canned(page);
  await page.goto('/#/watch?l=lg_Zeta_1234');
  await expect(page.getByTestId('watch-target-name')).toHaveText('ID lg_Zeta_1234');
  await expect(change(page)).toHaveAccessibleName('見るものを変更 (現在 ID lg_Zeta_1234)');
});

test('スマホ幅 (390px) では、確認できない ID もヘッダーの 2 行に省略せず収まる (シーズン欄が余白を取りすぎない)', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 760 });
  await serveN01Canned(page);
  await page.goto('/#/watch?l=lg_Zeta_1234');
  const name = page.getByTestId('watch-target-name');
  await expect(name).toHaveText('ID lg_Zeta_1234');
  expect(await name.evaluate((element) => element.scrollHeight <= element.clientHeight + 1 && element.scrollWidth <= element.clientWidth + 1), 'ID が省略されていない').toBe(true);
  expect((await page.getByRole('combobox', { name: 'シーズン' }).boundingBox())!.width).toBeGreaterThanOrEqual(100);
});

test('320px で文字を大きくしても (基準 20px)、ヘッダーは横にはみ出さない (入らなければシーズンが次の行へ)', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 700 });
  await page.addInitScript(() => document.addEventListener('DOMContentLoaded', () => { document.documentElement.style.fontSize = '20px'; }));
  await serveNight(page);
  await page.goto('/#/watch');
  await page.getByRole('group', { name: 'よく使われるリーグ' }).getByRole('button', { name: 'ATDO' }).click();
  await expect(page.getByTestId('live-board')).toBeVisible();
  await noSidewaysScroll(page, '320px 文字 20px');
  await expect(change(page)).toBeInViewport({ ratio: 1 });
  await expect(page.getByRole('combobox', { name: 'シーズン' })).toBeInViewport({ ratio: 1 });
});

test('大会の試合一覧が読めなくても、読めた大会文書の名前をヘッダーに出す', async ({ page }) => {
  await serveN01Canned(page, undefined, (operation, q) => (operation === 'match/list' && q.get('tdid') === 't_Tour_0001' ? { result: -1, error: 'down' } : null));
  await page.goto('/#/watch?k=t_Tour_0001');
  await expect(page.getByTestId('watch-target-name')).toHaveText('Autumn Open');
});

test('大会を続けて切り替えても、前の大会の遅れた応答で名前が変わらない', async ({ page }) => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  await serveN01Canned(page);
  await page.route(`${N01_API_BASE_URL}/**`, async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith('/tournament/get') && url.searchParams.get('tdid') === 't_Slow_0001') {
      await gate;
      return route.fulfill({ json: { result: 0, tournament: { tdid: 't_Slow_0001', title: 'Slow Cup', status: 30, entry_list: [] } } });
    }
    return route.fallback();
  });
  await page.goto('/#/watch?k=t_Slow_0001');
  await expect(page.getByTestId('watch-target-name')).toHaveText('ID t_Slow_0001');
  await change(page).click();
  await picker(page).getByRole('textbox', { name: 'リーグ・大会を検索' }).fill('t_Tour_0001');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('watch-target-name')).toHaveText('Autumn Open');
  release();
  await page.waitForTimeout(1000);
  await expect(page.getByTestId('watch-target-name')).toHaveText('Autumn Open');
});

test('リンクで開いた対象は「表示中」に出し、保存していないことを示す (保存済み・連携中とは書かない)', async ({ page }) => {
  await serveN01Canned(page);
  await page.goto('/#/watch');
  await page.getByRole('group', { name: 'よく使われるリーグ' }).getByRole('button', { name: 'ATDO' }).click(); // ATDO をこの端末に保存
  await expect(page.getByTestId('watch-target-name')).toHaveText('ATDO');
  await page.goto('/#/watch?k=t_Tour_0001');
  await expect(page.getByTestId('watch-target-name')).toHaveText('Autumn Open');
  await change(page).click();
  const section = picker(page).getByRole('region', { name: '表示中・保存・連携' });
  const shown = section.getByRole('button', { name: /Autumn Open/ });
  await expect(shown).toHaveAttribute('aria-current', 'true');
  await expect(shown).toContainText('この端末には保存していません');
  const kept = section.getByRole('button', { name: /ATDO/ });
  await expect(kept).toContainText('この端末に保存中');
  await expect(kept).not.toHaveAttribute('aria-current', 'true');
});

test('ID で選んだ大会: 保存の行も ID ではなく大会名', async ({ page }) => {
  await serveN01Canned(page);
  await page.goto('/#/watch');
  await page.getByRole('textbox', { name: 'リーグ・大会を検索' }).fill('t_Tour_0001');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('watch-target-name')).toHaveText('Autumn Open');
  await change(page).click();
  const row = picker(page).getByRole('region', { name: '表示中・保存・連携' }).getByRole('button', { name: /Autumn Open/ });
  await expect(row).toContainText('この端末に保存中');
  await expect(row).not.toContainText('t_Tour_0001');
});

for (const width of [320, 360]) {
  for (const long of [false, true]) {
    test(`${width}px ${long ? '長い名前' : '短い名前'}: ヘッダーは 1 行 (ライブを押し下げない)。名前・変更・シーズンを操作でき、全文は選択画面で読める`, async ({ page }) => {
      await page.setViewportSize({ width, height: 700 });
      await serveNight(page);
      if (long) await page.route(`${N01_API_BASE_URL}/**`, (route) => (route.request().url().includes('/league/list') ? route.fulfill({ json: { result: 0, list: [{ lgid: 'lg_l3hI_3397', title: LONG }] } }) : route.fallback()));
      await page.goto('/#/watch');
      if (long) {
        await page.getByRole('textbox', { name: 'リーグ・大会を検索' }).fill('とても長い');
        await page.keyboard.press('Enter');
        await page.getByTestId('league-hits-league').getByRole('button').first().click();
      } else await page.getByRole('group', { name: 'よく使われるリーグ' }).getByRole('button', { name: 'ATDO' }).click();
      await expect(page.getByTestId('live-board')).toBeVisible();
      await page.evaluate(() => window.scrollTo(0, 0));
      const head = (await page.getByTestId('watch-head').boundingBox())!;
      expect(head.height, 'ヘッダーの高さ').toBeLessThanOrEqual(66);
      await noSidewaysScroll(page, `${width}px`);
      const season = page.getByRole('combobox', { name: 'シーズン' });
      await expect(season).toBeEnabled();
      expect((await season.boundingBox())!.width).toBeGreaterThanOrEqual(100);
      await expect(change(page)).toBeInViewport({ ratio: 1 });
      await change(page).click();
      const title = picker(page).getByRole('region', { name: '表示中・保存・連携' }).locator('[aria-current="true"] .picker-row-title');
      await expect(title).toHaveText(long ? LONG : 'ATDO');
      expect(await title.evaluate((element) => element.scrollHeight <= element.clientHeight + 1 && element.scrollWidth <= element.clientWidth + 1)).toBe(true);
    });
  }
}
