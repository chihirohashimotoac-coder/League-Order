import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, renderHook, screen, waitFor } from '@testing-library/react';
import { MatchesApi } from '../../matches/api';
import type { SeasonData } from '../../matches/ui/useMatchContext';
import { c001Rows, list, tournamentDoc, TDID } from '../../matches/testFixtures';
import { loadSnapshot, saveSnapshot } from '../cache';
import { computeMoneyball } from '../eloEngine';
import { MoneyballSection } from '../ui/MoneyballViews';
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
    await saveSnapshot({ leagueId: 'lg', tournamentId: TDID, savedAt: 1, teams: [], players: [], result: computeMoneyball(games, []) }, games);
    hook.rerender({ ...props, failure: 'offline' });
    await waitFor(() => expect(hook.result.current.result?.matchCount).toBe(1));
  });

  it('the card finds a player whose id arrives with spaces around it', () => {
    const result = computeMoneyball([play(['a1'], ['b1'], 2, 0)], []);
    render(<MoneyballSection view={{ result, teams: new Map(), isStale: false, savedAt: null, title: null, loading: false, notice: null }} oid=" a1 " />);
    expect(screen.getByTestId('moneyball-card').textContent).toContain('総合Elo');
  });
});
