import type { Page } from '@playwright/test';
import { N01_API_BASE_URL } from '../src/integrations/n01/endpoints';
import { TDID, c001Rows as rawC001Rows, fixtures, gameRow, list, side, tournamentDoc } from '../src/features/matches/testFixtures';

/**
 * 観戦の E2E が使う、固定の n01 応答 (matches.spec.ts から移した。内容は同じ)。
 * `extra` は先に照会され、値を返した操作はその値で応答する (新しい画面のテストが追加の行を差し込む)。
 */

/** n01 writes one tmid per card. */
export const c001Rows = (): unknown[] => rawC001Rows().map((row) => ({ ...(row as object), tmid: `${TDID}_lg_0_c001_AAAA_BBBB` }));
export const officialC001 = { '0_c001': { AAAA: { BBBB: { r: 3, a: 55.5 } }, BBBB: { AAAA: { r: 2, a: 50.1 } } } };
/** Today: c003 under way — the team game won by Arrows, Doubles 1 in progress. */
export const today = (): unknown[] => [
  gameRow('c003', 'AAAA', 'CCCC', 'tm01', [side('AAAA', [['a1', 'A1'], ['a2', 'A2'], ['a3', 'A3'], ['a4', 'A4']], 1, 1001, 54), side('CCCC', [['c1', 'C1'], ['c2', 'C2'], ['c3', 'C3'], ['c4', 'C4']], 0, 880, 54)], { start: 1_800_000_000, mid: 'c003_tm01' }),
  gameRow('c003', 'AAAA', 'CCCC', 'db01', [side('AAAA', [['a1', 'A1'], ['a2', 'A2']], 1, 400, 30), side('CCCC', [['c1', 'C1'], ['c2', 'C2']], 0, 300, 30)], { start: 1_800_000_900, finished: false, mid: 'c003_db01' }),
];
export const throwsBody = (mid: string): unknown => ({
  result: 0,
  changed: 1,
  mid,
  match_type: '01',
  end_match: 1,
  updateTime: 1_800_000_500_000,
  leg_data: [
    { leg: 0, first: 0, end: 1, winner: 0, darts: [15, 15], throws: [{ p: 0, r: 1, score: 180, left: 321 }, { p: 1, r: 1, score: 60, left: 441 }, { p: 0, r: 2, score: 140, left: 181 }, { p: 1, r: 2, score: 100, left: 341 }, { p: 0, r: 3, score: 100, left: 81 }, { p: 1, r: 3, score: 45, left: 296 }, { p: 0, r: 4, score: 41, left: 40 }, { p: 1, r: 4, score: 85, left: 211 }, { p: 0, r: 5, score: 40, left: 0, darts: 3, finish: 1 }] },
  ],
});

