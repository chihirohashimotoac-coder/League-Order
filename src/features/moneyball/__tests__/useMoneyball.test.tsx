import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { MatchesApi } from '../../matches/api';
import type { SeasonData } from '../../matches/ui/useMatchContext';
import { c001Rows, list, tournamentDoc, TDID } from '../../matches/testFixtures';
import { loadSnapshot, saveSnapshot } from '../cache';
import { computeMoneyball } from '../eloEngine';
import { MoneyballSection, MoneyballStats } from '../ui/MoneyballViews';
import { useMoneyball } from '../useMoneyball';
import { play } from './fixtures';

beforeEach(() => {
  globalThis.indexedDB = new IDBFactory();
  vi.stubGlobal('fetch', async (input: string) => {
    const path = new URL(input).pathname.replace('/api/v1/', '');
    const body: Record<string, unknown> = { 'tournament/get': tournamentDoc(), 'match/list': list(c001Rows()), 'tournament/stats': { result: 0, stats: {} } };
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
  return { season, games: games.games, fixtures: [], cards: [], standings: null, standingsError: null, unreadableGames: 0, truncated: false, pending: false, gamesError: null, fixturesError: null };
}

describe('useMoneyball', () => {
  it('a season shown again from the same reads keeps the time it was first read', async () => {
    const api = new MatchesApi();
    const data = await seasonData(api);
    const props: Props = { enabled: true, leagueId: 'lg', tournamentId: TDID, data, fetchedAt: 100, failure: null, api };
    const hook = renderHook((p: Props) => useMoneyball(p), { initialProps: props });
    await waitFor(async () => expect((await loadSnapshot('lg', TDID))?.savedAt).toBe(100));
    hook.rerender({ ...props, data: { ...data }, fetchedAt: 200 });
    await waitFor(() => expect(hook.result.current.result).not.toBeNull());
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect((await loadSnapshot('lg', TDID))?.savedAt).toBe(100);
  });

  it('a failed re-read shows what another tab saved in the meantime', async () => {
    const api = new MatchesApi();
    const props: Props = { enabled: true, leagueId: 'lg', tournamentId: TDID, data: null, fetchedAt: 0, failure: null, api };
    const hook = renderHook((p: Props) => useMoneyball(p), { initialProps: props });
    await new Promise((resolve) => setTimeout(resolve, 50));
    const games = [play(['a'], ['b'], 2, 0)];
    await saveSnapshot({ leagueId: 'lg', tournamentId: TDID, savedAt: 1, teams: [], divisions: ['A', 'B'], players: [], result: computeMoneyball(games, []) }, games);
    hook.rerender({ ...props, failure: 'offline' });
    await waitFor(() => expect(hook.result.current.result?.matchCount).toBe(1));
    expect(hook.result.current.divisions).toEqual(['A', 'B']);
  });

  it('reads made while Elo+ was not shown keep their first time: a newer save of another tab stays', async () => {
    const api = new MatchesApi();
    const data = await seasonData(api);
    const props: Props = { enabled: false, leagueId: 'lg', tournamentId: TDID, data, fetchedAt: 100, failure: null, api };
    const hook = renderHook((p: Props) => useMoneyball(p), { initialProps: props });
    const games = [play(['a'], ['b'], 2, 0)];
    await saveSnapshot({ leagueId: 'lg', tournamentId: TDID, savedAt: 150, teams: [], players: [], result: computeMoneyball(games, []) }, games);
    // 別のシーズンを経由して戻り、初めて Elo+ を開く (応答は使い回し、取得時刻だけが新しい)。
    hook.rerender({ ...props, data: null, tournamentId: 'other' });
    hook.rerender({ ...props, enabled: true, data: { ...data }, fetchedAt: 200 });
    await waitFor(() => expect(hook.result.current.result?.matchCount).toBe(5));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect((await loadSnapshot('lg', TDID))?.savedAt).toBe(150);
  });

  it('a game list that fails shows what another tab saved in the meantime', async () => {
    const api = new MatchesApi();
    const data = await seasonData(api);
    const props: Props = { enabled: true, leagueId: 'lg', tournamentId: TDID, data: { ...data, games: [], pending: true }, fetchedAt: 100, failure: null, api };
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
    const props: Props = { enabled: true, leagueId: 'lg', tournamentId: TDID, data: null, fetchedAt: 0, failure: null, api };
    const hook = renderHook((p: Props) => useMoneyball(p), { initialProps: props });
    await new Promise((resolve) => setTimeout(resolve, 50));
    const games = [play(['a'], ['b'], 2, 0)];
    await saveSnapshot({ leagueId: 'lg', tournamentId: TDID, savedAt: 1, teams: [], players: [], result: computeMoneyball(games, []) }, games);
    hook.rerender({ ...props, data, fetchedAt: 100 });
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
    fireEvent.change(screen.getByRole('combobox', { name: 'ディビジョン' }), { target: { value: '1' } });
    expect(rows()).toEqual(['1 C', '2 D']);
    // チームで絞っても、順位はディビジョン内のまま。
    fireEvent.change(screen.getByRole('combobox', { name: 'チーム' }), { target: { value: 'BBBB' } });
    expect(rows()).toEqual(['2 D']);
  });

  it('a season with one division has no filter and no division names', () => {
    show(['A']);
    expect(screen.queryByRole('combobox', { name: 'ディビジョン' })).toBeNull();
    expect(screen.getByTestId('moneyball-stats').textContent).not.toContain('A Division');
  });
});
