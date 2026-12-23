import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { beforeEach, describe, expect, it } from 'vitest';
import { N01Error } from '../../../integrations/n01/client';
import type { N01TournamentSummary } from '../../../integrations/n01/types';
import { parseGameRows, parseSeasonDocument } from '../../matches/parse';
import type { LoaderApi, LoaderStore } from '../cumulativeLoader';
import { CUMULATIVE_RESULT_VERSION } from '../cumulative';
import { PAST_SEASON_WAIT_MS, loadPastSeasons } from '../cumulativeLoader';
import { latestRows } from '../completeness';
import { loadCumulative, loadSeasonRecord, saveCumulative, saveSeasonRecord } from '../cache';
import { c001Rows, list, tournamentDoc, TDID } from '../../matches/testFixtures';

const summary = (id: string, status: number): N01TournamentSummary => ({ tournamentId: id, title: id, status, startedAt: null, createdAt: 1, listIndex: 0 }) as N01TournamentSummary;

/** 通信を数える偽の n01。`spec[id]`: シーズンの状態、リーグ戦でないか、全試合を読めないか、読めない理由。 */
function fakeApi(spec: Record<string, { status?: number; league?: boolean; truncated?: boolean; fail?: number }> = {}) {
  const calls: string[] = [];
  let inflight = 0;
  let overlap = 0;
  const step = async <T,>(name: string, id: string, value: () => T): Promise<T> => {
    inflight += 1;
    overlap = Math.max(overlap, inflight);
    calls.push(`${name}:${id}`);
    await new Promise((resolve) => setTimeout(resolve, 1));
    inflight -= 1;
    const failure = spec[id]?.fail;
    if (failure) throw new N01Error('http', `HTTP ${failure}`, 'tournament/get', failure);
    return value();
  };
  const api: LoaderApi = {
    season: (id) =>
      step('season', id, () => {
        const league = spec[id]?.league ?? true;
        return { ...parseSeasonDocument(tournamentDoc({}, league ? {} : { lg_title: [], lg_table: [] }), id), tournamentId: id, title: `T ${id}`, status: spec[id]?.status ?? 40 };
      }),
    seasonGames: (id) => step('games', id, () => ({ ...parseGameRows(list(spec[id]?.league === false ? [] : JSON.parse(JSON.stringify(c001Rows()).replaceAll(TDID, id)))), truncated: spec[id]?.truncated ?? false, unsure: false })),
    playerStats: (id) => step('stats', id, () => [{ oid: 'a1', opid: null, name: 'A1', teamId: 'AAAA', divisionIndex: 0, line: { darts: 60, score: 1000, n01: { manualAvg: 0, manualAvgCount: 0 } } }] as never),
  };
  return { api, calls, overlap: () => overlap };
}

const memoryStore = (): LoaderStore & { saved: string[] } => {
  const records = new Map<string, Awaited<ReturnType<LoaderStore['load']>>>();
  const saved: string[] = [];
  return { saved, load: async (id) => records.get(id) ?? null, save: async (r) => void (saved.push(r.tournamentId), records.set(r.tournamentId, r)) };
};

const load = (api: LoaderApi, store: LoaderStore, ids: string[], waits: number[] = [], want = 3, status = 40) =>
  loadPastSeasons({ leagueId: 'lg', candidates: ids.map((id) => summary(id, status)), want, api, store, wait: async (ms) => void waits.push(ms), now: () => 1000, onProgress: () => {}, cancelled: () => false });
const run = async (...args: Parameters<typeof load>) => (await load(...args))?.seasons ?? null;

beforeEach(() => {
  globalThis.indexedDB = new IDBFactory();
});

type Games = Awaited<ReturnType<LoaderApi['seasonGames']>>;
const tamper = (api: LoaderApi, edit: (list: Games) => Games): void => {
  const seasonGames = api.seasonGames;
  api.seasonGames = async (id) => edit(await seasonGames(id));
};

