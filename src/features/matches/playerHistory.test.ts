import { describe, expect, it } from 'vitest';
import { MatchesApi } from './api';
import { RequestGovernor } from './governor';
import type { AnalyticsOperation, AnalyticsTransport } from '../analytics/api/readApi';
import { TDID, gameRow, list, side, tournamentDoc } from './testFixtures';
import { parseGameRows, parseSeasonDocument } from './parse';
import { playerHistory } from './playerHistory';

/**
 * 選手ページの「直近の出場」(2026-11-30): 新しい順の一覧で最新を確定する。
 * 観戦のシーズン一覧は古い順に 3,000 件までなので、その末尾は最新ではない。
 */

const season = parseSeasonDocument(tournamentDoc(), TDID);
const rows = (raw: unknown[]) => parseGameRows(list(raw)).games;
const sg = (n: number, start: number | null, opts: { finished?: boolean; a1?: boolean } = {}) =>
  gameRow(`c${String(n).padStart(3, '0')}`, 'AAAA', 'BBBB', 'sg01', [side('AAAA', [[opts.a1 === false ? 'a9' : 'a1', 'A1']], 2, 1002, 45), side('BBBB', [['b1', 'B1']], 0, 700, 42)], { start: start ?? 0, mid: `g${n}`, finished: opts.finished });

function server(all: unknown[]): { transport: AnalyticsTransport; calls: Record<string, string>[] } {
  const calls: Record<string, string>[] = [];
  const transport: AnalyticsTransport = {
    request: async (operation: AnalyticsOperation, params: Record<string, string>) => {
      if (operation !== 'match/list') throw new Error(`unexpected ${operation}`);
      calls.push(params);
      const dir = params.order === 'asc' ? 1 : -1;
      const hit = (all as Record<string, unknown>[])
        .filter((row) => String(row.tmid).includes(params.tmid__regex))
        .sort((a, b) => dir * ((a.startTime as number) - (b.startTime as number)));
      const skip = Number(params.skip ?? 0);
      return list(hit.slice(skip, skip + Number(params.count)));
    },
  };
  return { transport, calls };
}
const governor = () => new RequestGovernor(10_000, () => 0, async () => undefined);

