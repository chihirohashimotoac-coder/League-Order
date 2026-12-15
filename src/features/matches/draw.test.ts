import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { drawIndex, hasDraw, parseBracket, parseDraw, rowScore } from './draw';
import { groupMatches, parseCompetition } from './competition';
import { parseGameRows } from './parse';

/**
 * 対戦表の読み取り。フィクスチャ (src/test/n01/draws) は 2026-12-15 に n01 公開 API の
 * `tournament/get` から取ったもので、表・結果・エントリー ID だけを残し、名前は ID に置き換えてある。
 */

type Rec = Record<string, unknown>;
const fixture = (name: string): Rec => (JSON.parse(readFileSync(`${__dirname}/../../test/n01/draws/${name}.json`, 'utf8')) as { tournament: Rec }).tournament;
const draw = (name: string) => parseDraw(fixture(name));
const all = <T,>(rounds: T[][]): T[] => rounds.flat();

describe('parseDraw: 実在大会の対戦表', () => {
  it('ATDO 2026 メンズ (229 エントリー・256 枠): 8 ラウンド、勝ち上がりは表のまま、優勝まで', () => {
    const value = draw('atdo-mens-256');
    expect(value.skipped).toEqual([]);
    const [main] = value.brackets;
    expect(main.rounds.map((round) => round.length)).toEqual([128, 64, 32, 16, 8, 4, 2, 1]);
    expect(all(main.rounds).every((match) => match.winner !== null)).toBe(true);
    expect(main.champion).not.toBeNull();
    // 結果のある対戦と不戦勝で全試合 (どちらでもない対戦はない)。
    expect(all(main.rounds).filter((match) => match.score).length + all(main.rounds).filter((match) => match.bye).length).toBe(255);
    // 勝者はスコアの多い側 (表の勝ち上がりとスコアが矛盾しない)。
    for (const match of all(main.rounds)) if (match.score && match.winner !== null) expect(match.score[match.winner]).toBeGreaterThan(match.score[1 - match.winner]);
  });

  it('ATDO 2026 レディース (45 エントリー・64 枠)', () => {
    expect(draw('atdo-ladies-64').brackets[0].rounds.map((round) => round.length)).toEqual([32, 16, 8, 4, 2, 1]);
  });

  it('AKDO 2026 ダブルス (team_games=1): 数値キーのオブジェクトの結果を読む', () => {
    const doc = fixture('akdo-doubles-256');
    expect(Array.isArray(doc.t_result)).toBe(false);
    const value = parseDraw(doc);
    const [main] = value.brackets;
    expect(main.rounds).toHaveLength(8);
    expect(all(main.rounds).filter((match) => match.score).length).toBe(141);
  });

  it('THE STEEL Gold Open: 255 要素の 1 回戦を 256 枠として読み、予選 66 グループと区別する', () => {
    const doc = fixture('steel-gold-open');
    expect((doc.t_table as unknown[][])[0]).toHaveLength(255);
    const value = parseDraw(doc);
    expect(value.groups).toHaveLength(66);
    expect(value.groups.every((group) => group.members.length >= 3)).toBe(true);
    expect(value.brackets[0].rounds[0]).toHaveLength(128);
    expect(value.brackets[0].champion).not.toBeNull();
  });

  it('THE STEEL Silver Open: 予選 73 グループ + 決勝', () => {
    const value = draw('steel-silver-open');
    expect(value.groups).toHaveLength(73);
    expect(value.brackets[0].rounds[0]).toHaveLength(128);
  });

  it('JAPAN OPEN 2026: 予選 12 グループ (5 人、各 10 試合) + 32 枠の決勝', () => {
    const value = draw('japan-open-2026');
    expect(value.groups).toHaveLength(12);
    expect(value.groups.every((group) => group.matches.length === 10 && group.matches.every((match) => match.score))).toBe(true);
    expect(value.brackets[0].rounds[0]).toHaveLength(16);
  });

  it('D-TOUR CONNECT 最終戦 (試合記録なし): 結果だけで表になる。結果のない勝ち上がりはスコアを空けたまま', () => {
    const [main] = draw('dtour-connect-final').brackets;
    expect(main.rounds[0]).toHaveLength(64);
    const unscored = all(main.rounds).filter((match) => match.winner !== null && !match.score && !match.bye);
    expect(unscored.length).toBeGreaterThan(0);
    expect(unscored.every((match) => match.sides[0] && match.sides[1])).toBe(true);
  });

  it('K-Plus ハウス: 数値キーのオブジェクトの表を、位置を保って読む', () => {
    const doc = fixture('kplus-numeric-keys');
    expect(Array.isArray((doc.t_table as unknown[])[2])).toBe(false);
    const [main] = parseDraw(doc).brackets;
    expect(main.rounds.map((round) => round.length)).toEqual([4, 2, 1]);
    expect(main.rounds[1][0].winner).not.toBeNull();
    expect(main.champion).not.toBeNull();
  });

  it('NorthCafe: 1 回戦の空欄は空き枠、勝ち上がった相手は不戦勝 (結果なし)', () => {
    const [main] = draw('northcafe-bye').brackets;
    const byes = main.rounds[0].filter((match) => match.bye);
    expect(byes).toHaveLength(4);
    for (const bye of byes) {
      expect(bye.score).toBeNull();
      expect(bye.vacant[1 - bye.winner!]).toBe(true);
      expect(bye.sides[bye.winner!]).not.toBeNull();
    }
  });

  it('1 dawhar (開催中): 決勝は未定、3 位決定戦は途中のスコアでも勝者を決めない', () => {
    const value = draw('dawhar-in-progress');
    const [main] = value.brackets;
    expect(main.rounds[1][0].sides.every(Boolean)).toBe(true);
    expect(main.rounds[1][0].winner).toBeNull();
    expect(main.champion).toBeNull();
    const [third] = value.thirds;
    expect(third.ttype).toBe('t3');
    expect(third.rounds[0][0].score).toEqual([1, 0]);
    expect(third.rounds[0][0].winner).toBeNull();
    expect(value.groups).toHaveLength(2);
  });

  it('Nooit te laat: 3 位決定戦なし (t_setting.t3 = 0) の大会に残った t3_table は表示しない。本戦はそのまま', () => {
    const value = draw('nooit-t3-off');
    expect(value.thirds).toEqual([]);
    expect(value.skipped).toEqual([]);
    expect(value.brackets[0].rounds[0]).toHaveLength(8);
    // 設定がない表 (ここでは同じ大会の t_setting を除いたもの) は、これまでどおり表示する。
    const unset = fixture('nooit-t3-off');
    delete unset.t_setting;
    expect(parseDraw(unset).thirds).toHaveLength(1);
  });

  it('開始前の表: 対戦だけで、勝者もスコアもない', () => {
    const [main] = draw('friday-pre-start').brackets;
    expect(main.rounds[0].every((match) => match.winner === null && match.score === null)).toBe(true);
    expect(main.rounds[1].every((match) => match.sides.every((side) => side === null) && match.vacant.every((v) => !v))).toBe(true);
  });

  it('表が未生成の大会・ダブルエリミネーションは対戦表なし (従来の一覧)', () => {
    expect(hasDraw(draw('dhoba-not-generated'))).toBe(false);
    const casino = draw('casino-double-elim');
    expect(hasDraw(casino)).toBe(false);
    expect(casino.skipped).toContain('dw');
  });

  it('parseCompetition が対戦表を持つ', () => {
    expect(parseCompetition({ result: 0, tournament: fixture('dtour-grand-slam') }, 't_E7gf_0622').draw.brackets[0].rounds[0]).toHaveLength(16);
    expect(parseCompetition({ result: 0, tournament: { tdid: 't_x', title: 'x' } }, 't_x').draw).toEqual({ groups: [], brackets: [], thirds: [], skipped: [] });
  });
});