describe('欠けた応答を確定しない', () => {
  it('ディビジョン表が空でゲームが読めなくても、読めない行や公式結果があれば「リーグ外」を確定しない', async () => {
    const unreadable = fakeApi({ s2: { league: false } });
    tamper(unreadable.api, (list) => ({ ...list, unreadable: 5 }));
    const a = await load(unreadable.api, memoryStore(), ['s2'], [], 1);
    expect(a).toMatchObject({ seasons: [], undetermined: true });
    const store = memoryStore();
    await load(unreadable.api, store, ['s2'], [], 1);
    expect(await store.load('s2')).toMatchObject({ league: false, complete: false, final: false });

    const results = fakeApi({ s2: { league: false } });
    const season = results.api.season;
    results.api.season = async (id) => ({ ...(await season(id)), results: parseSeasonDocument(tournamentDoc({ '0_c001': { AAAA: { BBBB: { r: 3 } }, BBBB: { AAAA: { r: 2 } } } }), id).results });
    const resultStore = memoryStore();
    expect(await load(results.api, resultStore, ['s2'], [], 1)).toMatchObject({ undetermined: true });
    expect(await resultStore.load('s2')).toMatchObject({ final: false });
  });

  it('打ち切られた「リーグ外」の候補を黙って飛ばさない (短い通算を完全な結果にしない)', async () => {
    const fake = fakeApi({ s3: { league: false, truncated: true } });
    const loaded = await load(fake.api, memoryStore(), ['s3', 's2'], [], 1);
    expect(loaded?.seasons.map((p) => p.record.tournamentId)).toEqual(['s2']);
    expect(loaded?.undetermined).toBe(true);
    const confirmed = await load(fakeApi({ s3: { league: false } }).api, memoryStore(), ['s3', 's2'], [], 1);
    expect(confirmed?.undetermined).toBe(false);
  });

  it('終了ゲームが人数不一致・勝ちレッグの欠けで除外されるシーズンは final にしない (次の表示で読み直す)', async () => {
    const short = fakeApi();
    tamper(short.api, (list) => ({ ...list, games: list.games.map((g, i) => (i === 0 ? { ...g, sides: [{ ...g.sides[0], members: g.sides[0].members.slice(1) }, g.sides[1]] as typeof g.sides } : g)) }));
    const noResult = fakeApi();
    tamper(noResult.api, (list) => ({ ...list, games: list.games.map((g, i) => (i === 0 ? { ...g, sides: [{ ...g.sides[0], legsWon: null }, g.sides[1]] as typeof g.sides } : g)) }));
    for (const fake of [short, noResult]) {
      const loaded = await run(fake.api, memoryStore(), ['s2'], [], 1);
      // 表示と保存には使う (毎回の表示が古い保存へ戻らないように)。確定だけを保留する。
      expect(loaded?.[0].record).toMatchObject({ complete: true, final: false });
    }
  });

  it('ディビジョン表が一部欠けて、ゲームや公式結果が表にない部門を指すときは、欠けた応答とする', async () => {
    const games = fakeApi();
    tamper(games.api, (list) => ({ ...list, games: list.games.map((g, i) => (i === 0 ? { ...g, tmid: g.tmid!.replace('_lg_0_', '_lg_1_') } : g)) }));
    const results = fakeApi();
    const season = results.api.season;
    results.api.season = async (id) => ({ ...(await season(id)), results: parseSeasonDocument(tournamentDoc({ '1_c009': { AAAA: { BBBB: { r: 0 } }, BBBB: { AAAA: { r: 0 } } } }), id).results });
    for (const fake of [games, results]) {
      const loaded = await run(fake.api, memoryStore(), ['s2'], [], 1);
      expect(loaded?.[0].record).toMatchObject({ complete: false, final: false });
    }
  });
});