describe('teamGamesNewest + playerHistory', () => {
  it('大きいシーズン: 古い順の上限 (3,000 件) より新しい位置の終了試合を最新として選ぶ', async () => {
    // 3,200 ゲーム。本人 (a1) の最新は 3,150 番目 — 古い順 3,000 件の外。
    const all = Array.from({ length: 3200 }, (_, i) => sg(i, 1_800_000_000 + i * 60, { a1: i % 50 === 0 }));
    const { transport, calls } = server(all);
    const api = new MatchesApi({ transport, governor: governor(), pollGovernor: governor() });
    const seasonList = await api.seasonGames(TDID);
    expect(seasonList.truncated).toBe(true);
    const fromSeasonOnly = playerHistory(season, 'a1', { season: seasonList, newest: 'failed' });
    expect(fromSeasonOnly.latest?.mid).toBe('g2950');
    expect(fromSeasonOnly.state).toBe('partial');
    const newest = await api.teamGamesNewest(TDID, 'AAAA');
    // チームの ID で絞り、新しい順に読む。
    expect(calls.at(-1)).toMatchObject({ tmid__regex: '_AAAA', order: 'desc' });
    const history = playerHistory(season, 'a1', { season: seasonList, newest });
    expect(history.latest?.mid).toBe('g3150');
    // 上限 (5 ページ) で止まっても、最新は読んだ範囲の内側なので確定。
    expect(newest.truncated).toBe(true);
    expect(history.state).toBe('confirmed');
    expect(history.appearances.slice(0, 2).map((entry) => entry.mid)).toEqual(['g3150', 'g3100']);
  });

  it('同じ開始時刻・重複・進行中・日付欠損: 1 件ずつ、進行中は数えず、日付なしは最後に理由付きで', () => {
    const seasonRows = rows([sg(1, 1_800_000_000), sg(2, 1_800_000_100), sg(3, 1_800_000_100), sg(4, null), sg(5, 1_800_000_200, { finished: false })]);
    const newest = { games: rows([sg(3, 1_800_000_100), sg(2, 1_800_000_100), sg(1, 1_800_000_000)]), truncated: false, unreadable: 0, unsure: false };
    const history = playerHistory(season, 'a1', { season: { games: seasonRows, truncated: false }, newest });
    expect(history.appearances.map((entry) => entry.mid)).toEqual(['g3', 'g2', 'g1', 'g4']);
    expect(history.latest?.mid).toBe('g3');
    expect(history.inProgress).toBe(1);
    expect(history.state).toBe('partial');
    expect(history.reasons.join()).toContain('開始時刻のないゲームが 1 件');
  });

  it('ページの境目が同時刻なら確定と言わない。別人 (同じ名前・別の ID) は数えない', () => {
    const newest = { games: rows([sg(1, 1_800_000_000), sg(2, 1_800_000_100, { a1: false })]), truncated: false, unreadable: 0, unsure: true };
    const history = playerHistory(season, 'a1', { season: { games: [], truncated: false }, newest });
    expect(history.appearances.map((entry) => entry.mid)).toEqual(['g1']);
    expect(history.state).toBe('partial');
    expect(history.reasons.join()).toContain('同じ開始時刻');
  });

  it('ダブルスは種別・勝敗だけ (チーム側の得点を個人の平均にしない)。シングルス 01 は本人の平均', () => {
    const doubles = gameRow('c009', 'AAAA', 'BBBB', 'db01', [side('AAAA', [['a1', 'A1'], ['a2', 'A2']], 1, 900, 51), side('BBBB', [['b1', 'B1'], ['b2', 'B2']], 2, 1002, 48)], { start: 1_800_000_900, mid: 'd9' });
    const history = playerHistory(season, 'a1', { season: { games: rows([doubles, sg(1, 1_800_000_000)]), truncated: false }, newest: { games: [], truncated: false, unreadable: 0, unsure: false } });
    expect(history.appearances[0]).toMatchObject({ mid: 'd9', kind: 'DOUBLES', result: 'loss', singlesAverage: null, opponent: 'Bulls' });
    expect(history.appearances[1]).toMatchObject({ mid: 'g1', kind: 'SINGLES', result: 'win' });
    expect(history.appearances[1].singlesAverage).toBeCloseTo((1002 / 45) * 3);
    expect(history.state).toBe('confirmed');
  });

  it('出場なし・取得前を区別する', () => {
    expect(playerHistory(season, 'zz', { season: { games: [], truncated: false }, newest: { games: [], truncated: false, unreadable: 0, unsure: false } }).state).toBe('none');
    expect(playerHistory(season, 'zz', { season: { games: [], truncated: false }, newest: null }).state).toBe('partial');
  });
});

