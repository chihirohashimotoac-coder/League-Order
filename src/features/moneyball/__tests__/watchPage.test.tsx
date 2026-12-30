import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { AppStoreProvider } from '../../../state/appStore';
import { resetBackendCache } from '../../../storage/db';
import { sharedGovernor } from '../../matches/governor';
import { c001Rows, fixtures, gameRow, list, side, tournamentDoc, TDID } from '../../matches/testFixtures';
import WatchPage from '../../matches/ui/WatchPage';
import { parseGameRows, parseSeasonDocument } from '../../matches/parse';
import { toMatchInputs } from '../adapter';
import { loadSnapshot, saveCumulative, saveSnapshot } from '../cache';
import { seasonBases } from '../divisionBase';
import { computeMoneyball } from '../eloEngine';
import { CUMULATIVE_RESULT_VERSION } from '../cumulative';

const ATDO = 'lg_l3hI_3397';
const TDO = 'lg_3qgW_6619';

/** n01 の応答 (合成データ)。`fail` に当たる読み取りは、その status を返す (0 = オフライン)。 */
function stubN01(leagueId: string, fail: (path: string) => number | null = () => null, extra: Record<string, unknown> = {}, rows: () => unknown[] = c001Rows, listStatus = 30): void {
  vi.stubGlobal('fetch', async (input: string) => {
    const url = new URL(input);
    const path = url.pathname.replace('/api/v1/', '');
    const status = fail(path);
    if (status === 0) throw new TypeError('offline');
    if (status) return new Response('{}', { status });
    const stats = Object.fromEntries(['a1', 'a2', 'a3', 'a4', 'b1', 'b2', 'b3', 'b4'].map((oid, i) => [oid, { score: 1000 + i * 100, darts: 60, tpid: oid[0] === 'a' ? 'AAAA' : 'BBBB', oname: oid.toUpperCase() }]));
    const body: Record<string, unknown> = {
      'league/tournament/list': { result: 0, list: [{ tdid: TDID, title: 'Test League 1st', status: listStatus, t_date: 0, createTime: 1 }] },
      'tournament/get': tournamentDoc({}, { lgid: leagueId, ...extra }),
      'league/schedule/get': fixtures(),
      'match/list': list(rows()),
      'tournament/standings': { result: 0, groups: [] },
      'tournament/stats': { result: 0, stats },
      'team/player/list': { result: 0, list: [] },
    };
    return new Response(JSON.stringify(body[path] ?? { result: 0, list: [] }), { status: 200 });
  });
}

function open(leagueId: string, season = ''): void {
  window.location.hash = `#/watch?l=${leagueId}${season ? `&t=${season}` : ''}&v=stats`;
  render(
    <AppStoreProvider>
      <WatchPage initialTab="stats" />
    </AppStoreProvider>,
  );
}

beforeEach(() => {
  globalThis.indexedDB = new IDBFactory();
  resetBackendCache();
  // 全画面で共有する 1 分あたりの上限と 429 の停止を、テスト間で持ち越さない (ここで確かめる対象ではない)。
  vi.spyOn(sharedGovernor, 'acquire').mockResolvedValue();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  window.location.hash = '';
});

/** 合成データのリーグは 1 シーズンだけなので、通算の切替はなく、今シーズンの Elo+ が出る。 */
const openElo = async (): Promise<void> => {
  fireEvent.click(await screen.findByRole('button', { name: 'Elo+' }));
};
/** 試合一覧まで読み終えた (Elo+ を出すかどうかが決まった) 状態。 */
const settled = async (): Promise<void> => {
  await screen.findByTestId('stats-tab');
  await new Promise((resolve) => setTimeout(resolve, 100));
};

