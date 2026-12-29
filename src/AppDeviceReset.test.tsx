import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { IDBFactory } from 'fake-indexeddb';
import 'fake-indexeddb/auto';
import '@testing-library/jest-dom/vitest';
import { AnalyticsCache } from './features/analytics/cache/analyticsCache';
import { loadSnapshot, saveSnapshot } from './features/moneyball/cache';
import { computeMoneyball } from './features/moneyball/eloEngine';
import { seasonBases } from './features/moneyball/divisionBase';
import { adoptDeviceTicket } from './storage/deviceTicket';
import { openBackend, resetBackendCache } from './storage/db';
import { serialiseBackup } from './storage/backup';
import { DEFAULT_SETTINGS, Repository } from './storage/repository';
import { TEAM_A, openScreen, renderApp, seed } from './test/appHarness';

vi.mock('./pwa', () => ({ onUpdateAvailable: () => () => undefined, initServiceWorker: () => undefined }));

/** 設定画面からの復元と全データ削除: 残すもの・消すもの・失敗したときの扱い。 */

const LEAGUE = 'lg_abcd_1234';
const SEASON = 't_abcd_5678';

const OWN_KEYS = [
  'league-order:theme',
  'league-order:harimaru',
  'league-order:arrange-review',
  'league-order:arrange-rules:m1',
  'league-order:standard-routes',
  'league-order:standard-routes-asked-at',
  'league-order:whats-new-seen',
  `league-order.analytics.identity.${LEAGUE}`,
  // 以前に localStorage へ退避していたときの運営データ。
  'darts-league-order:players',
];
/** 同じオリジンの別アプリ (01AS) と、名前が似ているだけのもの。 */
const OTHER_KEYS = ['01as:settings', 'league-orders', 'darts-league-order-old'];

const emptyResult = { leagueId: LEAGUE, tournamentId: SEASON, savedAt: 1, teams: [], players: [], result: computeMoneyball([], [], seasonBases(LEAGUE, [])) } as Parameters<typeof saveSnapshot>[0];