describe('parseBracket: 読み切れない・欠けたデータ', () => {
  it('数値キーの欠けた位置は詰めない (位置 1 の枠は位置 1 のまま)', () => {
    const value = parseBracket({ t_table: [{ 1: 'B', 2: 'C', 3: 'D' }, { 1: 'C' }, []] }, 't');
    if (!value || value === 'unreadable') throw new Error('unreadable');
    expect(value.rounds[0][0].sides).toEqual([null, 'B']);
    expect(value.rounds[0][1].sides).toEqual(['C', 'D']);
    expect(value.rounds[0][1].winner).toBe(0);
    // 位置 0 は空き枠だが、B が次に進んでいないので不戦勝とはしない。
    expect(value.rounds[0][0].bye).toBe(false);
    expect(value.rounds[1][0].sides).toEqual([null, 'C']);
    expect(value.rounds[1][0].vacant).toEqual([false, false]);
  });

  it('次の枠に、そこへ進む 2 枠以外のエントリー: 構造を読めないので表にしない', () => {
    expect(parseBracket({ t_table: [['A', 'B', 'C', 'D'], ['A', 'X'], ['']] }, 't')).toBe('unreadable');
    expect(parseDraw({ t_table: [['A', 'B', 'C', 'D'], ['A', 'X'], ['']] }).skipped).toEqual(['t']);
  });

  it('ラウンドの枠数が多すぎる・形が配列でもオブジェクトでもない', () => {
    expect(parseBracket({ t_table: [['A', 'B'], ['A', 'B', 'C']] }, 't')).toBe('unreadable');
    expect(parseBracket({ t_table: [['A', 'B'], 'A'] }, 't')).toBe('unreadable');
    expect(parseBracket({ t_table: [{ x: 'A' }] }, 't')).toBe('unreadable');
  });

  it('片側だけの結果・数値でない結果はスコアなし (0 で埋めない)', () => {
    const value = parseBracket({ t_table: [['A', 'B', 'C', 'D'], ['', ''], ['']], t_result: [{ A: { B: { r: 2 } }, C: { D: { r: '2' } }, D: { C: { r: 1 } } }] }, 't');
    if (!value || value === 'unreadable') throw new Error('unreadable');
    expect(value.rounds[0][0].score).toBeNull();
    expect(value.rounds[0][1].score).toBeNull();
  });

  it('空き枠どうしの対戦から進む枠は空き枠、片方に選手がいれば未定', () => {
    const value = parseBracket({ t_table: [['A', '', '', null, 'C', 'D', 'E', 'F'], ['A', '', '', ''], ['', ''], ['']] }, 't');
    if (!value || value === 'unreadable') throw new Error('unreadable');
    expect(value.rounds[0][0].bye).toBe(true);
    expect(value.rounds[1][0].vacant).toEqual([false, true]);
    // A は空き枠と対戦し、まだ進んでいない (公式の表に無い): 不戦勝とも勝者とも出さない。
    expect(value.rounds[1][0].winner).toBeNull();
    expect(value.rounds[1][0].bye).toBe(false);
    expect(value.rounds[1][1].vacant).toEqual([false, false]);
  });
});