export async function serveN01Canned(page: Page, live?: () => unknown, extra?: (operation: string, q: URLSearchParams) => unknown): Promise<string[]> {
  const log: string[] = [];
  await page.route(`${N01_API_BASE_URL}/**`, async (route) => {
    const url = new URL(route.request().url());
    const operation = url.pathname.replace(/^.*\/api\/v1\//u, '');
    const q = url.searchParams;
    log.push(`${operation}?${q.toString()}`);
    let body: unknown = extra?.(operation, q) ?? null;
    const injected = body !== null;
    if (body !== null) {
      // 差し込んだ応答
    } else if (operation === 'league/tournament/list') body = { result: 0, league: { lgid: 'lg_l3hI_3397', title: 'ATDO' }, list: [{ tdid: TDID, title: 'Test League 1st', status: 30, t_date: 1_800_000_000, createTime: 1_790_000_000 }] };
    else if (operation === 'tournament/get' && q.get('tdid') === TDID) body = tournamentDoc(officialC001);
    else if (operation === 'tournament/get' && q.get('tdid') === 't_Tour_0001')
      body = { result: 0, url: 'https://n01darts.com/n01/tournament/comp.php?id=t_Tour_0001', tournament: { tdid: 't_Tour_0001', title: 'Autumn Open', status: 30, entry_list: [{ tpid: 'p1', name: 'Ann' }, { tpid: 'p2', name: 'Bo' }, { tpid: 'p3', name: 'Cy' }], rr_title: ['Group A'] } };
    else if (operation === 'league/schedule/get') body = fixtures();
    else if (operation === 'tournament/standings' && q.get('tdid') === TDID)
      body = { result: 0, tdid: TDID, groups: [{ kind: 'lg', index: 0, title: 'A Division', players: [{ tpid: 'AAAA', name: 'Arrows', rank: 1, p: 1, w: 1, d: 0, l: 0, pts: 5 }, { tpid: 'BBBB', name: 'Bulls', rank: 2, p: 1, w: 0, d: 0, l: 1, pts: 2 }, { tpid: 'CCCC', name: 'Corks', rank: 0, p: 0, w: 0, d: 0, l: 0, pts: 0 }, { tpid: 'DDDD', name: 'Doubles', rank: 0, p: 0, w: 0, d: 0, l: 0, pts: 0 }] }] };
    else if (operation === 'tournament/standings') body = { result: 0, groups: [{ kind: 'rr', index: 0, title: 'Group A', players: [{ tpid: 'p1', name: 'Ann', rank: 1, p: 1, w: 1, d: 0, l: 0, diff: 2 }] }] };
    else if (operation === 'match/list' && q.get('tdid') === 't_Tour_0001')
      body = list([
        { mid: 'tour_1', tdid: 't_Tour_0001', tmid: 't_Tour_0001_rr_0_p1_p2', schid: '', match_type: '01', title: 'Autumn Open Group A', startTime: 1_800_000_000, endMatch: 1, statsData: [{ name: 'Ann', tpid: 'p1', winLegs: 3, allScore: 1503, allDarts: 60 }, { name: 'Bo', tpid: 'p2', winLegs: 1, allScore: 1200, allDarts: 60 }] },
        { mid: 'tour_2', tdid: 't_Tour_0001', tmid: 't_Tour_0001_rr_0_p2_p3', schid: '', match_type: '01', title: 'Autumn Open Group A', startTime: 1_800_000_500, endMatch: 0, statsData: [{ name: 'Bo', tpid: 'p2', winLegs: 1, allScore: 300, allDarts: 15 }, { name: 'Cy', tpid: 'p3', winLegs: 0, allScore: 250, allDarts: 15 }] },
      ]);
    else if (operation === 'match/list' && q.get('startTime__gte')) body = list(today());
    else if (operation === 'match/list' && q.get('mid')) body = list([{ mid: q.get('mid'), tdid: 't_Tour_0001', tmid: 't_Tour_0001_rr_0_p1_p2', match_type: '01', title: 'Autumn Open Group A', endMatch: 1, statsData: [{ name: 'Ann', tpid: 'p1', winLegs: 1 }, { name: 'Bo', tpid: 'p2', winLegs: 0 }] }]);
    else if (operation === 'match/list') body = list([...c001Rows(), ...today()]);
    else if (operation === 'match/throws') body = throwsBody(q.get('mid') ?? '');
    else if (operation === 'match/live' && live) body = live();
    else if (operation === 'team/order/list')
      // Rows carry their card (`tmid`) as n01's do (manual §4.9); the 開始前 view only takes rows of the card shown (2026-11-27).
      body = { result: 0, list: [{ tmid: q.get('tmid'), tpid: 'AAAA', schid: 'sg01', fix: 1, order: [{ oid: 'a1', oname: 'A1' }] }, { tmid: q.get('tmid'), tpid: 'CCCC', schid: 'sg01', fix: 1, order: [{ oid: 'c1', oname: 'C1' }] }] };
    else if (operation === 'tournament/stats') body = { result: 0, stats: { a1: { tpid: 'AAAA', score: 3006, darts: 120, leg: 10, winLeg: 7, ton80: 2, highOut: 120, best: 15 }, b1: { tpid: 'BBBB', score: 2400, darts: 120, leg: 10, winLeg: 3, ton80: 0 } } };
    else if (operation === 'team/player/list') body = { result: 0, list: [{ tpid: 'AAAA', oid: 'a1', oname: 'A1' }, { tpid: 'BBBB', oid: 'b1', oname: 'B1' }] };
    // n01 は kind ごとに別の集計を返す: チーム単位 (stats_list) は選手の行の合計、High In は記録なし。
    // 差し込んだ応答はそのまま返す。既知の kind だけを答え、それ以外は見つからない (誤った kind を見逃さない)。
    if (!injected && operation === 'tournament/stats' && body !== null && q.get('kind') !== 'player_stats_list') {
      const rows = Object.values((body as { stats?: Record<string, Record<string, number | string>> }).stats ?? {});
      if (q.get('kind') === 'player_high_in') body = { result: 0, kind: 'player_high_in', stats: [] };
      else if (q.get('kind') !== 'stats_list') body = null;
      else {
        const teams: Record<string, Record<string, number | string>> = {};
        for (const row of rows) {
          const team = (teams[String(row.tpid)] ??= { tpid: String(row.tpid), match: 1, winMatch: 0 });
          for (const key of ['score', 'darts', 'leg', 'winLeg', 'f9Score', 'f9Darts', 'ton80']) if (typeof row[key] === 'number') team[key] = Number(team[key] ?? 0) + Number(row[key]);
        }
        body = { result: 0, kind: 'stats_list', stats: teams };
      }
    }
    if (body === null) return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ result: -1, error: 'not found' }) });
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body), headers: { 'access-control-allow-origin': '*' } });
  });
  return log;
}
