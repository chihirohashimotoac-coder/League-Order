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

  it('an older sync that finishes later does not replace a newer one', async () => {
    await saveSnapshot(snapshot('t1', 200), matches);
    await saveSnapshot(snapshot('t1', 100, matches.slice(0, 1)), matches.slice(0, 1));
    const loaded = await loadSnapshot('lg', 't1');
    expect(loaded?.savedAt).toBe(200);
    expect(loaded?.result.matchCount).toBe(2);
  });

  it('a partial read replaces a saved result only when it has at least as many games', async () => {
    await saveSnapshot(snapshot('t1', 1), matches);
    await saveSnapshot({ ...snapshot('t1', 2, matches.slice(0, 1)), partial: true }, matches.slice(0, 1));
    expect((await loadSnapshot('lg', 't1'))?.result.matchCount).toBe(2);
    await saveSnapshot({ ...snapshot('t1', 3), partial: true }, matches);
    expect((await loadSnapshot('lg', 't1'))?.savedAt).toBe(3);
  });

  it('a partial read that lost a game of a complete save does not replace it, even with as many games', async () => {
    await saveSnapshot(snapshot('t1', 1), matches);
    const other = [matches[0], play(['c'], ['d'], 2, 0)];
    await saveSnapshot({ ...snapshot('t1', 2, other), partial: true }, other);
    expect((await loadSnapshot('lg', 't1'))?.savedAt).toBe(1);
    // 一覧には残っていても集計に使えなくなった (出場順の欠けなど) ゲームも、落ちたと数える。
    const broken = [matches[0], { ...matches[1], teamA: { ...matches[1].teamA, players: [] } }, play(['c'], ['d'], 2, 0)];
    await saveSnapshot({ ...snapshot('t1', 3, broken), partial: true }, broken);
    expect((await loadSnapshot('lg', 't1'))?.savedAt).toBe(1);
    // 保存が欠けありのもの同士は、件数の条件だけ。
    await saveSnapshot({ ...snapshot('t2', 1), partial: true }, matches);
    await saveSnapshot({ ...snapshot('t2', 2, other), partial: true }, other);
    expect((await loadSnapshot('lg', 't2'))?.savedAt).toBe(2);
  });

  it('a recompute never mixes the games of one save with the season figures of another', async () => {
    const stats = (...ids: string[]) => ids.map((id) => ({ playerId: id, name: id, compositeStatsValue: 60 }));
    const before = { ...snapshot('t1', 1), players: stats('a', 'b') };
    before.result = { ...before.result, algoVersion: '0.9.0' };
    await saveSnapshot(before, [play(['a'], ['b'], 2, 0)]);
    const [loaded] = await Promise.all([loadSnapshot('lg', 't1'), saveSnapshot({ ...snapshot('t1', 2), players: stats('c', 'd') }, [play(['c'], ['d'], 2, 0)])]);
    expect(loaded?.result.players.map((p) => p.key)).toEqual(loaded?.players.map((p) => `id:${p.playerId}`));
  });

  it('never throws without IndexedDB', async () => {
    vi.stubGlobal('indexedDB', undefined);
    expect(await saveSnapshot(snapshot('t1', 1), matches)).toBe(false);
    expect(await loadSnapshot('lg', 't1')).toBeNull();
  });
});
