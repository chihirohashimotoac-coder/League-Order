import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SEASON_RECORD_VERSION, loadCumulative, loadSeasonRecord, loadSnapshot, pruneLeagues, saveCumulative, saveSeasonRecord, saveSnapshot, savedScopes, seasonKey } from '../cache';
import { ALGO_VERSION, CACHED_LEAGUES } from '../config';
import { CUMULATIVE_RESULT_VERSION } from '../cumulative';
import { computeMoneyball } from '../eloEngine';
import { play } from './fixtures';

beforeEach(() => {
  globalThis.indexedDB = new IDBFactory();
});
afterEach(() => vi.unstubAllGlobals());

const matches = [play(['a'], ['b'], 2, 0), play(['b'], ['a'], 2, 1), play(['a'], ['b'], 0, 0, { finished: false })];
const snapshot = (tournamentId: string, savedAt: number, used = matches) => ({ leagueId: 'lg', tournamentId, savedAt, teams: [['AAAA', 'Arrows']] as [string, string][], players: [], result: computeMoneyball(used, []) });

describe('保存するリーグの上限', () => {
  const saveLeague = async (leagueId: string, savedAt: number): Promise<void> => {
    const tournamentId = `t_${leagueId}`;
    // 計算式の版を古くしておく: 読み直しは保存したゲームからの再計算になり、ゲームが残っているかも分かる。
    const result = { ...computeMoneyball(matches, []), algoVersion: '0.9.0' };
    await saveSnapshot({ ...snapshot(tournamentId, savedAt), leagueId, result }, matches);
    await saveSeasonRecord({ key: seasonKey(leagueId, tournamentId), leagueId, tournamentId, title: '', league: true, complete: true, final: true, savedAt, version: SEASON_RECORD_VERSION, teams: [], divisions: [], matches, players: [], members: null });
    await saveCumulative({ leagueId, tournamentId, seasonIds: [tournamentId], savedAt, result: { ...result, algoVersion: CUMULATIVE_RESULT_VERSION } });
    await pruneLeagues(leagueId);
  };
  const held = async (leagueId: string) => [(await loadSnapshot(leagueId, null))?.result.matchCount ?? null, !!(await loadCumulative(leagueId, null)), !!(await loadSeasonRecord(leagueId, `t_${leagueId}`))];

  it('上限を超えたら、最後の保存がいちばん古いリーグだけを、ゲームも含めて消す', async () => {
    const leagues = Array.from({ length: CACHED_LEAGUES }, (_, i) => `lg_${i}`);
    for (const [i, id] of leagues.entries()) await saveLeague(id, i + 1);
    for (const id of leagues) expect(await held(id), id).toEqual([2, true, true]);
    // いちばん古い lg_0 をもう一度見て、新しいリーグを開く: 次に古い lg_1 が消える。
    await saveLeague('lg_0', 100);
    await saveLeague('lg_new', 101);
    expect(await held('lg_1')).toEqual([null, false, false]);
    for (const id of ['lg_0', 'lg_2', 'lg_new']) expect(await held(id), id).toEqual([2, true, true]);
    // ゲームも残っていない (上のどれとも別に、保存の実体を数える)。
    const db = await new Promise<IDBDatabase>((resolve) => { const open = indexedDB.open('league_order_moneyball_db'); open.onsuccess = () => resolve(open.result); });
    const keys = await new Promise<IDBValidKey[]>((resolve) => { const all = db.transaction('match_cache').objectStore('match_cache').getAllKeys(); all.onsuccess = () => resolve(all.result); });
    db.close();
    expect(keys.filter((key) => String(key).startsWith('t_lg_1|'))).toEqual([]);
    expect(keys).toHaveLength(CACHED_LEAGUES * 2);
  });

  it('整理の途中で取りやめたら (別のリーグへの切替)、何も消さない', async () => {
    for (let i = 0; i <= CACHED_LEAGUES; i += 1) await saveSeasonRecord({ key: `lg_${i}|t`, leagueId: `lg_${i}`, tournamentId: 't', title: '', league: true, complete: true, final: true, savedAt: i + 1, version: SEASON_RECORD_VERSION, teams: [], divisions: [], matches: [], players: [], members: null });
    const controller = new AbortController();
    const pruning = pruneLeagues('lg_5', controller.signal);
    controller.abort();
    await pruning;
    expect(await loadSeasonRecord('lg_0', 't')).toBeTruthy();
    await pruneLeagues('lg_5');
    expect(await loadSeasonRecord('lg_0', 't')).toBeNull();
  });

  it('いま見ているリーグは、保存の時刻が古くても消さない', async () => {
    for (let i = 0; i < CACHED_LEAGUES; i += 1) await saveLeague(`lg_${i}`, 100 + i);
    await saveLeague('lg_now', 1);
    expect(await held('lg_now')).toEqual([2, true, true]);
    expect(await held('lg_0')).toEqual([null, false, false]);
  });

  it('保存の有無は、リーグ・シーズンごとに分かる', async () => {
    await saveSnapshot(snapshot('t1', 1), matches);
    expect(await savedScopes('lg', 't1')).toEqual({ season: true, cumulative: false });
    expect(await savedScopes('lg', null)).toEqual({ season: true, cumulative: false });
    expect(await savedScopes('lg', 't2')).toEqual({ season: false, cumulative: false });
    expect(await savedScopes('l', null)).toEqual({ season: false, cumulative: false });
  });
});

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
    // 1.0.0 = タグのしきい値を変える前の版。
    old.result = { ...old.result, algoVersion: '1.0.0', players: [] };
    await saveSnapshot(old, matches);
    const loaded = await loadSnapshot('lg', 't1');
    expect(loaded?.result.algoVersion).toBe(ALGO_VERSION);
    expect(loaded?.result.players).toEqual(computeMoneyball(matches, []).players);
    // 未終了のゲームは match_cache に入れない。
    expect(loaded?.result.skipped).toEqual({});
  });

  it('replaces the season’s games: a game n01 deleted does not come back', async () => {
    await saveSnapshot(snapshot('t1', 1), matches);
    const old = { ...snapshot('t1', 2, matches.slice(0, 1)), settled: ['0_c1'] };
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
  });

  it('a partial save is not replaced by a partial read that lost one of its games', async () => {
    const [c, d] = [play(['c'], ['d'], 2, 0), play(['e'], ['f'], 2, 0)];
    await saveSnapshot({ ...snapshot('t1', 1, [...matches, c]), partial: true }, [...matches, c]);
    await saveSnapshot({ ...snapshot('t1', 2, [matches[0], c, d]), partial: true }, [matches[0], c, d]);
    expect((await loadSnapshot('lg', 't1'))?.savedAt).toBe(1);
  });

  it('a game gone from the list is a deletion only when its card matches the official result, partial or not', async () => {
    await saveSnapshot(snapshot('t1', 1), matches);
    const left = [matches[0]];
    await saveSnapshot(snapshot('t1', 2, left), left);
    await saveSnapshot({ ...snapshot('t1', 3, left), partial: true }, left);
    expect((await loadSnapshot('lg', 't1'))?.savedAt).toBe(1);
    await saveSnapshot({ ...snapshot('t1', 4, left), partial: true, settled: ['0_c1'] }, left);
    expect((await loadSnapshot('lg', 't1'))?.savedAt).toBe(4);
  });

  it('a recompute never mixes the games of one save with the season figures of another', async () => {
    const stats = (...ids: string[]) => ids.map((id) => ({ playerId: id, name: id, compositeStatsValue: 60 }));
    const before = { ...snapshot('t1', 1), players: stats('a', 'b') };
    before.result = { ...before.result, algoVersion: '0.9.0' };
    await saveSnapshot(before, [play(['a'], ['b'], 2, 0)]);
    const [loaded] = await Promise.all([loadSnapshot('lg', 't1'), saveSnapshot({ ...snapshot('t1', 2), players: stats('c', 'd'), settled: ['0_c1'] }, [play(['c'], ['d'], 2, 0)])]);
    expect(loaded?.result.players.map((p) => p.key)).toEqual(loaded?.players.map((p) => `id:${p.playerId}`));
  });

  it('never throws without IndexedDB', async () => {
    vi.stubGlobal('indexedDB', undefined);
    expect(await saveSnapshot(snapshot('t1', 1), matches)).toBe(false);
    expect(await loadSnapshot('lg', 't1')).toBeNull();
    expect(await savedScopes('lg', 't1')).toEqual({ season: false, cumulative: false });
    await expect(pruneLeagues('lg')).resolves.toBeUndefined();
  });
});