describe('Codex 監査 (1 回目) の指摘', () => {
  it('2 ページ目の取得に失敗しても 1 ページ目は残し、範囲内の最新は選べるが「確定」とは言わない', async () => {
    const all = Array.from({ length: 150 }, (_, i) => sg(i, 1_800_000_000 + i * 60, { a1: i % 10 === 0 }));
    let calls = 0;
    const { transport } = server(all);
    const failing: AnalyticsTransport = { request: async (op, params, signal) => (++calls === 2 ? Promise.reject(new Error('boom')) : transport.request(op, params, signal)) };
    const api = new MatchesApi({ transport: failing, governor: governor(), pollGovernor: governor() });
    const newest = await api.teamGamesNewest(TDID, 'AAAA');
    expect(newest.games).toHaveLength(100);
    expect(newest.failedAfter).toBeTruthy();
    const history = playerHistory(season, 'a1', { season: { games: [], truncated: false }, newest });
    expect(history.latest?.mid).toBe('g140');
    expect(history.state).toBe('partial');
    expect(history.reasons.join()).toContain('途中のページ');
  });

  it('次のページが既に読んだ同時刻の行で始まっても、境目の同時刻として扱う', async () => {
    // 100 件目と 101 件目が同じ開始時刻。2 回目の読み取りでは同時刻の順序が入れ替わり、既出の行が先頭に来る。
    const rows = Array.from({ length: 120 }, (_, i) => sg(i, 1_800_000_000 + (i >= 19 && i <= 20 ? 19 : i) * 60));
    let page = 0;
    const { transport } = server(rows);
    const swapped: AnalyticsTransport = {
      request: async (op, params, signal) => {
        const body = (await transport.request(op, params, signal)) as { list: Record<string, unknown>[] };
        if (page++ === 1) body.list.unshift({ ...(body.list[0] as object), mid: 'g20' } as Record<string, unknown>);
        return body;
      },
    };
    const api = new MatchesApi({ transport: swapped, governor: governor(), pollGovernor: governor() });
    const newest = await api.teamGamesNewest(TDID, 'AAAA');
    expect(newest.unsure).toBe(true);
  });

  it('新しい順を取得できなければ、シーズン一覧が上限内でも「新しい順で確認した」とは言わない', () => {
    const history = playerHistory(season, 'a1', { season: { games: rows([sg(1, 1_800_000_000)]), truncated: false, unreadable: 2 }, newest: 'failed' });
    expect(history.state).toBe('partial');
    expect(history.reasons.join()).toContain('新しい順の一覧を取得できませんでした');
    expect(history.reasons.join()).toContain('読めない行が 2 件');
  });

  it('古い順の一覧が途中のページで止まったときは、取得エラーだけを出し「上限まで」とは言わない (Codex 監査 4 回目)', () => {
    const history = playerHistory(season, 'a1', { season: { games: rows([sg(1, 1_800_000_000)]), truncated: true, error: 'timeout (100 件まで取得)' }, newest: 'failed' });
    expect(history.reasons.join()).toContain('シーズン一覧 (古い順) も取得できませんでした (timeout (100 件まで取得))');
    expect(history.reasons.join()).not.toContain('上限');
  });
});

it('出場が 1 件も拾えなくても、同時刻の境目の不確かさは理由に出す (Codex 監査 2 回目)', () => {
  const history = playerHistory(season, 'zz', { season: { games: [], truncated: false }, newest: { games: [], truncated: false, unreadable: 0, unsure: true } });
  expect(history.state).toBe('partial');
  expect(history.reasons.join()).toContain('同じ開始時刻');
});

describe('seasonCoverage: 今季の全ゲームを読めたか (最新の確認とは別、2026-11-30 の独立検証)', () => {
  const clean = { games: [], truncated: false, unreadable: 0, unsure: false };
  it('新旧どちらの一覧にも欠け (読めない行・上限・同時刻) があれば、網羅していない (理由つき)', async () => {
    const { seasonCoverage } = await import('./playerHistory');
    const result = seasonCoverage({ truncated: true, unreadable: 2 }, { ...clean, truncated: false, unreadable: 1 }, { readTeam: 'AAAA', playerTeam: 'AAAA' });
    expect(result.complete).toBe(false);
    expect(result.reasons.join()).toContain('新しい順の一覧に読めない行が 1 件');
    expect(result.reasons.join()).toContain('シーズン一覧 (古い順) に読めない行が 2 件');
    // 最新の出場は確定でも、シーズン全体は確定ではない (別々に判定)。
    const history = playerHistory(season, 'a1', { season: { games: rows([sg(1, 1_800_000_000)]), truncated: true }, newest: { games: rows([sg(2, 1_800_000_600), sg(1, 1_800_000_000)]), truncated: true, unreadable: 0, unsure: false } });
    expect(history.state).toBe('confirmed');
    expect(seasonCoverage({ truncated: true }, { games: [], truncated: true, unreadable: 0, unsure: false }, { readTeam: 'AAAA', playerTeam: 'AAAA' }).complete).toBe(false);
  });

  it('取得範囲に問題がなければ網羅。所属の違う一覧・読み込み中・取得失敗では網羅と言わない', async () => {
    const { seasonCoverage } = await import('./playerHistory');
    expect(seasonCoverage({ truncated: true }, clean, { readTeam: 'AAAA', playerTeam: 'AAAA' })).toEqual({ complete: true, reasons: [] });
    expect(seasonCoverage({ truncated: false }, 'failed', { readTeam: 'AAAA', playerTeam: 'AAAA' }).complete).toBe(true);
    expect(seasonCoverage({ truncated: true }, clean, { readTeam: 'BBBB', playerTeam: 'AAAA' }).complete).toBe(false);
    expect(seasonCoverage({ truncated: false, pending: true }, null, { readTeam: null, playerTeam: 'AAAA' }).complete).toBe(false);
    expect(seasonCoverage({ truncated: false, error: 'x' }, 'failed', { readTeam: null, playerTeam: 'AAAA' }).reasons.join()).toContain('取得できませんでした');
  });
});

