import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadSnapshot, saveSnapshot } from '../cache';
import { ALGO_VERSION } from '../config';
import { computeMoneyball } from '../eloEngine';
import { play } from './fixtures';

beforeEach(() => {
  globalThis.indexedDB = new IDBFactory();
});
afterEach(() => vi.unstubAllGlobals());

const matches = [play(['a'], ['b'], 2, 0), play(['b'], ['a'], 2, 1), play(['a'], ['b'], 0, 0, { finished: false })];
const snapshot = (tournamentId: string, savedAt: number, used = matches) => ({ leagueId: 'lg', tournamentId, savedAt, teams: [['AAAA', 'Arrows']] as [string, string][], players: [], result: computeMoneyball(used, []) });

describe('moneyball cache', () => {
  it('gives back what was saved, and the latest of the league when the season is unknown', async () => {
    expect(await loadSnapshot('lg', 't1')).toBeNull();
    expect(await saveSnapshot(snapshot('t1', 1), matches)).toBe(true);
    expect(await saveSnapshot(snapshot('t2', 2), matches)).toBe(true);
    expect((await loadSnapshot('lg', 't1'))?.result).toEqual(computeMoneyball(matches, []));
    expect((await loadSnapshot('lg', null))?.tournamentId).toBe('t2');
    expect(await loadSnapshot('other', null)).toBeNull();
  });

  it('recomputes from the finished games when the algorithm version changed', async () => {
    const old = snapshot('t1', 1);
    old.result = { ...old.result, algoVersion: '0.9.0', players: [] };
    await saveSnapshot(old, matches);
    const loaded = await loadSnapshot('lg', 't1');
    expect(loaded?.result.algoVersion).toBe(ALGO_VERSION);
    expect(loaded?.result.players).toEqual(computeMoneyball(matches, []).players);
    // 未終了のゲームは match_cache に入れない。
    expect(loaded?.result.skipped).toEqual({});
  });

  it('replaces the season’s games: a game n01 deleted does not come back', async () => {
    await saveSnapshot(snapshot('t1', 1), matches);
    const old = snapshot('t1', 2, matches.slice(0, 1));
    old.result.algoVersion = '0.9.0';
    await saveSnapshot(old, matches.slice(0, 1));
    expect((await loadSnapshot('lg', 't1'))?.result.matchCount).toBe(1);
  });

  it('never throws without IndexedDB', async () => {
    vi.stubGlobal('indexedDB', undefined);
    expect(await saveSnapshot(snapshot('t1', 1), matches)).toBe(false);
    expect(await loadSnapshot('lg', 't1')).toBeNull();
  });
});
