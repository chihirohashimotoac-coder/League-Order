import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import { N01Error } from '../../../integrations/n01/client';
import type { N01TournamentSummary } from '../../../integrations/n01/types';
import type { MatchesApi } from '../../matches/api';
import { parseGameRows, parseSeasonDocument } from '../../matches/parse';
import { c001Rows, list, tournamentDoc, TDID } from '../../matches/testFixtures';
import type { SeasonData } from '../../matches/ui/useMatchContext';
import { MONEYBALL_DB_NAME, SEASON_RECORD_VERSION, loadCumulative, loadSeasonRecord, saveCumulative, saveSeasonRecord } from '../cache';
import { CACHED_LEAGUES } from '../config';
import { CUMULATIVE_RESULT_VERSION } from '../cumulative';
import { MoneyballSection, MoneyballStats, seasonShortLabel } from '../ui/MoneyballViews';
import type { EloScope } from '../ui/MoneyballViews';
import { useCumulativeMoneyball } from '../useCumulative';

const summary = (id: string, status: number): N01TournamentSummary => ({ tournamentId: id, title: `2026 ATDO DARTS LEAGUE ${id}`, status, startedAt: null, createdAt: 1, listIndex: 0 }) as N01TournamentSummary;
const LIST = [summary('s4', 40), summary('s3', 40), summary('s2', 40), summary('s1', 40)];

/** 偽の n01: `calls` は読み取りの記録、`failing` に入れたシーズンは HTTP 429。 */
function fakeApi(over: { failing?: Set<string>; statsFailing?: Set<string>; status?: Record<string, number>; hold?: Promise<void>; mismatch?: string } = {}) {
  const calls: string[] = [];
  const doc = (id: string) => ({ ...parseSeasonDocument(tournamentDoc({}, { lgid: 'lg' }), id), tournamentId: id, title: `2026 ATDO DARTS LEAGUE ${id}`, status: over.status?.[id] ?? 40 });
  const rows = (id: string) => {
    const parsed = parseGameRows(list(JSON.parse(JSON.stringify(c001Rows()).replaceAll(TDID, id))));
    if (over.mismatch !== id) return parsed;
    // 1 件目の片側だけ 1 人多い (人数の合わないゲーム)。
    const [first, ...rest] = parsed.games;
    const side = { ...first.sides[0], members: [...first.sides[0].members, { ...first.sides[0].members[0], oid: 'extra' }] };
    return { ...parsed, games: [{ ...first, sides: [side, first.sides[1]] as typeof first.sides }, ...rest] };
  };
  const gate = async (name: string, id: string): Promise<void> => {
    calls.push(`${name}:${id}`);
    if (over.failing?.has(id)) throw new N01Error('http', 'too many requests', 'tournament/get', 429);
    if (id === 's3') await over.hold;
  };
  const api = {
    season: async (id: string) => (await gate('season', id), doc(id)),
    seasonGames: async (id: string) => (await gate('games', id), { ...rows(id), truncated: false, unsure: false }),
    playerStats: async (id: string) => (over.statsFailing?.has(id) ? Promise.reject(new N01Error('http', 'too many requests', 'stats', 429)) : (await gate('stats', id), [{ oid: 'a1', opid: null, name: 'A1', teamId: 'AAAA', divisionIndex: 0, line: { darts: 60, score: 1000, n01: { manualAvg: 0, manualAvgCount: 0 } } }] as never)),
    roster: async (id: string) => (await gate('roster', id), [{ oid: 'a1', opid: null, name: 'A1', teamId: 'AAAA' }, { oid: 'b1', opid: null, name: 'B1', teamId: 'BBBB' }]),
    documentsReadAt: () => 100,
  } as unknown as MatchesApi;
  return { api, calls, doc, rows };
}