describe('過去シーズンの読み込み', () => {
  it('探索の上限まで調べても必要な数がそろわなければ capped (短い通算を完全な結果にしない)', async () => {
    const ids = Array.from({ length: 14 }, (_, i) => `n${i}`);
    const spec = Object.fromEntries(ids.map((id) => [id, { league: false }]));
    const loaded = await load(fakeApi(spec).api, memoryStore(), ids, [], 3);
    expect(loaded).toEqual({ seasons: [], capped: true, undetermined: false });
    const few = await load(fakeApi().api, memoryStore(), ['s2'], [], 3);
    expect(few?.capped).toBe(false);
  });

  it('3DA が空・終了ゲームの開始時刻が欠けた応答は final にしない', async () => {
    const empty = fakeApi();
    empty.api.playerStats = async () => [];
    const a = await run(empty.api, memoryStore(), ['s2'], [], 1);
    expect(a?.[0].record).toMatchObject({ complete: false, final: false });
    const damaged = fakeApi();
    const seasonGames = damaged.api.seasonGames;
    damaged.api.seasonGames = async (id) => {
      const list = await seasonGames(id);
      return { ...list, games: list.games.map((g) => ({ ...g, startTime: null })) };
    };
    const b = await run(damaged.api, memoryStore(), ['s2'], [], 1);
    expect(b?.[0].record).toMatchObject({ complete: false, final: false });
  });

  it('終了して欠けなく読めたシーズンは保存し、二度目からは n01 を呼ばない', async () => {
    const store = memoryStore();
    const first = fakeApi();
    expect((await run(first.api, store, ['s3', 's2', 's1']))?.map((s) => s.record.tournamentId)).toEqual(['s3', 's2', 's1']);
    expect(first.calls.filter((c) => c.startsWith('season:'))).toHaveLength(3);
    const second = fakeApi();
    const again = await run(second.api, store, ['s3', 's2', 's1']);
    expect(second.calls).toEqual([]);
    expect(again?.every((s) => s.record.final && s.complete)).toBe(true);
  });

  it('IndexedDB に残し、保存済みの final は別のシーズン取得で上書きしない', async () => {
    const first = fakeApi();
    await run(first.api, { load: (id) => loadSeasonRecord('lg', id), save: saveSeasonRecord }, ['s2'], [], 1);
    const kept = await loadSeasonRecord('lg', 's2');
    expect(kept?.final).toBe(true);
    await saveSeasonRecord({ ...kept!, title: '上書き', savedAt: 9999, final: false });
    expect((await loadSeasonRecord('lg', 's2'))?.title).toBe('T s2');
    const second = fakeApi();
    await run(second.api, { load: (id) => loadSeasonRecord('lg', id), save: saveSeasonRecord }, ['s2'], [], 1);
    expect(second.calls).toEqual([]);
  });

  it('取得は 1 シーズンずつ・1 通信ずつで、シーズンの間に 300ms 待つ', async () => {
    const waits: number[] = [];
    const fake = fakeApi();
    await run(fake.api, memoryStore(), ['s3', 's2', 's1'], waits);
    expect(fake.overlap()).toBe(1);
    expect(fake.calls).toEqual(['season:s3', 'games:s3', 'stats:s3', 'season:s2', 'games:s2', 'stats:s2', 'season:s1', 'games:s1', 'stats:s1']);
    expect(waits).toEqual([PAST_SEASON_WAIT_MS, PAST_SEASON_WAIT_MS]);
    expect(PAST_SEASON_WAIT_MS).toBe(300);
  });

  it('保存済みのシーズンの間では待たない', async () => {
    const store = memoryStore();
    await run(fakeApi().api, store, ['s2'], [], 1);
    const waits: number[] = [];
    await run(fakeApi().api, store, ['s2', 's1'], waits, 2);
    expect(waits).toEqual([]);
  });

  it('進行中のシーズンや全試合を読めていないシーズンは final にしない (次も読み直す)', async () => {
    const store = memoryStore();
    const fake = fakeApi({ s2: { status: 30 }, s1: { truncated: true } });
    const result = await run(fake.api, store, ['s2', 's1']);
    // 進行中: 欠けはないが final にしない。全試合を読めていない: 欠けあり。
    expect(result?.map((s) => [s.record.final, s.complete])).toEqual([[false, true], [false, false]]);
    const again = fakeApi({ s2: { status: 30 }, s1: { truncated: true } });
    await run(again.api, store, ['s2', 's1']);
    expect(again.calls.filter((c) => c.startsWith('season:'))).toEqual(['season:s2', 'season:s1']);
  });

  it('年間王者決定戦などディビジョンのないシーズンは通算に入れず、次の候補を使う (その判定も保存する)', async () => {
    const store = memoryStore();
    const fake = fakeApi({ champ: { league: false } });
    const result = await run(fake.api, store, ['champ', 's2', 's1'], [], 2);
    expect(result?.map((s) => s.record.tournamentId)).toEqual(['s2', 's1']);
    const again = fakeApi({ champ: { league: false } });
    await run(again.api, store, ['champ', 's2', 's1'], [], 2);
    expect(again.calls).toEqual([]);
  });

  it('HTTP 429 などで読めなかったら例外。それまでに読めたシーズンは保存済みで、次はそこから続ける', async () => {
    const store = memoryStore();
    await expect(run(fakeApi({ s1: { fail: 429 } }).api, store, ['s3', 's2', 's1'])).rejects.toMatchObject({ status: 429 });
    expect(store.saved).toEqual(['s3', 's2']);
    const resume = fakeApi();
    await run(resume.api, store, ['s3', 's2', 's1']);
    expect(resume.calls.filter((c) => c.startsWith('season:'))).toEqual(['season:s1']);
  });

  it('取りやめたら null を返し、保存しない', async () => {
    const store = memoryStore();
    const result = await loadPastSeasons({ leagueId: 'lg', candidates: [summary('s1', 40)], want: 1, api: fakeApi().api, store, wait: async () => {}, now: () => 1, onProgress: () => {}, cancelled: () => true });
    expect(result).toBeNull();
    expect(store.saved).toEqual([]);
  });
});

