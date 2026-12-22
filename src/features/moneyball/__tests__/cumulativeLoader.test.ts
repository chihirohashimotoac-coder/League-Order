import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { beforeEach, describe, expect, it } from 'vitest';
import { N01Error } from '../../../integrations/n01/client';
import type { N01TournamentSummary } from '../../../integrations/n01/types';
import { parseGameRows, parseSeasonDocument } from '../../matches/parse';
import type { LoaderApi, LoaderStore } from '../cumulativeLoader';
import { PAST_SEASON_WAIT_MS, loadPastSeasons } from '../cumulativeLoader';
import { loadSeasonRecord, saveSeasonRecord } from '../cache';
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
    seasonGames: (id) => step('games', id, () => ({ ...parseGameRows(list(JSON.parse(JSON.stringify(c001Rows()).replaceAll(TDID, id)))), truncated: spec[id]?.truncated ?? false, unsure: false })),
    playerStats: (id) => step('stats', id, () => [] as never[]),
  };
  return { api, calls, overlap: () => overlap };
}

const memoryStore = (): LoaderStore & { saved: string[] } => {
  const records = new Map<string, Awaited<ReturnType<LoaderStore['load']>>>();
  const saved: string[] = [];
  return { saved, load: async (id) => records.get(id) ?? null, save: async (r) => void (saved.push(r.tournamentId), records.set(r.tournamentId, r)) };
};

const run = (api: LoaderApi, store: LoaderStore, ids: string[], waits: number[] = [], want = 3, status = 40) =>
  loadPastSeasons({ leagueId: 'lg', candidates: ids.map((id) => summary(id, status)), want, api, store, wait: async (ms) => void waits.push(ms), now: () => 1000, onProgress: () => {}, cancelled: () => false });

beforeEach(() => {
  globalThis.indexedDB = new IDBFactory();
});

describe('過去シーズンの読み込み', () => {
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