async function latest(fake: ReturnType<typeof fakeApi>, id = 's4'): Promise<SeasonData> {
  const season = await fake.api.season(id);
  const games = await fake.api.seasonGames(id);
  return { season, games: games.games, gamesReadAt: 100, fixtures: [], cards: [], standings: null, standingsError: null, unreadableGames: 0, truncated: false, pending: false, gamesError: null, fixturesError: null };
}

type Props = Parameters<typeof useCumulativeMoneyball>[0];
const base = (api: MatchesApi, data: SeasonData | null, over: Partial<Props> = {}): Props => ({ enabled: true, leagueId: 'lg', tournamentId: 's4', data, seasons: LIST, failure: null, api, ...over });

beforeEach(() => {
  globalThis.indexedDB = new IDBFactory();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('useCumulativeMoneyball', () => {
  it('直近 4 シーズンを足し、過去シーズンを端末に残して、通算を保存する', async () => {
    const fake = fakeApi();
    const data = await latest(fake);
    const hook = renderHook((p: Props) => useCumulativeMoneyball(p), { initialProps: base(fake.api, data) });
    await waitFor(() => expect(hook.result.current.result?.cumulative?.seasons.map((s) => s.id)).toEqual(['s1', 's2', 's3', 's4']), { timeout: 5000 });
    expect(hook.result.current.isStale).toBe(false);
    await waitFor(async () => expect((await loadCumulative('lg', 's4'))?.seasonIds).toEqual(['s1', 's2', 's3', 's4']));
    expect((await loadSeasonRecord('lg', 's3'))?.final).toBe(true);
  });

  it('二度目は過去シーズンを n01 に聞かない (最新シーズンの 3DA だけ)', async () => {
    const first = fakeApi();
    const data = await latest(first);
    renderHook((p: Props) => useCumulativeMoneyball(p), { initialProps: base(first.api, data) });
    await waitFor(async () => expect(await loadCumulative('lg', 's4')).not.toBeNull(), { timeout: 5000 });
    cleanup();
    const second = fakeApi();
    const hook = renderHook((p: Props) => useCumulativeMoneyball(p), { initialProps: base(second.api, await latest(second)) });
    await waitFor(() => expect(hook.result.current.result?.cumulative?.seasons).toHaveLength(4));
    expect(second.calls.filter((c) => /:s[123]$/u.test(c))).toEqual([]);
  });

  it('読み込み中は「過去シーズン読込中 n/4...」を出す', async () => {
    let release = (): void => {};
    const hold = new Promise<void>((resolve) => (release = resolve));
    const fake = fakeApi({ hold });
    const hook = renderHook((p: Props) => useCumulativeMoneyball(p), { initialProps: base(fake.api, await latest(fake, 's4')) });
    await waitFor(() => expect(hook.result.current.progress).toBe('過去シーズン読込中 1/4...'));
    release();
    await waitFor(() => expect(hook.result.current.progress ?? null).toBeNull(), { timeout: 5000 });
  });

  it('オフライン: シーズンを読めなくても、保存した通算を表示する (エラーの警告は重ねない)', async () => {
    const fake = fakeApi();
    renderHook((p: Props) => useCumulativeMoneyball(p), { initialProps: base(fake.api, await latest(fake)) });
    await waitFor(async () => expect(await loadCumulative('lg', 's4')).not.toBeNull(), { timeout: 5000 });
    cleanup();
    const hook = renderHook((p: Props) => useCumulativeMoneyball(p), { initialProps: base(fake.api, null, { seasons: null, failure: 'n01 に接続できませんでした' }) });
    await waitFor(() => expect(hook.result.current.isStale).toBe(true));
    expect(hook.result.current.result?.cumulative?.seasons).toHaveLength(4);
    expect(hook.result.current.listNotice).toBeNull();
    render(<MoneyballStats view={hook.result.current} scope="cumulative" />);
    expect(screen.getByTestId('moneyball-stats').querySelector('.notice.warn')).toBeNull();
    expect(screen.getByTestId('moneyball-stale').textContent).toContain('最新とは限りません');
  });

  it('過去シーズンの取得が HTTP 429: 保存した通算を表示し、理由と再試行を出す', async () => {
    const status = { s3: 30 };
    const fake = fakeApi({ status });
    renderHook((p: Props) => useCumulativeMoneyball(p), { initialProps: base(fake.api, await latest(fake)) });
    await waitFor(async () => expect(await loadCumulative('lg', 's4')).not.toBeNull(), { timeout: 5000 });
    cleanup();
    const limited = fakeApi({ status, failing: new Set(['s3']) });
    const hook = renderHook((p: Props) => useCumulativeMoneyball(p), { initialProps: base(limited.api, await latest(fake)) });
    await waitFor(() => expect(hook.result.current.retry).toBeTypeOf('function'), { timeout: 5000 });
    expect(hook.result.current.isStale).toBe(true);
    expect(hook.result.current.result).not.toBeNull();
    expect(hook.result.current.notice).toBeTruthy();
    render(<MoneyballStats view={hook.result.current} scope="cumulative" />);
    expect(screen.getAllByRole('button', { name: '再試行' })).toHaveLength(1);
  });

  it('今季に人数の合わないゲームがあっても保存済みで固定せず、最新の集計を警告つきで出し、シーズンは確定しない', async () => {
    const status = { s4: 30 };
    const fake = fakeApi({ status });
    renderHook((p: Props) => useCumulativeMoneyball(p), { initialProps: base(fake.api, await latest(fake)) });
    const before = await waitFor(async () => {
      const snapshot = await loadCumulative('lg', 's4');
      expect(snapshot).not.toBeNull();
      return snapshot!;
    }, { timeout: 5000 });
    cleanup();
    const odd = fakeApi({ status, mismatch: 's4' });
    const hook = renderHook((p: Props) => useCumulativeMoneyball(p), { initialProps: base(odd.api, await latest(odd)) });
    await waitFor(() => expect(hook.result.current.notice).toContain('人数の合わないゲーム 1 件'), { timeout: 5000 });
    expect(hook.result.current.isStale).toBe(false);
    expect(hook.result.current.result?.matchCount).toBe(before.result.matchCount - 1);
    await waitFor(async () => expect((await loadCumulative('lg', 's4'))?.result.matchCount).toBe(before.result.matchCount - 1));
    expect((await loadSeasonRecord('lg', 's4'))?.final).toBe(false);
  });

  it('過去シーズンの 3DA だけ 429: 欠けた集計より保存した通算を優先し、再試行を出す', async () => {
    const status = { s3: 30 };
    const fake = fakeApi({ status });
    renderHook((p: Props) => useCumulativeMoneyball(p), { initialProps: base(fake.api, await latest(fake)) });
    await waitFor(async () => expect(await loadCumulative('lg', 's4')).not.toBeNull(), { timeout: 5000 });
    cleanup();
    const limited = fakeApi({ status, statsFailing: new Set(['s3']) });
    const hook = renderHook((p: Props) => useCumulativeMoneyball(p), { initialProps: base(limited.api, await latest(fake)) });
    await waitFor(() => expect(hook.result.current.retry).toBeTypeOf('function'), { timeout: 5000 });
    expect(hook.result.current.isStale).toBe(true);
    expect(hook.result.current.notice).toBeTruthy();
  });

  it('計算式の版が変わっていたら、保存したシーズンの入力から端末内で作り直す (n01 に聞かない)', async () => {
    const fake = fakeApi();
    renderHook((p: Props) => useCumulativeMoneyball(p), { initialProps: base(fake.api, await latest(fake)) });
    const saved = await waitFor(async () => {
      const snapshot = await loadCumulative('lg', 's4');
      expect(snapshot).not.toBeNull();
      return snapshot!;
    }, { timeout: 5000 });
    await saveCumulative({ ...saved, result: { ...saved.result, algoVersion: '0.0.0', players: [] } });
    const rebuilt = await loadCumulative('lg', 's4');
    expect(rebuilt?.result.algoVersion).toBe(CUMULATIVE_RESULT_VERSION);
    expect(rebuilt?.result.players.length).toBe(saved.result.players.length);
  });
});

describe('旧版の通算が残り、確定済みのシーズン記録から試合が欠けている端末', () => {
  /** 4 季を保存したあと、通算を旧版にし、s2 の記録から 1 試合を抜く (アプリの保存処理は通さない)。 */
  async function damaged(): Promise<{ matchCount: number; games: number }> {
    const fake = fakeApi();
    renderHook((p: Props) => useCumulativeMoneyball(p), { initialProps: base(fake.api, await latest(fake)) });
    const saved = await waitFor(async () => {
      const snapshot = await loadCumulative('lg', 's4');
      expect(snapshot).not.toBeNull();
      return snapshot!;
    }, { timeout: 5000 });
    cleanup();
    await saveCumulative({ ...saved, result: { ...saved.result, algoVersion: '1.1.0/1.0.1' } });
    const record = (await loadSeasonRecord('lg', 's2'))!;
    expect(record.final).toBe(true);
    const db = await new Promise<IDBDatabase>((resolve) => {
      const open = indexedDB.open(MONEYBALL_DB_NAME);
      open.onsuccess = () => resolve(open.result);
    });
    await new Promise<void>((resolve) => {
      const tx = db.transaction('season_cache', 'readwrite');
      tx.objectStore('season_cache').put({ ...record, matches: record.matches.slice(1) });
      tx.oncomplete = () => resolve();
    });
    db.close();
    return { matchCount: saved.result.matchCount, games: record.matches.length };
  }

  it('オンライン: 欠けた季だけを n01 から読み直し、全試合の通算を出して保存も直す', async () => {
    const full = await damaged();
    const fake = fakeApi();
    const shown: number[] = [];
    const hook = renderHook((p: Props) => {
      const view = useCumulativeMoneyball(p);
      if (view.result) shown.push(view.result.matchCount);
      return view;
    }, { initialProps: base(fake.api, await latest(fake)) });
    await waitFor(() => expect(hook.result.current.result).not.toBeNull(), { timeout: 5000 });
    await waitFor(async () => expect((await loadCumulative('lg', 's4'))?.result.matchCount).toBe(full.matchCount));
    expect(new Set(shown)).toEqual(new Set([full.matchCount]));
    expect(fake.calls.filter((c) => /^season:s[123]$/u.test(c))).toEqual(['season:s2']);
    expect((await loadSeasonRecord('lg', 's2'))?.matches).toHaveLength(full.games);
    cleanup();
    // 直ったあとは、また確定済みとして読み直さない。
    const again = fakeApi();
    const next = renderHook((p: Props) => useCumulativeMoneyball(p), { initialProps: base(again.api, await latest(again)) });
    await waitFor(() => expect(next.result.current.isStale).toBe(false));
    await waitFor(() => expect(next.result.current.result?.matchCount).toBe(full.matchCount));
    expect(again.calls.filter((c) => /:s[123]$/u.test(c))).toEqual([]);
  });

  it('オフライン・読み直しの失敗: 残りだけの通算を出さず、理由 (と再試行) を出す', async () => {
    await damaged();
    const fake = fakeApi({ failing: new Set(['s2']) });
    const offline = renderHook((p: Props) => useCumulativeMoneyball(p), { initialProps: base(fake.api, null, { seasons: null, failure: 'n01 に接続できませんでした' }) });
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect([offline.result.current.result, offline.result.current.loading, offline.result.current.notice]).toEqual([null, false, 'n01 に接続できませんでした']);
    cleanup();
    const limited = renderHook((p: Props) => useCumulativeMoneyball(p), { initialProps: base(fake.api, await latest(fake)) });
    await waitFor(() => expect(limited.result.current.retry).toBeTypeOf('function'), { timeout: 5000 });
    expect(limited.result.current.result).toBeNull();
    expect(limited.result.current.notice).toBeTruthy();
  });
});

describe('シーズンが少ない・部門が 1 つのリーグ', () => {
  it.each([2, 3])('%i 季のリーグ: その数だけを通算して保存し、切替と説明に実際の季数を出す', async (n) => {
    const fake = fakeApi();
    const seasons = LIST.slice(0, n);
    const hook = renderHook((p: Props) => useCumulativeMoneyball(p), { initialProps: base(fake.api, await latest(fake), { seasons }) });
    await waitFor(() => expect(hook.result.current.result?.cumulative?.seasons).toHaveLength(n), { timeout: 5000 });
    expect(hook.result.current.notice).toBeNull();
    await waitFor(async () => expect((await loadCumulative('lg', 's4'))?.seasonIds).toHaveLength(n));
    render(<MoneyballStats view={hook.result.current} scope="cumulative" onScope={() => {}} seasonCount={n} />);
    expect(screen.getByRole('button', { name: `通算（直近${n}季）` })).toBeTruthy();
    const text = screen.getByTestId('moneyball-stats').textContent;
    expect(text).toContain(`直近${n}シーズン通算（参考指標）`);
    // 部門が 1 つ: 昇降格・ディビジョンの文言、絞り込み、平均の行を出さない。
    expect(text).not.toMatch(/昇降格|ディビジョン/u);
    expect(screen.queryByTestId('moneyball-division-averages')).toBeNull();
  });

  it('過去シーズンの途中で止まっても、端末に残すリーグの数は上限まで', async () => {
    for (let i = 0; i < CACHED_LEAGUES; i += 1) await saveSeasonRecord({ key: `o${i}|t${i}`, leagueId: `o${i}`, tournamentId: `t${i}`, title: '', league: true, complete: true, final: true, savedAt: i + 1, version: SEASON_RECORD_VERSION, teams: [], divisions: [], matches: [], players: [], members: null });
    const fake = fakeApi({ failing: new Set(['s2']) });
    const hook = renderHook((p: Props) => useCumulativeMoneyball(p), { initialProps: base(fake.api, await latest(fake)) });
    await waitFor(() => expect(hook.result.current.notice).toBeTruthy(), { timeout: 5000 });
    expect(await loadSeasonRecord('lg', 's3')).toBeTruthy();
    expect(await loadSeasonRecord('o0', 't0')).toBeNull();
    expect(await loadSeasonRecord('o1', 't1')).toBeTruthy();
  });

  it('取りやめたら (別のリーグへの切替)、過去シーズンの残りを読みに行かない', async () => {
    let release = (): void => {};
    const fake = fakeApi({ hold: new Promise<void>((resolve) => (release = resolve)) });
    const hook = renderHook((p: Props) => useCumulativeMoneyball(p), { initialProps: base(fake.api, await latest(fake)) });
    await waitFor(() => expect(fake.calls).toContain('season:s3'), { timeout: 5000 });
    hook.rerender(base(fake.api, null, { leagueId: 'other', tournamentId: 'x1', seasons: null }));
    const sent = fake.calls.length;
    release();
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(fake.calls.slice(sent).filter((call) => /:s[123]$/u.test(call) && call !== 'games:s3')).toEqual([]);
    expect(await loadSeasonRecord('lg', 's3')).toBeNull();
    expect(hook.result.current.result).toBeNull();
  });
});

describe('通算の表示', () => {
  const connectedView = async () => {
    const fake = fakeApi();
    const hook = renderHook((p: Props) => useCumulativeMoneyball(p), { initialProps: base(fake.api, await latest(fake)) });
    await waitFor(() => expect(hook.result.current.result?.cumulative).toBeTruthy(), { timeout: 5000 });
    return hook.result.current;
  };

  it('シーズン名を短くする', () => {
    expect(seasonShortLabel('2026 ATDO DARTS LEAGUE 2nd')).toBe('2026 2nd');
    expect(seasonShortLabel('東京ダーツ協会（TDA） 2026年度 中期リーグ戦')).toBe('2026 中期');
    expect(seasonShortLabel('千葉リーグ（ハード部門）２０２６年度後期')).toBe('2026 後期');
    expect(seasonShortLabel('TDO 2026/3rd')).toBe('2026 3rd');
    expect(seasonShortLabel('名前のないシーズン')).toBe('名前のないシーズン');
  });

  it('切替を出し、選んだ範囲を押された状態にする', async () => {
    const view = await connectedView();
    const picked: string[] = [];
    render(<MoneyballStats view={view} scope="cumulative" onScope={(s) => picked.push(s)} seasonCount={4} />);
    expect(screen.getByRole('button', { name: '通算（直近4季）' }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: '今シーズン' }));
    expect(picked).toEqual(['season']);
  });

  it('範囲を切り替えるとディビジョン・チームの絞り込みは戻し、並び替えと「全選手を表示」は保つ', async () => {
    const view = await connectedView();
    function Page(): React.JSX.Element {
      const [scope, setScope] = useState<EloScope>('cumulative');
      return <MoneyballStats view={{ ...view, divisions: ['Aディビジョン', 'Bディビジョン'] }} scope={scope} onScope={setScope} />;
    }
    render(<Page />);
    const select = (name: string): HTMLSelectElement => screen.getByRole('combobox', { name }) as HTMLSelectElement;
    const all = (): HTMLInputElement => screen.getByRole('checkbox', { name: /全選手を表示/u }) as HTMLInputElement;
    const sort = (): string | null => screen.getByRole('button', { name: '対戦強度' }).getAttribute('aria-pressed');
    fireEvent.change(select('ディビジョン'), { target: { value: '0' } });
    fireEvent.change(select('チーム'), { target: { value: select('チーム').options[1].value } });
    fireEvent.click(screen.getByRole('button', { name: '対戦強度' }));
    fireEvent.click(all());
    fireEvent.click(screen.getByRole('button', { name: '今シーズン' }));
    expect(screen.getByRole('button', { name: '今シーズン' }).getAttribute('aria-pressed')).toBe('true');
    expect([select('ディビジョン').value, select('チーム').value]).toEqual(['', '']);
    expect([all().checked, sort()]).toEqual([true, 'true']);
  });

  it('「Elo算出定義」は履歴の移動 (戻る・進む) で閉じる: 隠れた一覧に残ってスクロールを固定しない', async () => {
    render(<MoneyballStats view={await connectedView()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Elo算出定義' }));
    expect(screen.getByRole('dialog', { name: 'Elo算出定義' })).toBeTruthy();
    fireEvent.popState(window);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('今期未出場の選手の名前から Elo+ のカードを開き、履歴の移動で閉じる', async () => {
    const view = await connectedView();
    const players = view.result!.players.map((p) => (p.playerId === 'a1' ? { ...p, lastSeasonId: 's1' } : p));
    render(<MoneyballStats view={{ ...view, result: { ...view.result!, players } }} />);
    fireEvent.click(screen.getByRole('checkbox', { name: /全選手を表示/u }));
    const name = players.find((p) => p.playerId === 'a1')!.name;
    fireEvent.click(screen.getByRole('button', { name }));
    expect(within(screen.getByRole('dialog', { name })).getByTestId('moneyball-card').textContent).toContain('通算Elo');
    fireEvent.popState(window);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('選手カードに、最後に出たシーズン・チームと、推移の境界線がある', async () => {
    const view = await connectedView();
    render(<MoneyballSection view={view} oid="a1" />);
    const card = screen.getByTestId('moneyball-card');
    expect(card.textContent).toContain('通算Elo');
    expect(screen.getByTestId('moneyball-last-season').textContent).toContain('最終出場:');
    expect(card.querySelectorAll('svg.pc-spark line.break').length).toBeGreaterThan(0);
  });
});
