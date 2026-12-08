import { afterEach, describe, expect, it } from 'vitest';
import { act, cleanup, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import { MatchBudgetError, MatchesApi } from '../api';
import type { AnalyticsOperation, AnalyticsTransport } from '../../analytics/api/readApi';
import { RequestGovernor } from '../governor';
import { buildCards } from '../cards';
import { parseFixtures, parseGameRows, parseSeasonDocument } from '../parse';
import { TDID, c001Rows, fixtures, list, tournamentDoc } from '../testFixtures';
import { AppStoreProvider } from '../../../state/appStore';
import { ResultsTab } from './ResultsTab';
import { PlayerCard } from './PlayerCard';
import { seasonGamesGap, useSeasonData } from './useMatchContext';
import type { SeasonData } from './useMatchContext';

/**
 * 試合一覧がシーズンの全試合でない (上限で打ち切り・取得失敗・読み込み中) ときに、一部の試合だけから
 * シーズン全体の成績・予測を出さないこと。公式の戦績と個々の試合はそのまま見られること。
 */

afterEach(cleanup);

/** c001 (AAAA 3-2 BBBB) が公式結果つきで終わったシーズン。 */
function seasonData(over: Partial<SeasonData> = {}): SeasonData {
  const season = parseSeasonDocument(tournamentDoc({ '0_c001': { AAAA: { BBBB: { r: 3 } }, BBBB: { AAAA: { r: 2 } } } }), TDID);
  const fx = parseFixtures(fixtures());
  const games = parseGameRows(list(c001Rows())).games;
  return { season, fixtures: fx, games, cards: buildCards(season, fx, games), standings: [], standingsError: null, unreadableGames: 0, truncated: false, pending: false, gamesError: null, fixturesError: null, ...over };
}

function api(fail?: (operation: AnalyticsOperation) => boolean): { api: MatchesApi; calls: AnalyticsOperation[] } {
  const calls: AnalyticsOperation[] = [];
  const transport: AnalyticsTransport = {
    request: async (operation) => {
      calls.push(operation);
      if (fail?.(operation)) throw new Error('down');
      return { result: 0, list: [] };
    },
  };
  return { api: new MatchesApi({ transport, governor: new RequestGovernor(1_000) }), calls };
}

const flush = (): Promise<void> => act(async () => {
  for (let i = 0; i < 5; i += 1) await Promise.resolve();
});

describe('seasonGamesGap', () => {
  it('names why the list is not the whole season, and nothing when it is', () => {
    expect(seasonGamesGap(seasonData())).toBeNull();
    expect(seasonGamesGap(seasonData({ truncated: true }))).toBe('シーズンの全試合を取得できていないため、成績を表示できません。');
    expect(seasonGamesGap(seasonData({ games: [], gamesError: '通信回数の上限 (120 回) に達したため、取得を止めました。' }))).toContain('試合一覧を取得できませんでした');
    expect(seasonGamesGap(seasonData({ games: [], pending: true }))).toBe('試合一覧を読み込み中です。');
  });
});

describe('the card detail (ResultsTab)', () => {
  function open(data: SeasonData): void {
    render(
      <AppStoreProvider>
        <ResultsTab data={data} registered={[]} api={api().api} onTeam={() => undefined} link={{ card: '0_c001' }} />
      </AppStoreProvider>,
    );
  }

  it('a whole season: kind win rates, Singles 01 average and the win-rate trail', async () => {
    open(seasonData());
    await flush();
    const intel = screen.getByTestId('intel-opponent');
    expect(intel.textContent).toContain('Singles 勝率');
    expect(intel.textContent).toMatch(/\d+%/);
    expect(intel.textContent).not.toContain('—');
    expect(screen.queryByTestId('intel-games-note')).toBeNull();
    expect(screen.getByTestId('card-trail')).toBeTruthy();
  });

  it.each([
    ['truncated', 'シーズンの全試合を取得できていない'],
    ['failed', '試合一覧を取得できませんでした'],
  ] as const)('a %s list: "—" and the reason, no prediction; official figures and the games stay', async (kind, reason) => {
    const base = seasonData();
    const data =
      kind === 'truncated'
        ? seasonData({ truncated: true })
        : seasonData({ games: [], cards: buildCards(base.season, base.fixtures, []), gamesError: '通信回数の上限 (120 回) に達したため、取得を止めました。' });
    open(data);
    await flush();
    const intel = screen.getByTestId('intel-opponent');
    expect(intel.textContent).toContain('対戦 (公式)');
    expect(intel.textContent).toContain('1勝0分0敗');
    expect(intel.textContent).not.toMatch(/Singles 勝率|%/);
    expect(within(intel).getByRole('row', { name: /Singles 01 平均/ }).textContent).toBe('—Singles 01 平均—');
    expect(screen.getByTestId('intel-games-note').textContent).toContain(reason);
    expect(screen.getByTestId('intel-h2h').textContent).toContain('3-2');
    expect(screen.queryByTestId('card-trail')).toBeNull();
    expect(screen.getByTestId('card-trail-note').textContent).toContain(reason);
    expect(screen.getByTestId('match-detail').textContent).toContain('公式結果 (n01)');
    if (kind === 'truncated') expect(screen.getAllByTestId('game-tab').length).toBeGreaterThan(0);
  });
});

describe('the player card', () => {
  const inStore = (node: React.JSX.Element): React.JSX.Element => <AppStoreProvider>{node}</AppStoreProvider>;
  const props = { oid: 'a1', name: 'A1', teamId: 'AAAA', orderTeamName: null, onOrder: () => undefined, onTeam: () => undefined, onClose: () => undefined, onPage: () => undefined };

  it('a whole season: the games counted and their throws read', async () => {
    const { api: reader, calls } = api();
    render(inStore(<PlayerCard {...props} data={seasonData()} api={reader} />));
    await flush();
    const card = screen.getByTestId('player-card');
    expect(card.textContent).toContain('Test League 1st 3 試合');
    expect(card.textContent).toContain('Singles 01 平均 (1 試合)');
    expect(screen.queryByTestId('player-card-games-note')).toBeNull();
    expect(calls.filter((operation) => operation === 'match/throws')).toHaveLength(3);
  });

  it('a truncated list: "—" for every season figure (never 0), the reason, and no throws read', async () => {
    const { api: reader, calls } = api();
    render(inStore(<PlayerCard {...props} data={seasonData({ truncated: true })} api={reader} />));
    await flush();
    const card = screen.getByTestId('player-card');
    expect(screen.getByTestId('player-card-games-note').textContent).toContain('シーズンの全試合を取得できていない');
    expect(card.textContent).not.toMatch(/\d+ 試合/);
    expect(card.querySelector('.pc-big')?.textContent).toBe('—');
    for (const value of card.querySelectorAll('.pc-grid dd')) expect(value.textContent).toBe('—');
    expect(card.textContent).not.toContain('種別ごとの勝率');
    expect(calls).not.toContain('match/throws');
    expect(screen.getByTestId('open-player-page')).toBeTruthy();
  });

  it('switching seasons: nothing of the previous season is shown while the next one loads', async () => {
    const { api: reader } = api();
    const view = render(inStore(<PlayerCard {...props} data={seasonData()} api={reader} />));
    await flush();
    expect(screen.getByTestId('player-card').textContent).toContain('3 試合');
    const next = seasonData();
    view.rerender(inStore(<PlayerCard {...props} data={{ ...next, games: [], cards: buildCards(next.season, [], []), pending: true }} api={reader} />));
    await flush();
    expect(screen.getByTestId('player-card-games-note').textContent).toContain('読み込み中');
    expect(screen.getByTestId('player-card').querySelector('.pc-big')?.textContent).toBe('—');
    for (const value of screen.getByTestId('player-card').querySelectorAll('.pc-grid dd')) expect(value.textContent).toBe('—');
  });

  it('a throws read that fails: "—" for the throw figures (never 0) and how many could not be read', async () => {
    const { api: reader } = api((operation) => operation === 'match/throws');
    render(inStore(<PlayerCard {...props} data={seasonData()} api={reader} />));
    await flush();
    const card = screen.getByTestId('player-card');
    const throwFigures = card.querySelectorAll('.pc-grid')[0].querySelectorAll('dd');
    expect(throwFigures).toHaveLength(5);
    for (const value of throwFigures) expect(value.textContent).toBe('—');
    expect(card.textContent).toContain('3 試合の記録を読めませんでした');
    // 試合一覧からの値 (平均・種別ごとの勝率) は出す。
    expect(card.querySelector('.pc-big')?.textContent).not.toBe('—');
    expect(card.textContent).toContain('種別ごとの勝率');
  });

  it('a finished game whose throws come back without legs counts as not read, never as 0', async () => {
    const { api: reader } = api();
    reader.throws = async () => ({ legs: [] }) as unknown as Awaited<ReturnType<MatchesApi['throws']>>;
    render(inStore(<PlayerCard {...props} data={seasonData()} api={reader} />));
    await flush();
    const throwFigures = screen.getByTestId('player-card').querySelectorAll('.pc-grid')[0].querySelectorAll('dd');
    for (const value of throwFigures) expect(value.textContent).toBe('—');
    expect(screen.getByTestId('player-card').textContent).toContain('3 試合の記録を読めませんでした');
  });

  it('other games of the same count: the throws are read again', async () => {
    const { api: reader, calls } = api();
    const view = render(inStore(<PlayerCard {...props} data={seasonData()} api={reader} />));
    await flush();
    const before = calls.filter((operation) => operation === 'match/throws').length;
    const base = seasonData();
    const games = base.games.map((game) => ({ ...game, mid: `${game.mid}_x` }));
    view.rerender(inStore(<PlayerCard {...props} data={{ ...base, games, cards: buildCards(base.season, base.fixtures, games) }} api={reader} />));
    await flush();
    expect(calls.filter((operation) => operation === 'match/throws').length).toBe(before * 2);
  });
});

describe('useSeasonData', () => {
  it('right after switching seasons, the previous season is never returned for the new one', async () => {
    const { api: reader } = api();
    reader.season = async (tdid: string) => parseSeasonDocument(tournamentDoc({}, { tdid }), tdid);
    reader.fixtures = async () => parseFixtures(fixtures());
    reader.standings = async () => [];
    reader.seasonGames = async () => ({ games: [], truncated: false, unreadable: 0, unsure: false });
    // 描画ごとの値を残す (act は effect まで流すので、最後の値だけでは最初の描画を見られない)。
    const seen: { id: string; shown: string | null }[] = [];
    const { result, rerender } = renderHook(({ id }) => {
      const load = useSeasonData(reader, id);
      seen.push({ id, shown: load.kind === 'ready' ? load.value.season.tournamentId : null });
      return load;
    }, { initialProps: { id: TDID } });
    await waitFor(() => expect(result.current.kind === 'ready' && !result.current.value.pending).toBe(true));
    rerender({ id: 't_Next_0002' });
    // 新しい季で描画したとき、前の季 (TDID) の ready を一度も返さない。
    expect(seen.filter((entry) => entry.id === 't_Next_0002' && entry.shown === TDID)).toEqual([]);
    await waitFor(() => expect(result.current.kind === 'ready' && result.current.value.season.tournamentId).toBe('t_Next_0002'));
  });

  it('a list stopped part way: the games read stay viewable, the reason is a read error, nothing is counted', async () => {
    const { api: reader } = api();
    const base = seasonData();
    reader.season = async () => base.season;
    reader.fixtures = async () => base.fixtures;
    reader.standings = async () => [];
    reader.seasonGames = async () => ({ games: base.games, truncated: true, unreadable: 0, unsure: false, failedAfter: '通信回数の上限 (120 回) に達したため、取得を止めました。' });
    const { result } = renderHook(() => useSeasonData(reader, TDID));
    await waitFor(() => expect(result.current.kind === 'ready' && !result.current.value.pending).toBe(true));
    const value = result.current.kind === 'ready' ? result.current.value : null;
    expect(value?.gamesError).toBe('通信回数の上限 (120 回) に達したため、取得を止めました。 (5 件まで取得)');
    expect(value?.truncated).toBe(true);
    expect(value?.cards.find((card) => card.key === '0_c001')?.games.filter((entry) => entry.game)).toHaveLength(5);
    expect(value && seasonGamesGap(value)).toContain('試合一覧を取得できませんでした');
  });

  it('the request budget running out is told as such (not as a connection error), with no games', async () => {
    const { api: reader } = api();
    reader.season = async () => parseSeasonDocument(tournamentDoc(), TDID);
    reader.fixtures = async () => parseFixtures(fixtures());
    reader.standings = async () => [];
    reader.seasonGames = async () => {
      throw new MatchBudgetError(120);
    };
    const { result } = renderHook(() => useSeasonData(reader, TDID));
    await waitFor(() => expect(result.current.kind === 'ready' && !result.current.value.pending).toBe(true));
    const value = result.current.kind === 'ready' ? result.current.value : null;
    expect(value?.gamesError).toBe('通信回数の上限 (120 回) に達したため、取得を止めました。');
    expect(value?.games).toEqual([]);
    expect(value && seasonGamesGap(value)).toContain('通信回数の上限');
  });
});
