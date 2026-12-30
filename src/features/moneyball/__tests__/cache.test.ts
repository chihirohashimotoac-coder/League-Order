import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MONEYBALL_DB_NAME, SEASON_RECORD_VERSION, clearMoneyballDatabase, loadCumulative, loadSeasonRecord, loadSnapshot, pruneLeagues, saveCumulative, saveSeasonRecord, saveSnapshot, savedScopes, seasonKey } from '../cache';
import { ALGO_VERSION, CACHED_LEAGUES } from '../config';
import { CUMULATIVE_RESULT_VERSION, computeCumulative } from '../cumulative';
import { computeMoneyball } from '../eloEngine';
import type { SeasonRecord } from '../cache';
import type { MoneyballMatchInput } from '../types';
import { play } from './fixtures';

beforeEach(() => {
  globalThis.indexedDB = new IDBFactory();
});
afterEach(() => vi.unstubAllGlobals());

const matches = [play(['a'], ['b'], 2, 0), play(['b'], ['a'], 2, 1), play(['a'], ['b'], 0, 0, { finished: false })];
const snapshot = (tournamentId: string, savedAt: number, used = matches) => ({ leagueId: 'lg', tournamentId, savedAt, teams: [['AAAA', 'Arrows']] as [string, string][], divisions: ['A'], players: [], result: computeMoneyball(used, []) });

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
    expect(await saveSnapshot(snapshot('t1', 1), matches)).toBe('stored');
    expect(await saveSnapshot(snapshot('t2', 2), matches)).toBe('stored');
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

  /** 旧版 (一律 1500 開始) の保存。3 部門の A で 1 ゲーム、C で 1 ゲーム。 */
  const ranked = [play(['a'], ['b'], 2, 0, { division: 0 }), play(['c'], ['d'], 2, 0, { division: 2 })];
  const oldAtdo = () => ({ ...snapshot('t1', 1, ranked), leagueId: 'lg_l3hI_3397', divisions: ['Aディビジョン', 'Bディビジョン', 'Cディビジョン'] as string[] | undefined, result: { ...computeMoneyball(ranked, []), algoVersion: '1.0.1' } });

  it('旧版の保存は、保存した試合と部門名から基準レートつきで作り直す (試合は残る)', async () => {
    await saveSnapshot(oldAtdo(), ranked);
    for (let i = 0; i < 2; i += 1) {
      const players = (await loadSnapshot('lg_l3hI_3397', i ? null : 't1'))?.result.players;
      expect(players?.map((p) => [p.playerId, p.elo])).toEqual([['a', 1591], ['b', 1559], ['c', 1441], ['d', 1409]]);
    }
  });

  it('作り直しに要る部門名か試合がなければ、旧版の結果も返さない', async () => {
    await saveSnapshot({ ...oldAtdo(), divisions: undefined }, ranked);
    expect(await loadSnapshot('lg_l3hI_3397', 't1')).toBeNull();
    await saveSnapshot({ ...oldAtdo(), tournamentId: 't2' }, []);
    expect(await loadSnapshot('lg_l3hI_3397', 't2')).toBeNull();
    // 一部だけ残っている・数えられないゲームに変わっている: 残りだけで計算すると、所属も初期値も変わる。
    await saveSnapshot({ ...oldAtdo(), tournamentId: 't3' }, ranked.slice(0, 1));
    expect(await loadSnapshot('lg_l3hI_3397', 't3')).toBeNull();
    await saveSnapshot({ ...oldAtdo(), tournamentId: 't4' }, [ranked[0], { ...ranked[1], startTimeMs: null }]);
    expect(await loadSnapshot('lg_l3hI_3397', 't4')).toBeNull();
  });

  it('旧版の通算は、保存したシーズンの入力 (同じ版のまま) から作り直す。入力が欠ければ返さない', async () => {
    const record = (tournamentId: string, division: number) => ({ key: seasonKey('lg_l3hI_3397', tournamentId), leagueId: 'lg_l3hI_3397', tournamentId, title: tournamentId, league: true, complete: true, final: true, savedAt: 1, version: SEASON_RECORD_VERSION, teams: [], divisions: ['Aディビジョン', 'Bディビジョン', 'Cディビジョン'], matches: [play(['a'], ['b'], 2, 0, { division })], players: [], members: [] });
    const records = [record('s1', 1), record('s2', 0)];
    for (const r of records) await saveSeasonRecord(r);
    const old = { leagueId: 'lg_l3hI_3397', tournamentId: 's2', seasonIds: ['s1', 's2'], savedAt: 1, result: { ...computeCumulative(records), players: [], algoVersion: '1.1.0/1.0.1' } };
    await saveCumulative(old);
    const loaded = (await loadCumulative('lg_l3hI_3397', 's2'))?.result;
    // B で 1516 → A へ昇格: 1575 + 0.95 × (1516 - 1575) = 1518.95。
    expect(loaded?.players.find((p) => p.playerId === 'a')?.history.slice(0, 3)).toEqual([1500, 1516, expect.closeTo(1518.95, 9)]);
    expect(loaded).toEqual(computeCumulative(records));
    await saveCumulative({ ...old, seasonIds: ['s0', 's1', 's2'] });
    expect(await loadCumulative('lg_l3hI_3397', 's2')).toBeNull();
  });

  describe('旧版の通算と、保存したシーズンの試合の照合', () => {
    const LG = 'lg_l3hI_3397';
    const season = (tournamentId: string, used: MoneyballMatchInput[], over: Partial<SeasonRecord> = {}): SeasonRecord => ({ key: seasonKey(LG, tournamentId), leagueId: LG, tournamentId, title: tournamentId, league: true, complete: true, final: true, savedAt: 1, version: SEASON_RECORD_VERSION, teams: [], divisions: ['Aディビジョン', 'Bディビジョン', 'Cディビジョン'], matches: used, players: [], members: [], ...over });
    const s1 = [play(['a'], ['b'], 2, 0, { division: 1 }), play(['c'], ['d'], 2, 0, { division: 2 })];
    const s2 = [play(['a'], ['c'], 2, 0), play(['a', 'b'], ['c', 'd'], 2, 1)];
    /** 旧版の通算は s1・s2 の全試合から作ってあり、端末のシーズン記録だけが `held` になっている。 */
    const store = async (held: SeasonRecord[]): Promise<void> => {
      for (const r of held) await saveSeasonRecord(r);
      await saveCumulative({ leagueId: LG, tournamentId: 's2', seasonIds: ['s1', 's2'], savedAt: 1, result: { ...computeCumulative([season('s1', s1), season('s2', s2)]), algoVersion: '1.1.0/1.0.1' } });
    };

    it.each([
      ['過去の季の 1 試合が欠けた', [season('s1', s1.slice(0, 1)), season('s2', s2)]],
      ['最後の季の 1 試合が欠けた', [season('s1', s1), season('s2', s2.slice(0, 1))]],
      ['試合がすべて欠けた', [season('s1', []), season('s2', s2)]],
      ['試合が数えられない形になった', [season('s1', [s1[0], { ...s1[1], startTimeMs: null }]), season('s2', s2)]],
      ['欠けた数と同じだけ、別の季の試合が増えた', [season('s1', s1.slice(0, 1)), season('s2', [...s2, play(['a'], ['c'], 2, 0)])]],
    ])('%s: 残りだけの通算を返さず、記録は消さない', async (_name, held) => {
      await store(held);
      expect(await loadCumulative(LG, 's2')).toBeNull();
      expect(await loadCumulative(LG, null)).toBeNull();
      expect(await loadSeasonRecord(LG, 's1')).toEqual(held[0]);
    });

    it('そろっていれば作り直す。通算の保存より後に進行中の季の試合が増えていても使える', async () => {
      const grown = [season('s1', s1), season('s2', [...s2, play(['a'], ['c'], 2, 0)], { final: false })];
      await store(grown);
      expect((await loadCumulative(LG, 's2'))?.result).toEqual(computeCumulative(grown));
    });

    it('欠けた final の記録は、試合の多い final の取得でだけ直せる', async () => {
      await saveSeasonRecord(season('s1', s1.slice(0, 1)));
      await saveSeasonRecord(season('s1', s1, { final: false, savedAt: 9 }));
      expect((await loadSeasonRecord(LG, 's1'))?.matches).toHaveLength(1);
      await saveSeasonRecord(season('s1', s1, { savedAt: 9 }));
      await saveSeasonRecord(season('s1', s1.slice(0, 1), { savedAt: 10 }));
      expect((await loadSeasonRecord(LG, 's1'))?.matches).toHaveLength(2);
    });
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
    const first = [play(['a'], ['b'], 2, 0)];
    const before = { ...snapshot('t1', 1, first), players: stats('a', 'b') };
    before.result = { ...before.result, algoVersion: '0.9.0' };
    await saveSnapshot(before, first);
    const [loaded] = await Promise.all([loadSnapshot('lg', 't1'), saveSnapshot({ ...snapshot('t1', 2), players: stats('c', 'd'), settled: ['0_c1'] }, [play(['c'], ['d'], 2, 0)])]);
    expect(loaded?.result.players.map((p) => p.key)).toEqual(loaded?.players.map((p) => `id:${p.playerId}`));
  });

  it('never throws without IndexedDB', async () => {
    vi.stubGlobal('indexedDB', undefined);
    expect(await saveSnapshot(snapshot('t1', 1), matches)).toBe('failed');
    expect(await loadSnapshot('lg', 't1')).toBeNull();
    expect(await savedScopes('lg', 't1')).toEqual({ season: false, cumulative: false });
    await expect(pruneLeagues('lg')).resolves.toBeUndefined();
  });

  it('別のタブの古い接続で版を上げられないとき、全データ削除は待ち続けずに失敗を返し、閉じた後は消せる', async () => {
    globalThis.indexedDB = new IDBFactory();
    const old = await new Promise<IDBDatabase>((resolve) => {
      const request = indexedDB.open(MONEYBALL_DB_NAME, 1);
      request.onsuccess = () => resolve(request.result);
    });
    await expect(clearMoneyballDatabase()).rejects.toThrow();
    old.close();
    // 待たされていた要求が片付くまでは断られる。
    await vi.waitFor(() => clearMoneyballDatabase());
    // 遅れて開いた接続が残って、次の更新や削除を待たせない。
    await new Promise<void>((resolve, reject) => {
      const request = indexedDB.deleteDatabase(MONEYBALL_DB_NAME);
      request.onsuccess = () => resolve();
      request.onblocked = () => reject(new Error('blocked'));
    });
  });

  it('待たされている間の 2 回目以降の読み書きも、待ち続けずに「なし」を返す', async () => {
    globalThis.indexedDB = new IDBFactory();
    const old = await new Promise<IDBDatabase>((resolve) => {
      const request = indexedDB.open(MONEYBALL_DB_NAME, 1);
      request.onsuccess = () => resolve(request.result);
    });
    expect(await Promise.all([savedScopes('lg', 't1'), savedScopes('lg', 't1')])).toHaveLength(2);
    await expect(clearMoneyballDatabase()).rejects.toThrow();
    old.close();
    await vi.waitFor(() => clearMoneyballDatabase());
  });

  it('別のタブの更新が待たされていて知らせが来ないときも、待ち続けずに「なし」を返し、解けた後は使える', async () => {
    globalThis.indexedDB = new IDBFactory();
    const old = await new Promise<IDBDatabase>((resolve) => {
      const request = indexedDB.open(MONEYBALL_DB_NAME, 1);
      request.onsuccess = () => resolve(request.result);
    });
    // 別のタブの、版を上げる要求。この後に並ぶ要求には onblocked が来ない。
    const other = new Promise<void>((resolve) => {
      const request = indexedDB.open(MONEYBALL_DB_NAME, 2);
      request.onupgradeneeded = () => {
        const { result } = request;
        result.createObjectStore('match_cache');
        for (const name of ['snapshot_cache', 'season_cache', 'cumulative_cache']) result.createObjectStore(name, { keyPath: 'key' });
      };
      request.onsuccess = () => {
        request.result.close();
        resolve();
      };
    });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const answers = Promise.allSettled([savedScopes('lg', 't1'), clearMoneyballDatabase()]);
      await vi.advanceTimersByTimeAsync(10_000);
      expect((await answers).map((answer) => answer.status)).toEqual(['fulfilled', 'rejected']);
    } finally {
      vi.useRealTimers();
    }
    old.close();
    await other;
    await vi.waitFor(() => clearMoneyballDatabase());
  });
});
