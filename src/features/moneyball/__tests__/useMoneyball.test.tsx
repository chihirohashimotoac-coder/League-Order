import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { MatchesApi } from '../../matches/api';
import type { SeasonData } from '../../matches/ui/useMatchContext';
import { formatClock, useSeasonData } from '../../matches/ui/useMatchContext';
import { c001Rows, fixtures, gameRow, list, side, tournamentDoc, TDID } from '../../matches/testFixtures';
import { toMatchInputs } from '../adapter';
import { loadSnapshot, saveSnapshot } from '../cache';
import { computeMoneyball } from '../eloEngine';
import { MoneyballSection, MoneyballStats } from '../ui/MoneyballViews';
import { useMoneyball } from '../useMoneyball';
import { play } from './fixtures';

beforeEach(() => {
  globalThis.indexedDB = new IDBFactory();
  vi.stubGlobal('fetch', async (input: string) => {
    const path = new URL(input).pathname.replace('/api/v1/', '');
    const body: Record<string, unknown> = { 'tournament/get': tournamentDoc(), 'match/list': list(c001Rows()), 'tournament/stats': { result: 0, stats: { a1: { score: 1000, darts: 60, tpid: 'AAAA', oname: 'A1' } } }, 'league/schedule/get': fixtures(), 'tournament/standings': { result: 0, groups: [] } };
    return new Response(JSON.stringify(body[path]), { status: 200 });
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

type Props = Parameters<typeof useMoneyball>[0];

async function seasonData(api: MatchesApi): Promise<SeasonData> {
  const season = await api.season(TDID);
  const games = await api.seasonGames(TDID);
  return { season, games: games.games, gamesReadAt: 100, fixtures: [], cards: [], standings: null, standingsError: null, unreadableGames: 0, truncated: false, pending: false, gamesError: null, fixturesError: null };
}

/** 観戦画面と同じつなぎ方: シーズンの読み取りを Elo+ に渡す。 */
function useWatched({ api, tid, enabled }: { api: MatchesApi; tid: string; enabled: boolean }) {
  const load = useSeasonData(api, tid);
  return useMoneyball({ enabled, leagueId: 'lg', tournamentId: tid, data: load.kind === 'ready' ? load.value : null, failure: null, api });
}

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 50));
/** 別のタブの保存。ゲームを持たないので、置き換えを止めるのは時刻だけ。 */
const otherTab = async (savedAt: number): Promise<void> => {
  await saveSnapshot({ leagueId: 'lg', tournamentId: TDID, savedAt, teams: [], players: [], result: computeMoneyball([], []) }, []);
};

describe('部門の基準レート', () => {
  it('3DA を読めたときも読めないときも、保存から作り直したときも、同じ Elo になる', async () => {
    const answer = globalThis.fetch;
    const LG = 'lg_l3hI_3397';
    const doc = tournamentDoc({}, { lgid: LG, lg_title: ['Bディビジョン', 'Aディビジョン', 'Cディビジョン'], lg_table: [['CCCC'], ['AAAA', 'BBBB'], ['DDDD']] });
    // 試合は 2 番目の部門 (A) で行われた。
    const rows = JSON.parse(JSON.stringify(c001Rows()).replaceAll('_lg_0_', '_lg_1_'));
    let failing = true;
    vi.stubGlobal('fetch', async (input: string) => {
      if (failing && input.includes('tournament/stats')) return new Response('{}', { status: 500 });
      return input.includes('tournament/get') ? new Response(JSON.stringify(doc)) : input.includes('match/list') ? new Response(JSON.stringify(list(rows))) : answer(input);
    });
    const read = async () => {
      const api = new MatchesApi();
      const hook = renderHook((p: Props) => useMoneyball(p), { initialProps: { enabled: true, leagueId: LG, tournamentId: TDID, data: await seasonData(api), failure: null, api } });
      await waitFor(() => expect(hook.result.current.result).not.toBeNull());
      return hook.result.current;
    };
    const elos = (view: Awaited<ReturnType<typeof read>>) => view.result!.players.map((p) => [p.key, p.history]);
    const without = await read();
    expect(without.notice).toContain('3DA を取得できないため');
    // a1 の初戦はガロンの勝ち (+4)。
    expect(without.result!.players.find((p) => p.playerId === 'a1')!.history.slice(0, 2)).toEqual([1575, 1579]);
    failing = false;
    const online = await read();
    expect(online.notice ?? '').not.toContain('3DA');
    expect(elos(online)).toEqual(elos(without));
    await waitFor(async () => expect(await loadSnapshot(LG, TDID)).not.toBeNull());
    const saved = (await loadSnapshot(LG, TDID))!;
    await saveSnapshot({ ...saved, result: { ...saved.result, algoVersion: '1.0.1', players: [] } }, toMatchInputs((await seasonData(new MatchesApi())).season, (await seasonData(new MatchesApi())).games));
    expect((await loadSnapshot(LG, TDID))!.result.players).toEqual(online.result!.players);
  });
});

describe('保存の時刻は試合一覧を取得した時刻', () => {
  afterEach(() => vi.restoreAllMocks());

  it('a season left before its standings arrived keeps the time of its game list', async () => {
    const answer = globalThis.fetch;
    let release = (): void => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    vi.stubGlobal('fetch', async (input: string) => {
      if (input.includes('tournament/standings') && input.includes(TDID)) await held;
      return answer(input);
    });
    const now = vi.spyOn(Date, 'now').mockReturnValue(100);
    const api = new MatchesApi();
    const hook = renderHook(useWatched, { initialProps: { api, tid: TDID, enabled: false } });
    await settle();
    hook.rerender({ api, tid: 'other', enabled: false });
    await otherTab(150);
    now.mockReturnValue(200);
    hook.rerender({ api, tid: TDID, enabled: true });
    release();
    await waitFor(() => expect(hook.result.current.result?.matchCount).toBe(5));
    await settle();
    expect((await loadSnapshot('lg', TDID))?.savedAt).toBe(150);
  });

  it('a refresh is saved with its own time, not that of the list it replaces', async () => {
    const answer = globalThis.fetch;
    const now = vi.spyOn(Date, 'now').mockReturnValue(100);
    const hook = renderHook(useWatched, { initialProps: { api: new MatchesApi(), tid: TDID, enabled: true } });
    await waitFor(async () => expect((await loadSnapshot('lg', TDID))?.savedAt).toBe(100));
    await otherTab(150);
    now.mockReturnValue(200);
    const extra = gameRow('c002', 'CCCC', 'DDDD', 'sg01', [side('CCCC', [['c1', 'C1']], 2, 900, 45), side('DDDD', [['d1', 'D1']], 0, 700, 42)]);
    vi.stubGlobal('fetch', async (input: string) => (input.includes('match/list') ? new Response(JSON.stringify(list([...c001Rows(), extra]))) : answer(input)));
    hook.rerender({ api: new MatchesApi(), tid: TDID, enabled: true });
    await waitFor(() => expect(hook.result.current.result?.matchCount).toBe(6));
    await waitFor(async () => expect((await loadSnapshot('lg', TDID))?.savedAt).toBe(200));
  });

  it('a game list read again is saved as old as the season figures it is shown with', async () => {
    const answer = globalThis.fetch;
    let failing = true;
    vi.stubGlobal('fetch', async (input: string) => (failing && input.includes('match/list') ? new Response('{}', { status: 500 }) : answer(input)));
    const now = vi.spyOn(Date, 'now').mockReturnValue(100);
    const api = new MatchesApi();
    await api.playerStats(TDID);
    const hook = renderHook(useWatched, { initialProps: { api, tid: TDID, enabled: true } });
    await settle();
    hook.rerender({ api, tid: 'other', enabled: true });
    await otherTab(150);
    failing = false;
    now.mockReturnValue(200);
    hook.rerender({ api, tid: TDID, enabled: true });
    await waitFor(() => expect(hook.result.current.result?.matchCount).toBe(5));
    await settle();
    expect((await loadSnapshot('lg', TDID))?.savedAt).toBe(150);
  });

  it('a season that could not be read shows the saved result without repeating the error the screen already shows', async () => {
    const games = [play(['a'], ['b'], 2, 0)];
    await saveSnapshot({ leagueId: 'lg', tournamentId: TDID, savedAt: 1, teams: [], players: [], result: computeMoneyball(games, []), replaysDropped: true }, games);
    const hook = renderHook((p: Props) => useMoneyball(p), { initialProps: { enabled: true, leagueId: 'lg', tournamentId: TDID, data: null, failure: '接続できません', api: new MatchesApi() } });
    await waitFor(() => expect(hook.result.current.isStale).toBe(true));
    // 一覧は上の再試行欄があるので省き、選手カード (その欄が隠れる) には残す。
    expect(hook.result.current.listNotice).toBeNull();
    expect(hook.result.current.notice).toBe('接続できません');
    const view = hook.result.current;
    render(<MoneyballStats view={view} />);
    expect(screen.getByTestId('moneyball-stats').querySelector('.notice.warn')).toBeNull();
    render(<MoneyballSection view={view} oid="a" />);
    expect(screen.getByTestId('moneyball-card').textContent).toContain('接続できません');
  });

  it('season stats that answer with no figures keep the saved ones', async () => {
    const api = new MatchesApi();
    const data = await seasonData(api);
    const games = [play(['a'], ['b'], 2, 0)];
    const players = [{ playerId: 'a', name: 'A', compositeStatsValue: 60 }];
    await saveSnapshot({ leagueId: 'lg', tournamentId: TDID, savedAt: 1, teams: [], players, result: computeMoneyball(games, players) }, games);
    api.playerStats = () => Promise.resolve([]);
    const hook = renderHook((p: Props) => useMoneyball(p), { initialProps: { enabled: true, leagueId: 'lg', tournamentId: TDID, data, failure: null, api } });
    // この理由は画面のほかの場所に出ないので、保存を表示していても残す。
    await waitFor(() => expect(hook.result.current.notice).toContain('3DA'));
    await settle();
    expect(hook.result.current.isStale).toBe(true);
    expect((await loadSnapshot('lg', TDID))?.savedAt).toBe(1);
  });
});

describe('useMoneyball', () => {
  it('a season shown again from the same reads keeps the time of the read', async () => {
    const api = new MatchesApi();
    vi.spyOn(Date, 'now').mockReturnValue(100);
    const first = (await api.seasonGames(TDID)).readAt;
    vi.spyOn(Date, 'now').mockReturnValue(200);
    expect([first, (await api.seasonGames(TDID)).readAt]).toEqual([100, 100]);
    vi.restoreAllMocks();
  });

  it('a failed re-read shows what another tab saved in the meantime', async () => {
    const api = new MatchesApi();
    const props: Props = { enabled: true, leagueId: 'lg', tournamentId: TDID, data: null, failure: null, api };
    const hook = renderHook((p: Props) => useMoneyball(p), { initialProps: props });
    await new Promise((resolve) => setTimeout(resolve, 50));
    const games = [play(['a'], ['b'], 2, 0)];
    await saveSnapshot({ leagueId: 'lg', tournamentId: TDID, savedAt: 1, teams: [], divisions: ['A', 'B'], players: [], result: computeMoneyball(games, []) }, games);
    hook.rerender({ ...props, failure: 'offline' });
    await waitFor(() => expect(hook.result.current.result?.matchCount).toBe(1));
    expect(hook.result.current.divisions).toEqual(['A', 'B']);
  });

  it('a game list that fails shows what another tab saved in the meantime', async () => {
    const api = new MatchesApi();
    const data = await seasonData(api);
    const props: Props = { enabled: true, leagueId: 'lg', tournamentId: TDID, data: { ...data, games: [], pending: true }, failure: null, api };
    const hook = renderHook((p: Props) => useMoneyball(p), { initialProps: props });
    await new Promise((resolve) => setTimeout(resolve, 50));
    const games = [play(['a'], ['b'], 2, 0)];
    await saveSnapshot({ leagueId: 'lg', tournamentId: TDID, savedAt: 1, teams: [], players: [], result: computeMoneyball(games, []) }, games);
    hook.rerender({ ...props, data: { ...data, games: [], gamesError: 'HTTP 429' } });
    await waitFor(() => expect(hook.result.current.result?.matchCount).toBe(1));
    expect(hook.result.current.isStale).toBe(true);
  });

  it('season stats that fail show what another tab saved in the meantime', async () => {
    const api = new MatchesApi();
    const data = await seasonData(api);
    api.playerStats = () => Promise.reject(new Error('HTTP 429'));
    const props: Props = { enabled: true, leagueId: 'lg', tournamentId: TDID, data: null, failure: null, api };
    const hook = renderHook((p: Props) => useMoneyball(p), { initialProps: props });
    await new Promise((resolve) => setTimeout(resolve, 50));
    const games = [play(['a'], ['b'], 2, 0)];
    await saveSnapshot({ leagueId: 'lg', tournamentId: TDID, savedAt: 1, teams: [], players: [], result: computeMoneyball(games, []) }, games);
    hook.rerender({ ...props, data });
    await waitFor(() => expect(hook.result.current.isStale).toBe(true));
    expect(hook.result.current.result?.matchCount).toBe(1);
  });

  it('the card finds a player whose id arrives with spaces around it', () => {
    const result = computeMoneyball([play(['a1'], ['b1'], 2, 0)], []);
    render(<MoneyballSection view={{ result, teams: new Map(), divisions: [], isStale: false, savedAt: null, title: null, loading: false, notice: null }} oid=" a1 " />);
    expect(screen.getByTestId('moneyball-card').textContent).toContain('総合Elo');
  });
});

describe('MoneyballStats のディビジョン', () => {
  // A: a が 1 勝。B: c が 2 勝 (a より Elo が高い)。
  const result = computeMoneyball([play(['a'], ['b'], 2, 0), play(['c'], ['d'], 2, 0, { division: 1 }), play(['c'], ['d'], 2, 0, { division: 1 })], []);
  const show = (divisions: string[]): void => {
    render(<MoneyballStats view={{ result, teams: new Map(), divisions, isStale: false, savedAt: null, title: null, loading: false, notice: null }} />);
    fireEvent.click(screen.getByRole('checkbox'));
  };
  const rows = (): string[] => screen.getAllByTestId('moneyball-row').map((row) => `${row.querySelector('.moneyball-rank')!.textContent} ${row.querySelector('strong')!.textContent}`);

  it('filters by division, ranks inside it and names it on each row', () => {
    show(['A', 'B']);
    expect(rows()).toEqual(['1 C', '2 A', '3 B', '4 D']);
    expect(screen.getAllByTestId('moneyball-row')[0].textContent).toContain('B Division');
    fireEvent.change(screen.getByRole('combobox', { name: 'ディビジョン' }), { target: { value: '0' } });
    expect(rows()).toEqual(['1 A', '2 B']);
    // 絞り込み中は、行のディビジョン表記を省く。
    expect(screen.getAllByTestId('moneyball-row')[0].textContent).not.toContain('Division');
    fireEvent.change(screen.getByRole('combobox', { name: 'ディビジョン' }), { target: { value: '1' } });
    expect(rows()).toEqual(['1 C', '2 D']);
    // チームで絞っても、順位はディビジョン内のまま。
    fireEvent.change(screen.getByRole('combobox', { name: 'チーム' }), { target: { value: 'BBBB' } });
    expect(rows()).toEqual(['2 D']);
  });

  it('a team chosen with every division shows each player’s rank in their division', () => {
    show(['A', 'B']);
    fireEvent.change(screen.getByRole('combobox', { name: 'チーム' }), { target: { value: 'BBBB' } });
    expect(rows()).toEqual(['2 B', '2 D']);
    fireEvent.change(screen.getByRole('combobox', { name: 'チーム' }), { target: { value: 'AAAA' } });
    expect(rows()).toEqual(['1 C', '1 A']);
  });

  it('a player whose division is unknown gets no rank inside a division, and does not split a one-division season', () => {
    // a は 2 勝で Elo が上。c は部門が読めない試合、e はシーズンにない部門番号の試合。
    const mixed = computeMoneyball([play(['a'], ['b'], 2, 0), play(['a'], ['b'], 2, 0), play(['c'], ['d'], 2, 0, { division: null }), play(['e'], ['f'], 2, 0, { division: 2 })], []);
    const open = (divisions: string[]): void => {
      cleanup();
      render(<MoneyballStats view={{ result: mixed, teams: new Map(), divisions, isStale: false, savedAt: null, title: null, loading: false, notice: null }} />);
      fireEvent.click(screen.getByRole('checkbox'));
      fireEvent.change(screen.getByRole('combobox', { name: 'チーム' }), { target: { value: 'AAAA' } });
    };
    open(['A', 'B']);
    expect(rows()).toEqual(['1 A', '— C', '— E']);
    open(['A']);
    expect(rows()).toEqual(['1 A', '2 C', '2 E']);
  });

  it('a season with one division has no filter and no division names', () => {
    show(['A']);
    expect(screen.queryByRole('combobox', { name: 'ディビジョン' })).toBeNull();
    expect(screen.getByTestId('moneyball-stats').textContent).not.toContain('A Division');
  });
});

describe('集計できない新しい再試合の行', () => {
  type Row = Record<string, unknown> & { schid: string; startTime: number; statsData: Record<string, unknown>[] };
  const slot = (id: string): Row => (c001Rows() as Row[]).find((row) => row.schid === id)!;
  /** sg01 の、開始時刻が新しく、片側の出場順がない終了行。 */
  const broken = (): Row => ({ ...slot('sg01'), mid: 'm_broken', startTime: slot('sg01').startTime + 9999, statsData: slot('sg01').statsData.map((entry, index) => (index ? entry : { ...entry, order: [] })) });
  const show = async (rows: unknown[], results: Parameters<typeof tournamentDoc>[0] = {}, unreadableGames = 0, onView: (view: ReturnType<typeof useMoneyball>) => void = () => undefined) => {
    const base = globalThis.fetch;
    vi.stubGlobal('fetch', async (input: string) => (input.includes('match/list') ? new Response(JSON.stringify(list(rows))) : input.includes('tournament/get') ? new Response(JSON.stringify(tournamentDoc(results))) : base(input)));
    const api = new MatchesApi();
    const at = Date.now();
    const hook = renderHook((p: Props) => {
      const view = useMoneyball(p);
      onView(view);
      return view;
    }, { initialProps: { enabled: true, leagueId: 'lg', tournamentId: TDID, data: { ...(await seasonData(api)), gamesReadAt: at, unreadableGames }, failure: null, api } });
    await waitFor(() => expect(hook.result.current.result).not.toBeNull());
    await settle();
    return hook.result.current;
  };
  const games = async () => (await loadSnapshot('lg', TDID))!.result;

  it('有効な古い行を置き換えず、完全な保存結果も減らさない', async () => {
    await show(c001Rows());
    const before = await games();
    expect(before.matchCount).toBe(5);
    const view = await show([...c001Rows(), broken()]);
    expect(view.result!.matchCount).toBe(5);
    expect(await games()).toEqual(before);
    expect(view.notice).toContain('取得できなかった');
  });

  it('有効な行が一覧になければ、公式結果と数が合っていても、完全な保存結果を残す', async () => {
    // c001 は AAAA が 3-2 で勝った: 行の数は公式結果と合う。
    const official = { '0_c001': { AAAA: { BBBB: { r: 3 } }, BBBB: { AAAA: { r: 2 } } } };
    await show(c001Rows(), official);
    const before = await games();
    await show([...c001Rows().filter((row) => (row as Row).schid !== 'sg01'), broken()], official);
    expect(await games()).toEqual(before);
  });

  /** sg01 の、旧行より新しく broken より古い、未終了の行。 */
  const unfinished = (): Row => ({ ...slot('sg01'), mid: 'm_live', startTime: slot('sg01').startTime + 5000, endMatch: 0 });
  const emptied = (row: Row): Row => ({ ...row, statsData: row.statsData.map((entry, index) => (index ? entry : { ...entry, order: [] })) });
  const others = () => c001Rows().filter((row) => (row as Row).schid !== 'sg01');
  const saved = () => loadSnapshot('lg', TDID);

  it.each([
    ['有効な旧行・新しい未終了行・最も新しい片側空の終了行', () => [...c001Rows(), unfinished(), broken()]],
    ['旧行・新行とも片側空の終了行', () => [...others(), emptied(slot('sg01')), broken()]],
    ['旧行・新行とも未終了行', () => [...others(), { ...slot('sg01'), endMatch: 0 }, unfinished()]],
    ['有効な旧行と、より新しい片側空の終了行', () => [...c001Rows(), broken()]],
  ])('%s: 完全な保存結果は、内容・欠けフラグ・保存時刻とも変えない', async (_name, rows) => {
    await show(c001Rows());
    const before = await saved();
    expect([before!.result.matchCount, before!.partial]).toEqual([5, false]);
    const view = await show(rows());
    expect(await saved()).toEqual(before);
    // 画面 (ランキングと選手カードは同じ `view`) は、保存先に実際に残っているものを、その取得時刻とともに出す。
    expect([view.result, view.isStale, view.savedAt]).toEqual([before!.result, true, before!.savedAt]);
    expect(view.notice).toContain('今回は一部の試合を取得できなかった可能性があるため、保存済みの結果を表示しています');
    render(<><MoneyballStats view={view} /><MoneyballSection view={view} oid="a1" /></>);
    const a1 = before!.result.players.find((p) => p.playerId === 'a1')!;
    expect(screen.getByTestId('moneyball-card').textContent).toContain(a1.elo.toFixed(0));
    expect(screen.getAllByTestId('moneyball-stale')[0].textContent).toContain(`${formatClock(before!.savedAt)} に取得した結果`);
  });

  it.each([
    ['旧行・新行とも未終了行', () => [...others(), { ...slot('sg01'), endMatch: 0 }, unfinished()]],
    ['旧行・新行とも片側空の終了行', () => [...others(), emptied(slot('sg01')), broken()]],
    ['旧行だけが未終了に戻った行', () => [...others(), { ...slot('sg01'), endMatch: 0 }]],
  ])('公式結果の件数が減っても、旧行が一覧に残っていれば削除とみなさない (%s)', async (_name, rows) => {
    const official = (r: number) => ({ '0_c001': { AAAA: { BBBB: { r } }, BBBB: { AAAA: { r: 2 } } } });
    await show(c001Rows(), official(3));
    const before = await saved();
    expect([before!.result.matchCount, before!.partial]).toEqual([5, false]);
    const view = await show(rows(), official(2));
    expect(await saved()).toEqual(before);
    expect(view.result).toEqual(before!.result);
  });

  it('公式結果の件数が減り、旧行が一覧から消えていれば、正式な削除として保存も画面も更新する', async () => {
    const official = (r: number) => ({ '0_c001': { AAAA: { BBBB: { r } }, BBBB: { AAAA: { r: 2 } } } });
    await show(c001Rows(), official(3));
    // sg01 は AAAA が取った枠 (3-2 → 2-2)。
    const view = await show(others(), official(2));
    expect([view.result!.matchCount, view.isStale, view.notice]).toEqual([4, false, null]);
    expect(await saved()).toMatchObject({ partial: false, result: { matchCount: 4 } });
  });

  it('旧行が読めない形で残っているかもしれない間は、公式結果の件数だけで削除とみなさない', async () => {
    const official = (r: number) => ({ '0_c001': { AAAA: { BBBB: { r } }, BBBB: { AAAA: { r: 2 } } } });
    await show(c001Rows(), official(3));
    const before = await saved();
    await show(others(), official(2), 1);
    expect(await saved()).toEqual(before);
  });

  it('保存先に書けないときは、完全な新しい結果を画面に出す (古い保存に戻さない)', async () => {
    await show(others());
    expect((await saved())!.result.matchCount).toBe(4);
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = () => {
      throw new DOMException('quota', 'QuotaExceededError');
    };
    try {
      const view = await show(c001Rows());
      expect([view.result!.matchCount, view.isStale]).toEqual([5, false]);
    } finally {
      IDBObjectStore.prototype.put = put;
    }
  });

  it('保存先に書けず、欠けと判定できないまま試合が減ったときは、保存済みの結果と案内を出す', async () => {
    await show(c001Rows());
    const before = await saved();
    const transaction = IDBDatabase.prototype.transaction;
    IDBDatabase.prototype.transaction = function (this: IDBDatabase, ...args: Parameters<IDBDatabase['transaction']>) {
      if (args[1] === 'readwrite') throw new DOMException('quota', 'QuotaExceededError');
      return transaction.apply(this, args);
    };
    try {
      const view = await show(others());
      expect(await saved()).toEqual(before);
      expect([view.result!.matchCount, view.isStale, view.savedAt]).toEqual([5, true, before!.savedAt]);
      expect(view.notice).toContain('今回は一部の試合を取得できなかった');
      render(<><MoneyballStats view={view} /><MoneyballSection view={view} oid="a1" /></>);
      expect(screen.getByTestId('moneyball-stats').textContent).toContain('5試合を集計');
      expect(screen.getByTestId('moneyball-card').textContent).toContain(before!.result.players.find((p) => p.playerId === 'a1')!.elo.toFixed(0));
    } finally {
      IDBDatabase.prototype.transaction = transaction;
    }
  });

  it('完全な新しい結果を取得できれば、画面も保存も新しくなる', async () => {
    await show(others());
    const view = await show(c001Rows());
    expect([view.result!.matchCount, view.isStale, view.notice, (await saved())!.result.matchCount]).toEqual([5, false, null, 5]);
  });

  it.each([
    ['欠けのある応答', () => [...others(), emptied(slot('sg01')), broken()]],
    ['行が消えただけの応答', () => others()],
  ])('保存を見送るまでの間も、減った集計を一瞬も見せない (%s)', async (_name, rows) => {
    await show(c001Rows());
    const seen: number[] = [];
    await show(rows(), {}, 0, (view) => view.result && seen.push(view.result.matchCount));
    expect(new Set(seen)).toEqual(new Set([5]));
  });

  it('欠けのある一覧でも、新しいゲームが増えていれば保存する。そのときは「上書きしていない」と表示しない', async () => {
    await show(others());
    expect((await saved())!.result.matchCount).toBe(4);
    const extra = { ...slot('sg01'), mid: 'm_sg02_broken', schid: 'sg02', startTime: slot('sg02').startTime + 9999, statsData: broken().statsData };
    const view = await show([...c001Rows(), extra]);
    expect(await saved()).toMatchObject({ partial: true, result: { matchCount: 5 } });
    expect(view.notice).toContain('欠け');
    expect(view.notice).not.toContain('上書きして');
  });

  it('保存がまだないときも、欠けのある結果だけを保存したことと食い違う案内を出さない', async () => {
    const view = await show([...c001Rows(), broken()]);
    expect((await saved())!.partial).toBe(true);
    expect(view.notice).not.toContain('上書きし');
  });

  it('有効な新しい終了行があれば、間に使えない行があっても 1 件として置き換える', async () => {
    await show(c001Rows());
    const again = { ...slot('sg01'), mid: 'm_again', startTime: slot('sg01').startTime + 8000, statsData: [...slot('sg01').statsData].map((entry, index) => ({ ...entry, winLegs: index ? 2 : 0 })) };
    const view = await show([...c001Rows(), unfinished(), again]);
    expect([view.result!.matchCount, view.notice]).toEqual([5, null]);
    expect(await saved()).toMatchObject({ partial: false, result: { matchCount: 5 } });
    expect((await saved())!.result.players.find((p) => p.playerId === 'b1')!.wins).toBe(1);
  });
});

describe('保存した結果の時刻の表示', () => {
  const view = (savedAt: number | null): Parameters<typeof MoneyballStats>[0]['view'] => ({ result: computeMoneyball([play(['a'], ['b'], 2, 0)], []), teams: new Map(), divisions: [], isStale: true, savedAt, title: null, loading: false, notice: null });

  it('取得から時間がたって保存しても、取得した時刻を、取得した時刻として示す', async () => {
    const fetchedAt = new Date(2026, 0, 2, 3, 4).getTime();
    vi.spyOn(Date, 'now').mockReturnValue(new Date(2026, 0, 2, 9, 30).getTime());
    await otherTab(fetchedAt);
    vi.restoreAllMocks();
    render(<MoneyballStats view={view((await loadSnapshot('lg', TDID))!.savedAt)} />);
    expect(screen.getByTestId('moneyball-stale').textContent).toContain('1/2 03:04 に取得した結果');
    expect(screen.getByTestId('moneyball-stale').textContent).not.toMatch(/に保存した|09:30/);
  });

  it('取得時刻が分からない結果は、1970 年の時刻を出さずに、分からないと示す', () => {
    render(<MoneyballStats view={view(0)} />);
    expect(screen.getByTestId('moneyball-stale').textContent).toContain('取得時刻の分からない結果');
  });
});
