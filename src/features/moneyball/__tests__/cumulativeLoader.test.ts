import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { beforeEach, describe, expect, it } from 'vitest';
import { N01Error } from '../../../integrations/n01/client';
import type { N01TournamentSummary } from '../../../integrations/n01/types';
import { parseGameRows, parseSeasonDocument } from '../../matches/parse';
import type { LoaderApi, LoaderStore } from '../cumulativeLoader';
import { countableRows } from '../adapter';
import { CUMULATIVE_RESULT_VERSION, computeCumulative, isIdentified } from '../cumulative';
import { PAST_SEASON_WAIT_MS, loadPastSeasons } from '../cumulativeLoader';
import { latestRows } from '../../matches/cards';
import { loadCumulative, loadSeasonRecord, saveCumulative, saveSeasonRecord } from '../cache';
import type { SeasonRecord } from '../cache';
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
    roster: (id) => step('roster', id, () => ['AAAA', 'BBBB', 'CCCC', 'DDDD'].map((teamId, i) => ({ oid: `r${i}`, opid: null, name: `R${i}`, teamId }))),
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
  loadPastSeasons({ leagueId: 'lg', candidates: ids.map((id) => summary(id, status)), want, api, store, wait: async (ms) => void waits.push(ms), now: () => 1000, onProgress: () => {}, signal: new AbortController().signal });
const run = async (...args: Parameters<typeof load>) => (await load(...args))?.seasons ?? null;

beforeEach(() => {
  globalThis.indexedDB = new IDBFactory();
});