beforeEach(() => {
  window.scrollTo = vi.fn() as never;
  globalThis.indexedDB = new IDBFactory();
  localStorage.clear();
  adoptDeviceTicket();
  window.history.replaceState(null, '', '/');
  resetBackendCache();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

async function stored(): Promise<Awaited<ReturnType<Repository['loadAll']>>> {
  resetBackendCache();
  return new Repository(await openBackend()).loadAll();
}

async function openReset(): Promise<ReturnType<typeof userEvent.setup>> {
  await seed();
  const repository = new Repository(await openBackend());
  await repository.updateSettings((latest) => ({
    ...latest,
    watch: { kind: 'league', id: LEAGUE, title: 'リーグ' },
    followed: [{ name: '選手', team: null }],
    me: { league: LEAGUE, season: SEASON, oid: 'o1', team: null, name: '本人', teamName: null, leagueTitle: 'リーグ', seasonTitle: '春' },
    analytics: { leagueId: LEAGUE, leagueTitle: 'リーグ' },
    lastPreset: 'WIN_FIRST',
  }));
  resetBackendCache();
  for (const key of [...OWN_KEYS, ...OTHER_KEYS]) localStorage.setItem(key, 'x');
  const user = userEvent.setup();
  renderApp();
  await screen.findByRole('button', { name: 'オーダーを作る' });
  await openScreen(user, '設定 / バックアップ');
  await user.click(await screen.findByRole('button', { name: '全データ削除' }));
  return user;
}

describe('全データ削除', () => {
  it('運営データ・閲覧の設定・端末の設定・キャッシュを消し、別のアプリのデータは残す', async () => {
    const cache = new AnalyticsCache();
    await cache.put('season', { a: 1 }, 1000);
    expect(await saveSnapshot(emptyResult, [])).toBe(true);
    const user = await openReset();
    window.history.replaceState(null, '', `/#watch=${LEAGUE}`);

    const dialog = await screen.findByRole('dialog', { name: '全データを削除' });
    for (const label of ['観戦', '注目選手', '自分', 'キャッシュ', '表示']) expect(dialog).toHaveTextContent(label);
    await user.click(within(dialog).getByRole('button', { name: '削除する' }));
    await screen.findByText('すべてのデータを削除しました');
    await screen.findByRole('button', { name: 'サンプルで試す' });

    const after = await stored();
    expect(after).toEqual({ teams: [], players: [], formats: [], pairs: [], orders: [], seasonCommits: [], settings: DEFAULT_SETTINGS });
    expect(OWN_KEYS.filter((key) => localStorage.getItem(key) !== null)).toEqual([]);
    expect(OTHER_KEYS.filter((key) => localStorage.getItem(key) === null)).toEqual([]);
    expect(window.location.hash).toBe('');
    expect(await new AnalyticsCache().keys()).toEqual([]);
    expect(await loadSnapshot(LEAGUE, SEASON)).toBeNull();

    // 削除の前から開いていた処理 (このタブ・別のタブ) は、キャッシュを書き戻さない。
    expect(await cache.put('late', { a: 1 }, 1000)).toBe(false);
    expect(await new AnalyticsCache().keys()).toEqual([]);
    // 削除の後に開いた画面は、またキャッシュを使える。
    expect(await new AnalyticsCache().put('new', { a: 1 }, 1000)).toBe(true);
  });

  it('キャッシュを消せなければ成功と表示せず、残ったものを示して、もう一度試せる', async () => {
    await new AnalyticsCache().put('season', { a: 1 }, 1000);
    const user = await openReset();
    const original = IDBObjectStore.prototype.clear;
    const spy = vi.spyOn(IDBObjectStore.prototype, 'clear').mockImplementation(function clear(this: IDBObjectStore) {
      if (this.name === 'entries') throw new DOMException('no', 'UnknownError');
      return original.call(this);
    });
    const dialog = await screen.findByRole('dialog', { name: '全データを削除' });
    await user.click(within(dialog).getByRole('button', { name: '削除する' }));
    await waitFor(() => expect(dialog).toHaveTextContent(/分析のキャッシュ.*削除できませんでした/));
    expect(screen.queryByText('すべてのデータを削除しました')).toBeNull();
    expect((await stored()).teams).toHaveLength(2);

    spy.mockRestore();
    await user.click(within(dialog).getByRole('button', { name: '削除する' }));
    await screen.findByText('すべてのデータを削除しました');
    expect((await stored()).teams).toHaveLength(0);
  });
});

describe('JSON の復元', () => {
  async function choose(file: File): Promise<ReturnType<typeof userEvent.setup>> {
    const user = userEvent.setup();
    renderApp();
    await screen.findByRole('button', { name: 'オーダーを作る' });
    await openScreen(user, '設定 / バックアップ');
    fireEvent.change(await screen.findByLabelText('インポートする JSON ファイル'), { target: { files: [file] } });
    return user;
  }

  it('ファイルを読み取れないときは、理由を示して保存済みのデータを残す', async () => {
    await seed();
    const file = new File(['{}'], 'a.json');
    file.text = () => Promise.reject(new DOMException('gone', 'NotReadableError'));
    await choose(file);
    expect(await screen.findByText(/ファイルを読み取れませんでした/)).toBeInTheDocument();
    expect((await stored()).teams).toHaveLength(2);
  });

  it('確認画面に、引き継ぐ閲覧の設定と、読み込まないオーダーの件数を示す', async () => {
    await seed();
    const now = await stored();
    const file = JSON.parse(serialiseBackup({ ...now, settings: { ...now.settings, activeTeamId: TEAM_A, watch: { kind: 'league', id: LEAGUE, title: '春リーグ' }, followed: [{ name: '選手', team: null }] } }));
    file.data.orders.push({ id: 'broken', title: '壊れた記録' });
    file.data.players[0].ppr = 999;
    const text = JSON.stringify(file);
    const chosen = new File([text], 'a.json');
    chosen.text = () => Promise.resolve(text);
    resetBackendCache();
    const user = await choose(chosen);
    const dialog = await screen.findByRole('dialog', { name: 'JSON をインポート' });
    expect(dialog).toHaveTextContent('春リーグ');
    expect(dialog).toHaveTextContent(/注目選手\s*1 名/);
    // 警告は 1 件目だけでなく、すべて示す。
    expect(dialog).toHaveTextContent(/オーダー 1 件を読み込みません/);
    expect(dialog).toHaveTextContent(/PPR/);
    await user.click(within(dialog).getByRole('button', { name: '置き換える' }));
    await screen.findByText('インポートしました');
    expect((await stored()).settings.watch?.title).toBe('春リーグ');
  });
});