describe('欠けた応答を確定にしない', () => {
  it('oid のない参加者がいる終了ゲームがあれば final にしない (通算から除かれるゲームがあるため)', async () => {
    const fake = fakeApi();
    const seasonGames = fake.api.seasonGames;
    fake.api.seasonGames = async (id) => {
      const loaded = await seasonGames(id);
      return { ...loaded, games: loaded.games.map((g, i) => (i ? g : { ...g, sides: g.sides.map((side) => ({ ...side, members: side.members.map((m) => ({ ...m, oid: '' })) })) as typeof g.sides })) };
    };
    const seasons = await run(fake.api, memoryStore(), ['s2'], [], 1);
    expect(seasons?.[0].record).toMatchObject({ complete: false, final: false });
  });

  it('ゲームがあるのにディビジョンが空 (lg_table の欠け) は、リーグ外とせず、欠けとして final にしない', async () => {
    const fake = fakeApi();
    const season = fake.api.season;
    fake.api.season = async (id) => ({ ...(await season(id)), divisions: [] });
    const seasons = await run(fake.api, memoryStore(), ['s2'], [], 1);
    expect(seasons?.[0].record).toMatchObject({ league: true, complete: false, final: false });
  });

  it('ゲームもディビジョンもない大会は、リーグ外と確かめて final にする (二度と読まない)', async () => {
    const store = memoryStore();
    await run(fakeApi({ champ: { league: false } }).api, store, ['champ'], [], 1);
    expect(await store.load('champ')).toMatchObject({ league: false, final: true });
  });

  it('同じカードの同じ枠に複数の行があれば、開始時刻の新しい行だけを通算に使う (再試合)', async () => {
    const fake = fakeApi();
    const { games } = await fake.api.seasonGames('s2');
    const first = games[0];
    const replay = { ...first, mid: `${first.mid}-replay`, startTime: (first.startTime ?? 0) + 5000 };
    const season = await fake.api.season('s2');
    const kept = latestRows(season, [first, replay, ...games.slice(1)]);
    expect(kept).toHaveLength(games.length);
    expect(kept.map((g) => g.mid)).toContain(replay.mid);
    expect(kept.map((g) => g.mid)).not.toContain(first.mid);
  });
});

describe('保存の上書き', () => {
  it('取得を始めた順や時刻より、欠けのない保存を優先する (後から来た欠けた保存が、先の完全な保存を拒まない)', async () => {
    const store = { load: (id: string) => loadSeasonRecord('lg', id), save: saveSeasonRecord };
    await run(fakeApi({ s2: { status: 30 } }).api, store, ['s2'], [], 1, 30);
    const kept = (await loadSeasonRecord('lg', 's2'))!;
    await saveSeasonRecord({ ...kept, complete: false, savedAt: kept.savedAt + 10 });
    await saveSeasonRecord({ ...kept, title: '古い取得', savedAt: kept.savedAt - 10 });
    expect((await loadSeasonRecord('lg', 's2'))).toMatchObject({ complete: true, title: kept.title });
    await saveSeasonRecord({ ...kept, complete: false, savedAt: kept.savedAt + 20 });
    await saveSeasonRecord({ ...kept, complete: true, title: '完全な取得', savedAt: kept.savedAt + 5 });
    expect((await loadSeasonRecord('lg', 's2'))?.title).toBe('完全な取得');
  });

  it('欠けのない保存済みのシーズンを、欠けた取得 (429 の途中など) で置き換えない', async () => {
    const store = { load: (id: string) => loadSeasonRecord('lg', id), save: saveSeasonRecord };
    await run(fakeApi({ s2: { status: 30 } }).api, store, ['s2'], [], 1, 30);
    const kept = (await loadSeasonRecord('lg', 's2'))!;
    expect(kept).toMatchObject({ complete: true, final: false });
    await saveSeasonRecord({ ...kept, complete: false, savedAt: kept.savedAt + 1, matches: kept.matches.slice(0, 1) });
    expect((await loadSeasonRecord('lg', 's2'))?.matches).toHaveLength(kept.matches.length);
  });

  it('通算の保存は、より新しい保存を古い結果で置き換えない', async () => {
    const result = { algoVersion: CUMULATIVE_RESULT_VERSION, players: [], matchCount: 0, skipped: {} };
    await saveCumulative({ leagueId: 'lg', tournamentId: 's2', seasonIds: ['s2'], savedAt: 200, result });
    await saveCumulative({ leagueId: 'lg', tournamentId: 's2', seasonIds: ['old'], savedAt: 100, result });
    expect((await loadCumulative('lg', 's2'))?.seasonIds).toEqual(['s2']);
  });
});