describe('過去シーズンの読み込み', () => {
  it('名簿が取れない・出場チームが欠けるシーズンは、照合に使わず確定もしない', async () => {
    for (const roster of [() => Promise.reject(new Error('offline')), async () => [{ oid: 'r0', opid: null, name: 'R0', teamId: 'AAAA' }]]) {
      const fake = fakeApi();
      fake.api.roster = roster;
      const [past] = (await run(fake.api, memoryStore(), ['s2'], [], 1))!;
      expect([past.complete, past.record.final, past.record.members]).toEqual([false, false, null]);
    }
    const [past] = (await run(fakeApi().api, memoryStore(), ['s2'], [], 1))!;
    expect(past.record.final).toBe(true);
    expect(past.record.members).toContainEqual({ oid: 'r1', opid: null, name: 'R1', teamId: 'BBBB' });
  });

  it('試合に出たチームが大会の登録にも名簿にもなければ、照合に使わない。氏名のない成績行は名簿の氏名を隠さない', async () => {
    const fake = fakeApi();
    fake.api.roster = async () => [{ oid: 'a1', opid: null, name: 'A1', teamId: 'AAAA' }];
    const season = fake.api.season;
    fake.api.season = async (id) => {
      const doc = await season(id);
      return { ...doc, teams: new Map([...doc.teams].filter(([teamId]) => teamId !== 'BBBB')) };
    };
    const [past] = (await run(fake.api, memoryStore(), ['s2'], [], 1))!;
    expect([past.record.final, past.record.members]).toEqual([false, null]);
    const named = fakeApi();
    named.api.playerStats = async () => [{ oid: 'r0', opid: null, name: null, teamId: 'AAAA', divisionIndex: 0, line: { darts: 60, score: 1000, n01: { manualAvg: 0, manualAvgCount: 0 } } }] as never;
    const [other] = (await run(named.api, memoryStore(), ['s2'], [], 1))!;
    expect(other.record.members).toContainEqual({ oid: 'r0', opid: null, name: 'R0', teamId: 'AAAA' });
    expect(other.record.members?.some((m) => !m.name)).toBe(false);
  });

  it('同じ oid の成績と名簿は 1 行にまとめ、欠けた会員IDと氏名は名簿で補う', async () => {
    const fake = fakeApi();
    fake.api.playerStats = async () => [{ oid: 'r0', opid: null, name: 'R　0', teamId: 'AAAA', divisionIndex: 0, line: { darts: 60, score: 1000, n01: { manualAvg: 0, manualAvgCount: 0 } } }] as never;
    fake.api.roster = async () => ['AAAA', 'BBBB'].map((teamId, i) => ({ oid: `r${i}`, opid: `02-000${i}`, name: `R${i}`, teamId }));
    const [past] = (await run(fake.api, memoryStore(), ['s2'], [], 1))!;
    expect(past.record.members?.filter((m) => m.oid === 'r0')).toEqual([{ oid: 'r0', opid: '02-0000', name: 'R　0', teamId: 'AAAA' }]);
  });

  it('探索の上限まで調べても必要な数がそろわなければ capped (短い通算を完全な結果にしない)', async () => {
    const ids = Array.from({ length: 14 }, (_, i) => `n${i}`);
    const spec = Object.fromEntries(ids.map((id) => [id, { league: false }]));
    const loaded = await load(fakeApi(spec).api, memoryStore(), ids, [], 3);
    expect(loaded).toEqual({ seasons: [], capped: true });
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
    expect(fake.calls).toEqual(['season:s3', 'games:s3', 'stats:s3', 'roster:s3', 'season:s2', 'games:s2', 'stats:s2', 'roster:s2', 'season:s1', 'games:s1', 'stats:s1', 'roster:s1']);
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
    const result = await loadPastSeasons({ leagueId: 'lg', candidates: [summary('s1', 40)], want: 1, api: fakeApi().api, store, wait: async () => {}, now: () => 1, onProgress: () => {}, signal: AbortSignal.abort() });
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

  it.each([
    ['全行が読めない', {}, { games: [], unreadable: 4 }],
    ['公式結果はあるのに一覧が空', { results: new Map([['0_x', new Map()]]) }, { games: [] }],
    ['一覧が打ち切られて空', {}, { games: [], truncated: true }],
  ])('ディビジョンが空で%sときは、リーグ外とせず、欠けとして通算の候補に残す', async (_name, doc, gamesList) => {
    const fake = fakeApi();
    const { season, seasonGames } = fake.api;
    fake.api.season = async (id) => ({ ...(await season(id)), divisions: [], results: new Map(), ...doc });
    fake.api.seasonGames = async (id) => ({ ...(await seasonGames(id)), ...gamesList });
    const seasons = await run(fake.api, memoryStore(), ['s2'], [], 1);
    expect(seasons?.map((x) => [x.complete, x.record.league, x.record.final])).toEqual([[false, true, false]]);
  });

  it.each([
    ['勝ちレッグ数が欠けた', (side: { members: unknown[] }) => ({ ...side, legsWon: null })],
    ['片側の人数と勝ちレッグ数が欠けた', (side: { members: unknown[] }) => ({ ...side, members: side.members.slice(1), legsWon: null })],
    ['片側の人数が欠けて勝ちレッグ数が負の', (side: { members: unknown[] }) => ({ ...side, members: side.members.slice(1), legsWon: -1 })],
    ['片側の人数が欠けて勝ちレッグ数が小数の', (side: { members: unknown[] }) => ({ ...side, members: side.members.slice(1), legsWon: 1.5 })],
  ])('%s終了ゲームがあれば final にしない', async (_name, damage) => {
    const fake = fakeApi();
    const seasonGames = fake.api.seasonGames;
    fake.api.seasonGames = async (id) => {
      const loaded = await seasonGames(id);
      return { ...loaded, games: loaded.games.map((g, i) => (i ? g : { ...g, sides: [damage(g.sides[0]), g.sides[1]] as typeof g.sides })) };
    };
    const seasons = await run(fake.api, memoryStore(), ['s2'], [], 1);
    expect(seasons?.[0].record).toMatchObject({ complete: false, final: false });
  });

  it('人数の合わないゲーム (不戦の入力など) がある終了シーズンも、集計から除いたうえで final にする', async () => {
    const fake = fakeApi();
    const seasonGames = fake.api.seasonGames;
    fake.api.seasonGames = async (id) => {
      const loaded = await seasonGames(id);
      const extra = (side: (typeof loaded.games)[number]['sides'][number]) => ({ ...side, members: [...side.members, { ...side.members[0], oid: 'extra' }] });
      return { ...loaded, games: loaded.games.map((g, i) => (i ? g : { ...g, sides: [extra(g.sides[0]), g.sides[1]] as typeof g.sides })) };
    };
    const seasons = await run(fake.api, memoryStore(), ['s2'], [], 1);
    expect(seasons?.[0].record).toMatchObject({ complete: true, final: true });
    expect(computeCumulative([seasons![0].record]).skipped).toEqual({ size_mismatch: 1 });
  });

  it('ディビジョン表が一部欠けた (ゲームの部門が表にない) ときは final にしない', async () => {
    const fake = fakeApi();
    const seasonGames = fake.api.seasonGames;
    fake.api.seasonGames = async (id) => {
      const loaded = await seasonGames(id);
      return { ...loaded, games: loaded.games.map((g) => ({ ...g, tmid: g.tmid!.replace('_lg_0_', '_lg_1_') })) };
    };
    fake.api.season = ((season) => async (id: string) => ({ ...(await season(id)), results: new Map() }))(fake.api.season);
    const seasons = await run(fake.api, memoryStore(), ['s2'], [], 1);
    expect(seasons?.[0].record.matches.every((m) => m.division === 1)).toBe(true);
    expect(seasons?.[0].record).toMatchObject({ complete: false, final: false });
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

describe('集計できない新しい再試合の行', () => {
  const load = async (status: number) => {
    const fake = fakeApi({ s2: { status } });
    const { seasonGames } = fake.api;
    fake.api.seasonGames = async (id) => {
      const loaded = await seasonGames(id);
      const [first] = loaded.games;
      const broken = { ...first, mid: 'broken', startTime: first.startTime! + 9999, sides: [{ ...first.sides[0], members: [] }, first.sides[1]] as typeof first.sides };
      return { ...loaded, games: [...loaded.games, broken] };
    };
    const seasons = await run(fake.api, memoryStore(), ['s2'], [], 1);
    return { record: seasons![0].record, first: (await seasonGames('s2')).games[0].mid };
  };

  it('終了したシーズンでは、有効な古い行を通算に使う', async () => {
    const { record, first } = await load(40);
    expect(record.matches.map((match) => match.matchId)).toContain(first);
    expect(record.matches.map((match) => match.matchId)).not.toContain('broken');
  });

  it('進行中なら、応答の欠けかもしれないので、そろったシーズンとは扱わない', async () => {
    expect((await load(30)).record).toMatchObject({ complete: false });
  });
});

describe('通算で使える行 (全員にメンバー ID がある) だけを、枠ごとの最新行の候補にする', () => {
  type Games = Awaited<ReturnType<LoaderApi['seasonGames']>>['games'];
  const nameless = (game: Games[number]): Games[number] => ({ ...game, sides: game.sides.map((side) => ({ ...side, members: side.members.map((member) => ({ ...member, oid: null })) })) as unknown as Games[number]['sides'] });
  const later = (game: Games[number], change: Partial<Games[number]> = {}): Games[number] => ({ ...game, mid: 'again', startTime: game.startTime! + 9999, ...change });
  const recordOf = async (change: (games: Games) => Games, status = 40) => {
    const fake = fakeApi({ s2: { status } });
    const { seasonGames } = fake.api;
    fake.api.seasonGames = async (id) => {
      const loaded = await seasonGames(id);
      return { ...loaded, games: change(loaded.games) };
    };
    return (await run(fake.api, memoryStore(), ['s2'], [], 1))![0].record;
  };
  const counted = (record: SeasonRecord) => computeCumulative([record]);

  it.each([40, 30])('名前だけの新しい終了行は、ID のそろった有効な旧行を隠さない (状態 %s)。欠けは欠けとして確定しない', async (status) => {
    const record = await recordOf((games) => [...games, later(nameless(games[0]))], status);
    expect(counted(record).matchCount).toBe(5);
    expect(record.matches.map((match) => match.matchId)).not.toContain('again');
    expect([record.complete, record.final]).toEqual([false, false]);
  });

  it('単年では、名前だけの行も集計できるので、新しい行として選ぶ (通算とは条件が違う)', async () => {
    const fake = fakeApi();
    const season = await fake.api.season('s2');
    const { games } = await fake.api.seasonGames('s2');
    const rows = [...games, later(nameless(games[0]))];
    expect(countableRows(season, rows).rows.map((game) => game.mid)).toContain('again');
    expect(countableRows(season, rows, isIdentified).rows.map((game) => game.mid)).not.toContain('again');
  });

  it('ID のそろった有効な新しい行があれば、1 件分だけ置き換える', async () => {
    const record = await recordOf((games) => [...games, later(games[0])]);
    expect(counted(record).matchCount).toBe(5);
    expect(record.matches.map((match) => match.matchId)).toContain('again');
    expect([record.complete, record.final]).toEqual([true, true]);
  });

  it.each<[string, (game: Games[number]) => Games[number]]>([
    ['別のカード', (game) => later(game, { tmid: game.tmid!.replace('c001', 'c002') })],
    ['別の枠', (game) => later(game, { schid: 'other' })],
    ['枠の情報がない', (game) => later(game, { schid: null })],
  ])('%s の行は、同じ選手の対戦でも統合しない', async (_name, change) => {
    const record = await recordOf((games) => [...games, change(games.find((game) => game.schid === 'sg01')!)]);
    expect(counted(record).matchCount).toBe(6);
  });

  it('終了したシーズンに残る、より新しい未終了行も、有効な旧行を隠さず、行の不足とも数えない', async () => {
    const record = await recordOf((games) => [...games, later(games[0], { finished: false })]);
    const result = counted(record);
    expect([result.matchCount, result.cumulative!.cardGaps]).toEqual([5, 0]);
  });

  it('名前だけの新しい行がある応答で、完全なシーズンの保存を損なわない', async () => {
    const store = { load: (id: string) => loadSeasonRecord('lg', id), save: saveSeasonRecord };
    const good = fakeApi({ s2: { status: 30 } });
    await run(good.api, store, ['s2'], [], 1);
    const before = await loadSeasonRecord('lg', 's2');
    expect(before).toMatchObject({ complete: true });
    const { seasonGames } = good.api;
    good.api.seasonGames = async (id) => {
      const loaded = await seasonGames(id);
      return { ...loaded, games: [...loaded.games, later(nameless(loaded.games[0]))] };
    };
    await run(good.api, store, ['s2'], [], 1);
    expect(await loadSeasonRecord('lg', 's2')).toEqual(before);
  });
});

describe('終了したシーズンの、n01 側に残った軽微な不備 (TDO 2026 3rd・TDA 2026 前期 / 中期の形)', () => {
  type Games = Awaited<ReturnType<LoaderApi['seasonGames']>>['games'];
  const results = new Map([['0_c001', new Map([['AAAA', { r: 3, a: 2 }], ['BBBB', { r: 2, a: 3 }]])]]) as never;
  const first = (change: (game: Games[number]) => Games[number]) => (games: Games): Games => games.map((g, i) => (i ? g : change(g)));
  const flawed = (status: number, change: (games: Games) => Games) => {
    const fake = fakeApi({ s2: { status } });
    const { season, seasonGames } = fake.api;
    fake.api.season = async (id) => ({ ...(await season(id)), results });
    fake.api.seasonGames = async (id) => {
      const loaded = await seasonGames(id);
      return { ...loaded, games: change(loaded.games) };
    };
    return fake;
  };

  it.each<[string, (games: Games) => Games, object, number]>([
    ['終了したカードに残った未終了の行', first((g) => ({ ...g, finished: false })), { unfinished: 1 }, 1],
    ['片側の出場者が空の行', first((g) => ({ ...g, sides: [{ ...g.sides[0], members: [] }, g.sides[1]] })), { empty_team: 1 }, 0],
    ['0-0 で終わった行 (不戦)', first((g) => ({ ...g, sides: g.sides.map((side) => ({ ...side, legsWon: 0 })) as typeof g.sides })), { no_result: 1 }, 0],
    ['公式結果だけがあり行がない (手入力)', (games) => games.slice(1), {}, 1],
  ])('%s: 通信に欠けがなければ保存を確定し、二度目は n01 を呼ばない。除いた件数は残す', async (_name, change, skipped, cardGaps) => {
    const store = { load: (id: string) => loadSeasonRecord('lg', id), save: saveSeasonRecord };
    const [past] = (await run(flawed(40, change).api, store, ['s2'], [], 1))!;
    expect([past.complete, past.record.final]).toEqual([true, true]);
    const again = flawed(40, change);
    const [held] = (await run(again.api, store, ['s2'], [], 1))!;
    expect(again.calls).toEqual([]);
    const result = computeCumulative([held.record]);
    expect(result.skipped).toEqual(skipped);
    expect(result.cumulative?.cardGaps).toBe(cardGaps);
  });

  it('進行中のシーズンでは、同じ不備を欠けとして扱う (確定しない)', async () => {
    const [past] = (await run(flawed(30, first((g) => ({ ...g, finished: false }))).api, memoryStore(), ['s2'], [], 1))!;
    expect([past.complete, past.record.final]).toEqual([false, false]);
  });

  it('試合一覧も公式結果も空なのに成績がある (応答の欠け): 未開催とは扱わず、確定しない', async () => {
    const fake = flawed(40, () => []);
    const { season } = fake.api;
    fake.api.season = async (id) => ({ ...(await season(id)), results: new Map() });
    const [past] = (await run(fake.api, memoryStore(), ['s2'], [], 1))!;
    expect([past.record.league, past.complete, past.record.final]).toEqual([true, false, false]);
  });

  it('公式結果と成績があるのに、チーム戦の設定も試合一覧も空 (応答の欠け): 個人戦とは扱わず、確定しない', async () => {
    const fake = flawed(40, () => []);
    const { season } = fake.api;
    fake.api.season = async (id) => ({ ...(await season(id)), teamGames: false });
    const [past] = (await run(fake.api, memoryStore(), ['s2'], [], 1))!;
    expect([past.record.league, past.complete, past.record.final]).toEqual([true, false, false]);
  });

  it.each([
    ['', (g: Games[number]) => g],
    ['メンバー ID も欠け、名前だけが残る', (g: Games[number]) => ({ ...g, sides: g.sides.map((side) => ({ ...side, members: side.members.map((m) => ({ ...m, oid: null })) })) as unknown as typeof g.sides })],
  ])('チーム戦の設定が欠け、全試合の tmid も解析できない (応答の欠け) %s: 通算対象外で確定せず、次の読み込みで回復する', async (_name, strip) => {
    const store = memoryStore();
    const fake = flawed(40, (games) => games.map((g) => strip({ ...g, tmid: 's2_lg_broken' })));
    const { season } = fake.api;
    fake.api.season = async (id) => ({ ...(await season(id)), teamGames: false });
    const [past] = (await run(fake.api, store, ['s2'], [], 1))!;
    expect([past?.record.league, past?.complete, past?.record.final]).toEqual([true, false, false]);
    const [again] = (await run(fakeApi().api, store, ['s2'], [], 1))!;
    expect([again.complete, again.record.final]).toEqual([true, true]);
  });

  it('個人戦 (order が空) に解析できない tmid があっても、通算の枠は使わず、二度と読まない', async () => {
    const store = memoryStore();
    const fake = flawed(40, (games) => games.map((g, i) => ({ ...g, tmid: i ? g.tmid : 's2_lg_broken', sides: g.sides.map((side) => ({ ...side, members: [] })) as unknown as typeof g.sides })));
    const { season } = fake.api;
    fake.api.season = async (id) => ({ ...(await season(id)), teamGames: false });
    expect(await run(fake.api, store, ['s2'], [], 1)).toEqual([]);
    const again = fakeApi();
    await run(again.api, store, ['s2'], [], 1);
    expect(again.calls).toEqual([]);
  });

  it.each([null, 's2_lg_broken'])('どのカードか分からない終了ゲーム (tmid: %s) があれば、確定しない', async (tmid) => {
    const [past] = (await run(flawed(40, first((g) => ({ ...g, tmid }))).api, memoryStore(), ['s2'], [], 1))!;
    expect([past.complete, past.record.final]).toEqual([false, false]);
  });

  it('使えるゲームが半分以下なら軽微ではない: 確定しない', async () => {
    const [past] = (await run(flawed(40, (games) => games.map((g, i) => (i < 3 ? { ...g, sides: [{ ...g.sides[0], members: [] }, g.sides[1]] as typeof g.sides } : g))).api, memoryStore(), ['s2'], [], 1))!;
    expect([past.complete, past.record.final]).toEqual([false, false]);
  });

  it('公式結果のゲーム数に対して行が半分以下なら軽微ではない: 残った行がすべて使えても確定しない', async () => {
    const [past] = (await run(flawed(40, (games) => games.slice(0, 2)).api, memoryStore(), ['s2'], [], 1))!;
    expect([past.complete, past.record.final]).toEqual([false, false]);
  });
});

describe('通算に入れるシーズン', () => {
  it('個人戦のシーズン (order が空) と、ゲームも結果もない未開催のシーズンは数えず、二度と読まない', async () => {
    const store = memoryStore();
    const odd = () => {
      const fake = fakeApi();
      const { season, seasonGames } = fake.api;
      fake.api.season = async (id) => ({ ...(await season(id)), teamGames: id !== 'solo', results: id === 'solo' ? (new Map([['0_c001', new Map()]]) as never) : new Map() });
      fake.api.seasonGames = async (id) => {
        const loaded = await seasonGames(id);
        if (id === 'solo') return { ...loaded, games: loaded.games.map((g) => ({ ...g, sides: g.sides.map((side) => ({ ...side, members: [] })) as unknown as typeof g.sides })) };
        return id === 'unplayed' ? { ...loaded, games: [] } : loaded;
      };
      const { playerStats } = fake.api;
      fake.api.playerStats = async (id) => (id === 'unplayed' ? [] : playerStats(id));
      return fake;
    };
    expect((await run(odd().api, store, ['solo', 'unplayed', 's1']))?.map((s) => s.record.tournamentId)).toEqual(['s1']);
    const again = odd();
    await run(again.api, store, ['solo', 'unplayed', 's1']);
    expect(again.calls).toEqual([]);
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
