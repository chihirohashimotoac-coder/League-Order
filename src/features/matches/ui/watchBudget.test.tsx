import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { AppStoreProvider } from '../../../state/appStore';
import { resetBackendCache } from '../../../storage/db';
import { MatchBudgetError, MatchesApi } from '../api';
import { RequestGovernor, sharedGovernor } from '../governor';
import { c001Rows, fixtures, list, tournamentDoc } from '../testFixtures';
import WatchPage from './WatchPage';

/** 1 回の観戦で送れる通信の数 (テストごとに小さくする)。 */
const limit = vi.hoisted(() => ({ max: 200 }));
vi.mock('../environment', async () => {
  const { MatchesApi: Api } = await import('../api');
  const factory = (): MatchesApi => new Api({ maxRequests: limit.max });
  return { useMatchesApiFactory: () => factory };
});

const LEAGUE_A = 'lg_Aaaa_0001';
const LEAGUE_B = 'lg_Bbbb_0002';
/** リーグごとのシーズン (新しい順)。 */
const SEASONS: Record<string, [string, string, number][]> = {
  [LEAGUE_A]: [['t_A_0002', 'Alpha League 2nd', 30], ['t_A_0001', 'Alpha League 1st', 40]],
  [LEAGUE_B]: [['t_B_0001', 'Beta League 1st', 30]],
};
const leagueOf = (tdid: string): string => (tdid.startsWith('t_A') ? LEAGUE_A : LEAGUE_B);
const titleOf = (tdid: string): string => SEASONS[leagueOf(tdid)].find(([id]) => id === tdid)![1];

const requests: string[] = [];
/** 解放するまで応答を返さない読み取り。 */
let held: { match: (path: string, tdid: string) => boolean; wait: Promise<void> } | null = null;

function stub(status: (path: string) => number | null = () => null): void {
  vi.stubGlobal('fetch', async (input: string) => {
    const url = new URL(input);
    const path = url.pathname.replace('/api/v1/', '');
    const tdid = url.searchParams.get('tdid') ?? '';
    requests.push(`${path}|${tdid || url.searchParams.get('lgid')}`);
    if (held?.match(path, tdid)) await held.wait;
    const failed = status(path);
    if (failed) return new Response('{}', { status: failed });
    const stats = Object.fromEntries(['a1', 'a2', 'a3', 'a4', 'b1', 'b2', 'b3', 'b4'].map((oid, i) => [oid, { score: 1000 + i * 100, darts: 60, tpid: oid[0] === 'a' ? 'AAAA' : 'BBBB', oname: oid.toUpperCase() }]));
    const rows = c001Rows().map((row) => JSON.parse(JSON.stringify(row).replaceAll('t_Test_0001', tdid)) as unknown);
    const body: Record<string, () => unknown> = {
      'league/tournament/list': () => ({ result: 0, list: SEASONS[url.searchParams.get('lgid')!].map(([id, title, state], i) => ({ tdid: id, title, status: state, t_date: 0, createTime: 10 - i })) }),
      'tournament/get': () => tournamentDoc({}, { tdid, lgid: leagueOf(tdid), title: titleOf(tdid), status: SEASONS[leagueOf(tdid)].find(([id]) => id === tdid)![2] }),
      'league/schedule/get': () => ({ ...(fixtures() as object), tdid }),
      'match/list': () => list(rows),
      'tournament/standings': () => ({ result: 0, groups: [] }),
      'tournament/stats': () => ({ result: 0, stats }),
      'team/player/list': () => ({ result: 0, list: Object.keys(stats).map((oid) => ({ oid, oname: oid.toUpperCase(), tpid: oid[0] === 'a' ? 'AAAA' : 'BBBB' })) }),
    };
    return new Response(JSON.stringify(body[path]?.() ?? { result: 0, list: [] }), { status: 200 });
  });
}

const open = (hash: string): void => {
  window.location.hash = hash;
  render(
    <AppStoreProvider>
      <WatchPage initialTab="stats" />
    </AppStoreProvider>,
  );
};
const follow = (hash: string): void => {
  window.location.hash = hash;
  fireEvent(window, new HashChangeEvent('hashchange'));
  fireEvent(window, new PopStateEvent('popstate'));
};

beforeEach(() => {
  globalThis.indexedDB = new IDBFactory();
  resetBackendCache();
  requests.length = 0;
  held = null;
  limit.max = 200;
  vi.spyOn(sharedGovernor, 'acquire').mockResolvedValue();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  window.location.hash = '';
});

const BUDGET = /通信回数の上限 \(\d+ 回\) に達したため/u;