describe('seasonCoverage (Codex 監査、2026-11-30)', () => {
  const clean = { games: [], truncated: false, unreadable: 0, unsure: false };
  it('本人の所属を確かめられない (共有リンクの所属だけ) なら、所属で絞った一覧では今季全体と言わない', async () => {
    const { seasonCoverage } = await import('./playerHistory');
    const result = seasonCoverage({ truncated: true }, clean, { readTeam: 'AAAA', playerTeam: null });
    expect(result.complete).toBe(false);
    expect(result.reasons.join()).toContain('本人の所属を確かめられない');
    // リーグ全体を最後まで読めていれば今季全体。
    expect(seasonCoverage({ truncated: true }, clean, { readTeam: null, playerTeam: null }).complete).toBe(true);
  });

  it('本人の所属側に投順の欠けた終了ゲームがあれば、件数と理由を出して参考値にする', async () => {
    const { seasonCoverage } = await import('./playerHistory');
    const result = seasonCoverage({ truncated: false }, clean, { readTeam: 'AAAA', playerTeam: 'AAAA' }, 2);
    expect(result.complete).toBe(false);
    expect(result.reasons.join()).toContain('2 件');
  });
});

describe('照合できない行 (Codex 監査 2 回目、2026-11-30)', () => {
  const nameOnly = (n: number, start: number) =>
    gameRow(`c${n}`, 'AAAA', 'BBBB', 'sg02', [{ name: 'AAAA', tpid: 'AAAA', order: [{ oname: 'A1' }], winLegs: 2, winSets: 0, allScore: 1002, allDarts: 45 }, side('BBBB', [['b1', 'B1']], 0, 700, 42)], { start, mid: `n${n}` });
  it('最新の候補より新しい、名前だけ (oid なし) の行が本人の所属側にあれば、直近を確定と言わない', async () => {
    const { unmatchedRows } = await import('./playerHistory');
    const newest = { games: rows([nameOnly(9, 1_800_000_900), sg(1, 1_800_000_000)]), truncated: false, unreadable: 0, unsure: false };
    expect(unmatchedRows(newest.games, 'a1', 'AAAA').map((game) => game.mid)).toEqual(['n9']);
    const history = playerHistory(season, 'a1', { team: 'AAAA', season: { games: [], truncated: false }, newest });
    expect(history.latest?.mid).toBe('g1');
    expect(history.state).toBe('partial');
    expect(history.reasons.join()).toContain('確かめられない終了ゲームが 1 件');
    // 古い方にあるだけなら最新は確定 (網羅は別に判定)。所属が分からなければ数えない。
    const older = { ...newest, games: rows([sg(1, 1_800_000_900), nameOnly(9, 1_800_000_000)]) };
    expect(playerHistory(season, 'a1', { team: 'AAAA', season: { games: [], truncated: false }, newest: older }).state).toBe('confirmed');
    expect(unmatchedRows(newest.games, 'a1', null)).toEqual([]);
    // 照合できる出場が 0 件でも「出場なし」と断定しない。
    expect(playerHistory(season, 'a1', { team: 'AAAA', season: { games: [], truncated: false }, newest: { ...newest, games: rows([nameOnly(9, 1_800_000_900)]) } }).state).toBe('partial');
  });
});
