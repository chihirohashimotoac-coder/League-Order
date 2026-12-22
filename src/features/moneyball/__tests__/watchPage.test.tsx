import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { AppStoreProvider } from '../../../state/appStore';
import { resetBackendCache } from '../../../storage/db';
import { c001Rows, fixtures, list, tournamentDoc, TDID } from '../../matches/testFixtures';
import WatchPage from '../../matches/ui/WatchPage';

const ATDO = 'lg_l3hI_3397';
const TDO = 'lg_3qgW_6619';

/** n01 の応答 (合成データ)。`fail` に当たる読み取りは、その status を返す (0 = オフライン)。 */
function stubN01(leagueId: string, fail: (path: string) => number | null = () => null, extra: Record<string, unknown> = {}): void {
  vi.stubGlobal('fetch', async (input: string) => {
    const url = new URL(input);
    const path = url.pathname.replace('/api/v1/', '');
    const status = fail(path);
    if (status === 0) throw new TypeError('offline');
    if (status) return new Response('{}', { status });
    const stats = Object.fromEntries(['a1', 'a2', 'a3', 'a4', 'b1', 'b2', 'b3', 'b4'].map((oid, i) => [oid, { score: 1000 + i * 100, darts: 60, tpid: oid[0] === 'a' ? 'AAAA' : 'BBBB', oname: oid.toUpperCase() }]));
    const body: Record<string, unknown> = {
      'league/tournament/list': { result: 0, list: [{ tdid: TDID, title: 'Test League 1st', status: 30, t_date: 0, createTime: 1 }] },
      'tournament/get': tournamentDoc({}, { lgid: leagueId, ...extra }),
      'league/schedule/get': fixtures(),
      'match/list': list(c001Rows()),
      'tournament/standings': { result: 0, groups: [] },
      'tournament/stats': { result: 0, stats },
      'team/player/list': { result: 0, list: [] },
    };
    return new Response(JSON.stringify(body[path] ?? { result: 0, list: [] }), { status: 200 });
  });
}

function open(leagueId: string): void {
  window.location.hash = `#/watch?l=${leagueId}&v=stats`;
  render(
    <AppStoreProvider>
      <WatchPage initialTab="stats" />
    </AppStoreProvider>,
  );
}

beforeEach(() => {
  globalThis.indexedDB = new IDBFactory();
  resetBackendCache();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.location.hash = '';
});

const openTab = async (): Promise<void> => {
  fireEvent.click(await screen.findByRole('tab', { name: '裏ランキング' }));
};

describe('裏ランキング', () => {
  it('ATDO: ranks the players, opens the card with the moneyball section', async () => {
    stubN01(ATDO);
    open(ATDO);
    await openTab();
    fireEvent.click(await screen.findByRole('checkbox'));
    const rows = await screen.findAllByTestId('moneyball-row');
    expect(rows).toHaveLength(8);
    expect(rows[0].textContent).toContain('暫定');
    expect(screen.getByText(/n01公式レートではなく/u)).toBeTruthy();
    fireEvent.click(within(rows[0]).getByRole('button'));
    const card = await screen.findByTestId('moneyball-card');
    expect(card.textContent).toContain('総合Elo');
    expect(card.textContent).toContain('対格上');
    expect(screen.queryByTestId('moneyball-stale')).toBeNull();
  });

  it('another league: no tab, and the card has no moneyball section', async () => {
    stubN01(TDO);
    open(TDO);
    await screen.findByTestId('stats-tab');
    expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual(['ライブ', '試合・結果', '順位', 'スタッツ']);
    expect(screen.queryByText(/裏ランキング|マネーボール/u)).toBeNull();
  });

  it('refresh that fails right after the first load: the result just computed stays, marked as saved', async () => {
    let offline = false;
    stubN01(ATDO, () => (offline ? 0 : null));
    open(ATDO);
    await openTab();
    fireEvent.click(await screen.findByRole('checkbox'));
    await screen.findAllByTestId('moneyball-row');
    offline = true;
    fireEvent.click(screen.getByRole('button', { name: '最新の情報を取得' }));
    await vi.waitFor(() => expect(screen.getByTestId('moneyball-stale').textContent).toContain('最新とは限りません'));
    expect(screen.getByTestId('moneyball-tab').textContent).not.toContain('表示できる結果がありません');
    expect(screen.getByTestId('moneyball-tab').textContent).toContain('試合を集計');
  });

  it('a season with no divisions (tournament views): no tab', async () => {
    stubN01(ATDO, () => null, { lg_table: [], lg_title: [] });
    open(ATDO);
    await screen.findByTestId('tournament-hub');
    expect(screen.queryByRole('tab', { name: '裏ランキング' })).toBeNull();
  });

  // 429 のあとは n01 クライアントが再取得を控えるので、この表は最後に置く。
  it.each([
    ['offline', () => 0],
    ['HTTP 429 on the game list', (path: string) => (path === 'match/list' ? 429 : null)],
  ])('%s: the saved result stays, marked as saved', async (_name, fail) => {
    stubN01(ATDO);
    open(ATDO);
    await openTab();
    fireEvent.click(await screen.findByRole('checkbox'));
    await screen.findAllByTestId('moneyball-row');
    // 保存 (非同期) が終わるのを待つ。
    await vi.waitFor(async () => expect(await (await import('../cache')).loadSnapshot(ATDO, TDID)).not.toBeNull());
    cleanup();

    stubN01(ATDO, fail);
    open(ATDO);
    await openTab();
    fireEvent.click(await screen.findByRole('checkbox'));
    expect(await screen.findAllByTestId('moneyball-row')).toHaveLength(8);
    // 読み込み中の表示ではなく、同期に失敗したあとの表示であること。
    await vi.waitFor(() => expect(screen.getByTestId('moneyball-stale').textContent).toContain('最新とは限りません'));
  });
});