describe('Elo+ (スタッツの切替)', () => {
  it('ATDO: the stats screen switches to Elo+, and the card has the Elo+ section', async () => {
    stubN01(ATDO);
    open(ATDO);
    await screen.findByTestId('stats-tab');
    expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual(['ライブ', '試合・結果', '順位', 'スタッツ']);
    await openElo();
    expect(screen.queryByTestId('stats-tab')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '公式スタッツ' }));
    expect(await screen.findByTestId('stats-tab')).toBeTruthy();
    expect(screen.queryByTestId('moneyball-stats')).toBeNull();
    await openElo();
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

  it.each([['TDO', TDO], ['TDA', 'lg_Ev9v_7379'], ['検索・ID で開いた公開リーグ', 'lg_Any0_0001']])('%s: チーム戦のリーグなら、リーグ名に関係なく Elo+ を出す', async (_name, leagueId) => {
    stubN01(leagueId);
    open(leagueId);
    await openElo();
    fireEvent.click(await screen.findByRole('checkbox'));
    expect(await screen.findAllByTestId('moneyball-row')).toHaveLength(8);
    expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual(['ライブ', '試合・結果', '順位', 'スタッツ']);
  });

  const solo = (): unknown[] => c001Rows().map((row) => ({ ...(row as object), statsData: (row as { statsData: object[] }).statsData.map((side) => ({ ...side, order: [] })) }));
  it.each<[string, Record<string, unknown>, () => unknown[]]>([
    ['個人戦のリーグ (order が空)', { team_games: 0 }, solo],
    ['オーダーを使う設定でも、メンバー ID のあるゲームがないリーグ', {}, solo],
    ['終了したゲームがまだないリーグ', {}, () => c001Rows().map((row) => ({ ...(row as object), endMatch: 0 }))],
  ])('%s: 切替も選手カードの Elo+ 指標も出さず、エラーも出さない', async (_name, extra, rows) => {
    stubN01(TDO, () => null, extra, rows);
    open(TDO);
    await settled();
    expect(screen.queryByText(/Elo\+|公式スタッツ/u)).toBeNull();
    expect(document.querySelector('.notice.danger')).toBeNull();
    const [first] = within(screen.getByTestId('stats-tab')).queryAllByRole('button', { name: /^[AB]\d/u });
    // 個人戦の一覧はエントリー単位で、選手カードを開く行はない。
    expect(!!first).toBe(extra.team_games !== 0);
    if (first) {
      fireEvent.click(first);
      await screen.findByTestId('player-card');
      expect(screen.queryByTestId('moneyball-card')).toBeNull();
    }
    expect(await loadSnapshot(TDO, TDID)).toBeNull();
  });

  it('公式結果もないまま試合一覧を読めなければ、終了したゲームがあるとは言えないので出さない', async () => {
    stubN01(TDO, (path) => (path === 'match/list' ? 500 : null));
    open(TDO);
    await settled();
    expect(screen.queryByRole('button', { name: 'Elo+' })).toBeNull();
  });

  it('同じリーグの別のシーズンに移り、その試合一覧を読めなければ、前のシーズンの判定を引き継がない', async () => {
    stubN01(TDO);
    const answer = globalThis.fetch as unknown as (input: string) => Promise<Response>;
    vi.stubGlobal('fetch', async (input: string) => {
      const id = new URL(input).searchParams.get('tdid');
      if (input.includes('league/tournament/list')) return new Response(JSON.stringify({ result: 0, list: [{ tdid: TDID, title: 'L 2nd', status: 30, t_date: 0, createTime: 2 }, { tdid: 't_Prev_0001', title: 'L 1st', status: 40, t_date: 0, createTime: 1 }] }));
      if (id === 't_Prev_0001' && input.includes('match/list')) return new Response('{}', { status: 500 });
      if (id === 't_Prev_0001' && input.includes('tournament/get')) return new Response(JSON.stringify(tournamentDoc({}, { tdid: 't_Prev_0001', lgid: TDO, status: 40 })));
      return answer(input);
    });
    open(TDO);
    await screen.findByRole('button', { name: 'Elo+' });
    fireEvent.change(screen.getByLabelText('シーズン'), { target: { value: 't_Prev_0001' } });
    await vi.waitFor(() => expect(screen.queryByRole('button', { name: 'Elo+' })).toBeNull());
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(screen.queryByRole('button', { name: 'Elo+' })).toBeNull();
  });

  it('終了したゲームのカードが読み取れない (tmid の形が違う) だけでは、出さない', async () => {
    stubN01(TDO, () => null, {}, () => c001Rows().map((row) => ({ ...(row as object), tmid: `${TDID}_lg_broken` })));
    open(TDO);
    await settled();
    expect(screen.queryByRole('button', { name: 'Elo+' })).toBeNull();
  });

  it('一覧で開催前と分かるシーズンは、大会の情報を読めなくても出さない', async () => {
    stubN01(TDO);
    open(TDO);
    await openElo();
    await vi.waitFor(async () => expect(await loadSnapshot(TDO, TDID)).toBeTruthy());
    cleanup();
    stubN01(TDO, (path) => (path === 'league/tournament/list' ? null : 0), {}, c001Rows, 20);
    open(TDO);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(screen.queryByRole('button', { name: 'Elo+' })).toBeNull();
  });

  it('旧版が 1 シーズンだけの通算を保存した端末: 今シーズンの保存がなければ、オフラインでもその通算を出し続ける', async () => {
    await saveCumulative({ leagueId: TDO, tournamentId: TDID, seasonIds: [TDID], savedAt: 1, result: { algoVersion: CUMULATIVE_RESULT_VERSION, players: [], matchCount: 7, skipped: {}, cumulative: { seasons: [{ id: TDID, title: 'L 1st' }], divisions: ['A'], connected: true, components: 1, bridgePlayers: 0, divisionAverages: [], baseline: 'weighted' } } as never });
    stubN01(TDO, (path) => (path === 'league/tournament/list' ? null : 0));
    open(TDO);
    await openElo();
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(screen.getByText(/^7試合を集計/u)).toBeTruthy();
    // 1 季だけなので切替は出さない (押すと、保存のない今シーズンになって何も出なくなる)。
    expect(screen.queryByRole('group', { name: '集計の範囲' })).toBeNull();
  });

  it('1 シーズンだけのリーグ: 通算の切替を出さず、今シーズンだけ。1 部門なら昇降格・別ディビジョンの文言も出さない', async () => {
    stubN01(TDO);
    open(TDO);
    await openElo();
    await screen.findByText(/試合を集計/u);
    expect(screen.queryByRole('group', { name: '集計の範囲' })).toBeNull();
    const stats = screen.getByTestId('moneyball-stats');
    expect(stats.textContent).not.toMatch(/昇降格|ディビジョン/u);
    expect(screen.getByRole('button', { name: 'Elo算出定義' })).toBeTruthy();
  });

  it('過去の大会が通算に入らないリーグ (チャンピオンシップだけ): 読み終えたら今シーズンだけにする', async () => {
    stubN01(TDO);
    const answer = globalThis.fetch as unknown as (input: string) => Promise<Response>;
    vi.stubGlobal('fetch', async (input: string) => {
      if (input.includes('league/tournament/list')) return new Response(JSON.stringify({ result: 0, list: [{ tdid: TDID, title: 'L 2nd', status: 30, t_date: 0, createTime: 2 }, { tdid: 't_Cham_0001', title: 'Champ', status: 40, t_date: 0, createTime: 1 }] }));
      if (input.includes('t_Cham_0001')) return new Response(JSON.stringify(input.includes('tournament/get') ? tournamentDoc({}, { tdid: 't_Cham_0001', lgid: TDO, status: 40, lg_table: [], lg_title: [] }) : { result: 0, list: [], stats: {} }));
      return answer(input);
    });
    open(TDO);
    await openElo();
    await vi.waitFor(() => expect(screen.queryByRole('group', { name: '集計の範囲' })).toBeNull());
    expect(await screen.findByText(/^5試合を集計/u)).toBeTruthy();
  });

  it('読み込み中に別のリーグへ切り替えたら、前のリーグの残りのページを読みに行かない', async () => {
    stubN01(TDO);
    const answer = globalThis.fetch as unknown as (input: string) => Promise<Response>;
    const row = c001Rows()[0] as { startTime: number };
    const pages: string[] = [];
    let release = (): void => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    vi.stubGlobal('fetch', async (input: string) => {
      const url = new URL(input);
      if (!url.pathname.endsWith('match/list') || !url.searchParams.get('tmid__regex') || url.searchParams.get('order') !== 'asc') return answer(input);
      const skip = Number(url.searchParams.get('skip') ?? 0);
      pages.push(String(skip));
      if (skip === 100) await held;
      return new Response(JSON.stringify(list(Array.from({ length: 100 }, (_, i) => ({ ...row, mid: `p${skip + i}`, startTime: row.startTime + skip + i })))));
    });
    open(TDO);
    await vi.waitFor(() => expect(pages).toEqual(['0', '100']));
    cleanup();
    release();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(pages).toEqual(['0', '100']);
  });

  it.each([['', 'no season in the link'], [TDID, 'the link names the season']])('refresh that fails right after the first load (%s %s): the result just computed stays, marked as saved', async (season) => {
    let offline = false;
    stubN01(ATDO, () => (offline ? 0 : null));
    open(ATDO, season);
    await openElo();
    fireEvent.click(await screen.findByRole('checkbox'));
    await screen.findAllByTestId('moneyball-row');
    offline = true;
    fireEvent.click(screen.getByRole('button', { name: '最新の情報を取得' }));
    await vi.waitFor(() => expect(screen.getByTestId('moneyball-stale').textContent).toContain('最新とは限りません'));
    expect(screen.getByTestId('moneyball-stats').textContent).not.toContain('表示できる結果がありません');
    expect(screen.getByTestId('moneyball-stats').textContent).toContain('試合を集計');
    expect(screen.getByTestId('moneyball-stats').querySelector('.notice.warn')).toBeNull();
  });

  it('a season with no divisions (tournament views): no switch', async () => {
    stubN01(ATDO, () => null, { lg_table: [], lg_title: [] });
    open(ATDO);
    await screen.findByTestId('tournament-hub');
    expect(screen.queryByRole('button', { name: 'Elo+' })).toBeNull();
  });

  it('a season of another league named in the link: no switch', async () => {
    stubN01(ATDO, () => null, { lgid: TDO });
    open(ATDO, TDID);
    await screen.findByTestId('stats-tab');
    await vi.waitFor(() => expect(screen.getByTestId('watch-page').textContent).toContain('取得'));
    expect(screen.queryByRole('button', { name: 'Elo+' })).toBeNull();
  });

  it('a season that has not started: no switch, nothing saved', async () => {
    stubN01(ATDO, () => null, { status: 10 });
    open(ATDO, TDID);
    await vi.waitFor(() => expect(screen.queryByText(/n01 から読み込み中/u)).toBeNull());
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(screen.queryByRole('button', { name: 'Elo+' })).toBeNull();
    expect(await loadSnapshot(ATDO, TDID)).toBeNull();
  });

  it('a read with an unreadable game row does not replace the complete saved result', async () => {
    stubN01(ATDO);
    open(ATDO);
    await openElo();
    await vi.waitFor(async () => expect((await loadSnapshot(ATDO, TDID))?.result.matchCount).toBe(5));
    cleanup();

    stubN01(ATDO, () => null, {}, () => c001Rows().map((row, i) => (i === 0 ? { ...(row as object), statsData: [] } : row)));
    open(ATDO);
    await openElo();
    await vi.waitFor(() => expect(screen.getByTestId('moneyball-stats').textContent).toContain('今回は一部の試合を取得できなかった'));
    expect(screen.getByTestId('moneyball-stats').textContent).toContain('5試合を集計');
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect((await loadSnapshot(ATDO, TDID))?.result.matchCount).toBe(5);
  });

  it.each([
    ['a finished game without its order', () => stubN01(ATDO, () => null, {}, () => c001Rows().map((row, i) => {
      const game = row as { statsData: Record<string, unknown>[] };
      return i === 0 ? { ...game, statsData: [{ ...game.statsData[0], order: [] }, game.statsData[1]] } : row;
    }))],
  ])('%s does not replace the complete saved result', async (_name, stubAgain) => {
    stubN01(ATDO);
    open(ATDO, TDID);
    await openElo();
    await vi.waitFor(async () => expect((await loadSnapshot(ATDO, TDID))?.result.matchCount).toBe(5));
    cleanup();

    stubAgain();
    open(ATDO, TDID);
    await openElo();
    await vi.waitFor(() => expect(screen.getByTestId('moneyball-stats').textContent).toContain('今回は一部の試合を取得できなかった'));
    expect(screen.getByTestId('moneyball-stats').textContent).toContain('5試合を集計');
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect((await loadSnapshot(ATDO, TDID))?.result.matchCount).toBe(5);
  });

  it('a season list that still says not started (no games read): no switch, and the saved result stays', async () => {
    stubN01(ATDO);
    open(ATDO, TDID);
    await openElo();
    await vi.waitFor(async () => expect((await loadSnapshot(ATDO, TDID))?.result.matchCount).toBe(5));
    cleanup();

    stubN01(ATDO, () => null, {}, c001Rows, 10);
    open(ATDO, TDID);
    await settled();
    expect(screen.queryByRole('button', { name: 'Elo+' })).toBeNull();
    expect((await loadSnapshot(ATDO, TDID))?.result.matchCount).toBe(5);
  });

  const result = { '0_c001': { AAAA: { BBBB: { r: 3 } }, BBBB: { AAAA: { r: 2 } } } };
  /** 2 番目のゲームから `endMatch` が欠けた応答。`closed` はそのカードの別の行に付ける項目。 */
  const lostEnd = (closed: object) => () => c001Rows().map((row, i) => (i === 1 ? { ...(row as object), endMatch: undefined } : { ...(row as object), ...closed }));

  it.each([
    ['an official card result', { lg_result: result }, {}],
    ['end_schedule on the card', {}, { endSchedule: 1 }],
  ])('a game without endMatch in a card closed by %s does not replace the complete saved result', async (_name, extra, closed) => {
    stubN01(ATDO, () => null, extra);
    open(ATDO, TDID);
    await openElo();
    await vi.waitFor(async () => expect((await loadSnapshot(ATDO, TDID))?.result.matchCount).toBe(5));
    cleanup();

    stubN01(ATDO, () => null, extra, lostEnd(closed));
    open(ATDO, TDID);
    await openElo();
    await vi.waitFor(() => expect(screen.getByTestId('moneyball-stats').textContent).toContain('今回は一部の試合を取得できなかった'));
    expect(screen.getByTestId('moneyball-stats').textContent).toContain('5試合を集計');
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect((await loadSnapshot(ATDO, TDID))?.result.matchCount).toBe(5);
  });

  it('a card with a result but a game row gone does not replace the complete saved result', async () => {
    stubN01(ATDO, () => null, { lg_result: result });
    open(ATDO, TDID);
    await openElo();
    await vi.waitFor(async () => expect((await loadSnapshot(ATDO, TDID))?.result.matchCount).toBe(5));
    cleanup();

    stubN01(ATDO, () => null, { lg_result: result }, () => c001Rows().filter((_row, i) => i !== 1));
    open(ATDO, TDID);
    await openElo();
    await vi.waitFor(() => expect(screen.getByTestId('moneyball-stats').textContent).toContain('今回は一部の試合を取得できなかった'));
    expect(screen.getByTestId('moneyball-stats').textContent).toContain('5試合を集計');
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect((await loadSnapshot(ATDO, TDID))?.result.matchCount).toBe(5);
  });

  it('a row gone from a card ended without a result yet does not replace the complete saved result', async () => {
    const ended = (): unknown[] => c001Rows().map((row) => ({ ...(row as object), endSchedule: 1 }));
    stubN01(ATDO, () => null, {}, ended);
    open(ATDO, TDID);
    await openElo();
    await vi.waitFor(async () => expect((await loadSnapshot(ATDO, TDID))?.result.matchCount).toBe(5));
    cleanup();

    stubN01(ATDO, () => null, {}, () => ended().filter((_row, i) => i !== 1));
    open(ATDO, TDID);
    await openElo();
    await vi.waitFor(() => expect(screen.getByTestId('moneyball-stats').textContent).toContain('今回は一部の試合を取得できなかった'));
    expect(screen.getByTestId('moneyball-stats').textContent).toContain('5試合を集計');
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect((await loadSnapshot(ATDO, TDID))?.result.matchCount).toBe(5);
  });

  it('a game still being played in an open card is not a gap: the result is saved', async () => {
    stubN01(ATDO, () => null, {}, lostEnd({}));
    open(ATDO, TDID);
    await openElo();
    await vi.waitFor(async () => expect((await loadSnapshot(ATDO, TDID))?.partial).toBe(false));
    expect(screen.getByTestId('moneyball-stats').textContent).not.toContain('欠けがある可能性があります');
  });

  it('a stats link to another league and back starts on the official stats again', async () => {
    stubN01(ATDO);
    open(ATDO);
    await openElo();
    const follow = (hash: string): void => {
      window.location.hash = hash;
      fireEvent(window, new HashChangeEvent('hashchange'));
      fireEvent(window, new PopStateEvent('popstate'));
    };
    // 合成シーズンは ATDO のものなので、TDO のリンクでは Elo+ を出さない。
    follow(`#/watch?l=${TDO}&v=stats`);
    await vi.waitFor(() => expect(screen.queryByRole('button', { name: 'Elo+' })).toBeNull());
    follow(`#/watch?l=${ATDO}&v=stats`);
    await screen.findByRole('button', { name: 'Elo+' });
    expect(screen.getByRole('button', { name: '公式スタッツ' }).getAttribute('aria-pressed')).toBe('true');
  });

  it.each([
    ['offline', () => 0],
    ['HTTP 429 on the game list', (path: string) => (path === 'match/list' ? 429 : null)],
  ])('%s: the saved result stays, marked as saved', async (_name, fail) => {
    stubN01(ATDO);
    open(ATDO);
    await openElo();
    fireEvent.click(await screen.findByRole('checkbox'));
    await screen.findAllByTestId('moneyball-row');
    // 保存 (非同期) が終わるのを待つ。
    await vi.waitFor(async () => expect(await loadSnapshot(ATDO, TDID)).not.toBeNull());
    cleanup();

    stubN01(ATDO, fail);
    open(ATDO);
    await openElo();
    fireEvent.click(await screen.findByRole('checkbox'));
    expect(await screen.findAllByTestId('moneyball-row')).toHaveLength(8);
    // 読み込み中の表示ではなく、同期に失敗したあとの表示であること。
    await vi.waitFor(() => expect(screen.getByTestId('moneyball-stale').textContent).toContain('最新とは限りません'));
    // どのシーズンの保存かを示す。
    expect(screen.getByTestId('moneyball-stale').textContent).toContain('Test League 1st');
  });

  it.each([
    ['試合一覧の 429 が先', ['match/list', 'tournament/get']],
    ['シーズン本体が先', ['tournament/get', 'match/list']],
  ])('応答の順番に関係なく、保存した結果を表示し続け、画面を作り直さない (%s)', async (_name, order) => {
    stubN01(ATDO);
    open(ATDO);
    await openElo();
    await vi.waitFor(async () => expect(await loadSnapshot(ATDO, TDID)).not.toBeNull());
    cleanup();

    stubN01(ATDO, (path) => (path === 'match/list' ? 429 : null));
    const answer = globalThis.fetch as unknown as (input: string) => Promise<Response>;
    const gates = new Map(['league/tournament/list', ...order].map((path) => {
      let release = (): void => undefined;
      const wait = new Promise<void>((resolve) => (release = resolve));
      return [path, { wait, release }] as const;
    }));
    vi.stubGlobal('fetch', async (input: string) => {
      await gates.get(new URL(input).pathname.replace('/api/v1/', ''))?.wait;
      return answer(input);
    });
    open(ATDO);
    // シーズン一覧が届く前に、保存があることだけで Elo+ を開ける。
    await openElo();
    const section = await screen.findByTestId('moneyball-stats');
    gates.get('league/tournament/list')!.release();
    fireEvent.click(await screen.findByRole('checkbox'));
    for (const path of order) {
      expect(await screen.findAllByTestId('moneyball-row')).toHaveLength(8);
      gates.get(path)!.release();
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    await vi.waitFor(() => expect(screen.getByTestId('moneyball-stale').textContent).toContain('最新とは限りません'));
    expect(screen.getAllByTestId('moneyball-row')).toHaveLength(8);
    expect(screen.getByTestId('moneyball-stats')).toBe(section);
  });
});

/** sg01 の再試合: 最初は A1 が勝ち、やり直しで B1 が勝った。n01 には両方の行が残る。 */
const replayed = (): unknown[] => [
  ...c001Rows(),
  gameRow('c001', 'AAAA', 'BBBB', 'sg01', [side('AAAA', [['a1', 'A1']], 0, 700, 45), side('BBBB', [['b1', 'B1']], 2, 1002, 42)], { start: 1_800_000_900, mid: 'c001_sg01_again' }),
];

describe('再試合のあるシーズン', () => {
  it('単年の Elo+ も、枠ごとに最新の行だけを数える (カード・通算と同じ)', async () => {
    stubN01(ATDO, () => null, {}, replayed);
    open(ATDO, TDID);
    await openElo();
    await vi.waitFor(() => expect(screen.getByTestId('moneyball-stats').textContent).toContain('5試合を集計'));
    await vi.waitFor(async () => expect((await loadSnapshot(ATDO, TDID))?.result.matchCount).toBe(5));
    const saved = (await loadSnapshot(ATDO, TDID))!.result.players.find((p) => p.playerId === 'a1')!;
    expect(saved.wins).toBe(2);
  });

  it('後から再試合が行われたら、置き換えられた試合を「消えた試合」と扱わず、保存も新しくする', async () => {
    stubN01(ATDO);
    open(ATDO, TDID);
    await openElo();
    await vi.waitFor(async () => expect((await loadSnapshot(ATDO, TDID))?.result.matchCount).toBe(5));
    const before = (await loadSnapshot(ATDO, TDID))!;
    cleanup();

    stubN01(ATDO, () => null, {}, replayed);
    open(ATDO, TDID);
    await openElo();
    await vi.waitFor(async () => expect((await loadSnapshot(ATDO, TDID))!.savedAt).toBeGreaterThan(before.savedAt));
    expect((await loadSnapshot(ATDO, TDID))!.result.matchCount).toBe(5);
  });

  it('再試合を区別できない旧版の保存は、そのことを示し、オンラインで読めたら置き換える', async () => {
    const season = parseSeasonDocument(tournamentDoc({}, { lgid: ATDO }), TDID);
    const rows = parseGameRows(list(replayed())).games;
    // 旧版は、同じ枠の古い行も数えて保存していた。
    const matches = toMatchInputs(season, rows);
    const old = { leagueId: ATDO, tournamentId: TDID, savedAt: 1, title: 'Test League 1st', teams: [], divisions: ['A Division'], players: [], result: computeMoneyball(matches, [], seasonBases(ATDO, ['A Division'])) };
    expect(old.result.matchCount).toBe(6);
    await saveSnapshot(old, matches);

    stubN01(ATDO, () => 0);
    open(ATDO, TDID);
    await openElo();
    await vi.waitFor(() => expect(screen.getByTestId('moneyball-stats').textContent).toContain('再試合を重ねて数えている可能性'));
    cleanup();

    stubN01(ATDO, () => null, {}, replayed);
    open(ATDO, TDID);
    await openElo();
    await vi.waitFor(async () => expect((await loadSnapshot(ATDO, TDID))!.result.matchCount).toBe(5));
    expect(screen.getByTestId('moneyball-stats').textContent).not.toContain('再試合を重ねて');
  });
});