describe('drawIndex: 記録された試合との照合 (ID だけ)', () => {
  const T = 't_Draw_0001';
  const row = (mid: string, tmid: string, a: string, b: string, legs: [number, number], finished = true, tdid = T) => ({
    mid,
    tdid,
    tmid,
    match_type: '01',
    title: 'Open',
    startTime: 1_800_000_000,
    endMatch: finished ? 1 : 0,
    statsData: [
      { name: '同じ名前', tpid: a, winLegs: legs[0] },
      { name: '同じ名前', tpid: b, winLegs: legs[1] },
    ],
  });
  const matchesOf = (rows: unknown[]) => groupMatches(parseGameRows({ result: 0, list: rows }).games, new Map(), T);

  it('同じ大会・形式・ラウンド・2 エントリーの試合が 1 つだけなら対応する。tmid の並びが逆でもスコアは ID で合わせる', () => {
    const find = drawIndex(matchesOf([row('m1', `${T}_t_0_B_A`, 'B', 'A', [1, 3])]));
    const hit = find('t', 0, 'A', 'B');
    expect(hit?.games[0].mid).toBe('m1');
    expect(rowScore(hit!, 'A', 'B')).toEqual([3, 1]);
    expect(rowScore(hit!, 'B', 'A')).toEqual([1, 3]);
    expect(rowScore(hit!, 'A', 'C')).toBeNull();
  });

  it('取ったレッグが欠けた行 (進行中) は、記録のスコアを出さない (0 で埋めない)', () => {
    const missing = { ...row('m1', `${T}_t_0_A_B`, 'A', 'B', [2, 0], false), statsData: [{ name: 'A', tpid: 'A' }, { name: 'B', tpid: 'B', winLegs: 2 }] };
    const hit = drawIndex(matchesOf([missing]))('t', 0, 'A', 'B');
    expect(hit?.games[0].mid).toBe('m1');
    expect(rowScore(hit!, 'A', 'B')).toBeNull();
  });

  it('別のラウンド・別の形式・別の大会・候補が 2 つ・片側が空きでは対応しない', () => {
    const find = drawIndex(
      matchesOf([
        row('m1', `${T}_t_1_A_B`, 'A', 'B', [3, 0]),
        row('m2', `${T}_rr_0_A_B`, 'A', 'B', [3, 0]),
        row('m3', `t_Other_0002_t_0_A_B`, 'A', 'B', [3, 0], true, 't_Other_0002'),
        row('m4', `${T}_t_2_C_D`, 'C', 'D', [3, 0]),
        row('m5', `${T}_t_2_D_C`, 'D', 'C', [3, 0]),
      ]),
    );
    expect(find('t', 0, 'A', 'B')).toBeNull();
    expect(find('t', 1, 'A', 'B')?.games[0].mid).toBe('m1');
    expect(find('rr', 0, 'B', 'A')?.games[0].mid).toBe('m2');
    expect(find('t', 2, 'C', 'D')).toBeNull();
    expect(find('t', 1, 'A', null)).toBeNull();
  });
});