describe('観戦の通信回数の上限', () => {
  it('上限に達したことを、オフラインと区別して示す', async () => {
    limit.max = 2;
    stub();
    open(`#/watch?l=${LEAGUE_A}&v=stats`);
    expect(await screen.findByText(BUDGET)).toBeTruthy();
    expect(screen.queryByText(/ネットワーク|オフライン/u)).toBeNull();
  });

  it('別のリーグに移れば、前のリーグで使い切った分を引き継がない', async () => {
    // 日程・試合・順位・本体で 4 回。スタッツの成績は 5 回目。
    limit.max = 4;
    stub();
    open(`#/watch?l=${LEAGUE_A}&v=stats`);
    expect(await screen.findByText(BUDGET)).toBeTruthy();
    follow(`#/watch?l=${LEAGUE_B}&v=results`);
    await vi.waitFor(() => expect(requests).toContain('match/list|t_B_0001'));
    await vi.waitFor(() => expect(screen.queryByText(/読み込み中/u)).toBeNull());
    expect(screen.queryByText(BUDGET)).toBeNull();
    expect(document.querySelector('.notice.danger')).toBeNull();
  });

  it('通算 Elo+ が上限で止まったら理由を示し、再試行で続きから読める', async () => {
    // 今シーズン 7 回 (一覧・本体・日程・試合・順位・成績・名簿) と、過去シーズンの一部。
    limit.max = 8;
    stub();
    open(`#/watch?l=${LEAGUE_A}&v=stats`);
    fireEvent.click(await screen.findByRole('button', { name: 'Elo+' }));
    expect(await screen.findByText(BUDGET)).toBeTruthy();
    const sent = requests.length;
    fireEvent.click(screen.getByRole('button', { name: '再試行' }));
    await vi.waitFor(() => expect(screen.getByTestId('moneyball-stats').textContent).toContain('10試合を集計'));
    expect(screen.queryByText(BUDGET)).toBeNull();
    // 読めた応答は読み直さない。
    expect(new Set(requests).size).toBe(requests.length);
    expect(requests.length).toBeGreaterThan(sent);
  });

  it('HTTP 429 は上限ともオフラインとも言わず、対象を切り替えても停止時間が残る', async () => {
    const pause = vi.spyOn(sharedGovernor, 'pause');
    stub((path) => (path === 'tournament/get' ? 429 : null));
    open(`#/watch?l=${LEAGUE_A}&v=stats`);
    expect(await screen.findByText(/混み合って|429|回数が多/u)).toBeTruthy();
    expect(screen.queryByText(BUDGET)).toBeNull();
    expect(pause).toHaveBeenCalledWith(60);
    const until = sharedGovernor.status().pausedUntil;
    expect(until).not.toBeNull();
    stub();
    follow(`#/watch?l=${LEAGUE_B}&v=results`);
    await vi.waitFor(() => expect(requests).toContain('match/list|t_B_0001'));
    expect(sharedGovernor.status().pausedUntil).toBe(until);
  });

  it('リーグを切り替えた後に届いた前のリーグの応答は、画面に出ない', async () => {
    let release = (): void => undefined;
    held = { match: (path, tdid) => path === 'tournament/get' && tdid === 't_A_0002', wait: new Promise((resolve) => (release = resolve)) };
    stub();
    open(`#/watch?l=${LEAGUE_A}&v=results`);
    await vi.waitFor(() => expect(requests).toContain('tournament/get|t_A_0002'));
    follow(`#/watch?l=${LEAGUE_B}&v=results`);
    expect((await screen.findAllByText(/Beta/u)).length).toBeGreaterThan(0);
    release();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.queryByText(/Alpha/u)).toBeNull();
  });
});

describe('MatchesApi.renewBudget', () => {
  it('通信回数だけを数え直し、読めた応答・1 分あたりの制限・停止時間は残す', async () => {
    let clock = 0;
    const governor = new RequestGovernor(3, () => clock, async (ms) => void (clock += ms));
    let sent = 0;
    const api = new MatchesApi({ maxRequests: 2, governor, now: () => clock, transport: { request: async () => ((sent += 1), fixtures()) } });
    await api.fixtures('t_A_0001');
    await api.fixtures('t_A_0002');
    await expect(api.fixtures('t_B_0001')).rejects.toBeInstanceOf(MatchBudgetError);
    governor.pause(60, 0);
    api.renewBudget();
    await api.fixtures('t_A_0001');
    expect(sent).toBe(2);
    expect(clock).toBe(0);
    await api.fixtures('t_B_0001');
    expect(sent).toBe(3);
    expect(clock).toBeGreaterThanOrEqual(60_000);
  });
});
