import { describe, expect, it } from 'vitest';
import { ALGO_VERSION, isMoneyballEnabled } from '../config';
import { computeMoneyball, isUpsetChance, percentiles, strengthOfSchedule } from '../eloEngine';
import type { MoneyballMatchInput, PlayerBaseStats } from '../types';
import { play } from './fixtures';

const run = (matches: MoneyballMatchInput[], stats: PlayerBaseStats[] = []) => {
  const result = computeMoneyball(matches, stats);
  return { result, of: (id: string) => result.players.find((p) => p.playerId === id)! };
};
const stat = (playerId: string, compositeStatsValue: number | null): PlayerBaseStats => ({ playerId, name: playerId, compositeStatsValue });

/** 選手を狙った Elo に近づけてから試合させる代わりに、勝ちを重ねて作る。 */
const beats = (winner: string, loser: string, times: number): MoneyballMatchInput[] => Array.from({ length: times }, () => play([winner], [loser], 2, 0));

describe('Elo', () => {
  it.each([
    [['a'], ['b'], 16],
    [['a', 'b'], ['c', 'd'], 8],
    [['a', 'b', 'c', 'd'], ['e', 'f', 'g', 'h'], 4],
  ])('a win between equals moves %j by K/N', (a, b, delta) => {
    const { of } = run([play(a, b, 2, 0)]);
    for (const id of a) expect(of(id).elo).toBe(1500 + delta);
    for (const id of b) expect(of(id).elo).toBe(1500 - delta);
    expect(of(a[0]).lastDelta).toBe(delta);
    expect(of(a[0]).history).toEqual([1500, 1500 + delta]);
  });

  it('is zero-sum over 30 mixed games (singles, doubles, gallon)', () => {
    const ids = Array.from({ length: 12 }, (_, i) => `p${i}`);
    const matches = Array.from({ length: 30 }, (_, i) => {
      const size = [1, 2, 4][i % 3];
      const pick = (offset: number) => Array.from({ length: size }, (_, k) => ids[(i + offset + k) % ids.length]);
      return play(pick(0), pick(5), i % 4 === 0 ? 1 : 2, i % 4 === 0 ? 1 : i % 2);
    });
    const { result } = run(matches);
    expect(result.matchCount).toBe(30);
    expect(result.players).toHaveLength(12);
    expect(Math.abs(result.players.reduce((sum, p) => sum + p.elo, 0) - 12 * 1500)).toBeLessThan(1e-9);
  });

  it('is identical for any input order, ties in start time broken by match id', () => {
    const at = { startTimeMs: 1_800_000_000_000 };
    const matches = [
      play(['a'], ['b'], 2, 0, { ...at, matchId: 'x2' }),
      play(['b'], ['c'], 2, 1, { ...at, matchId: 'x1' }),
      play(['c'], ['a'], 2, 0, { ...at, matchId: 'x3' }),
      play(['a'], ['c'], 0, 2),
    ];
    const frozen = JSON.stringify(matches);
    const expected = computeMoneyball(matches, []);
    for (const order of [[...matches].reverse(), [matches[2], matches[0], matches[3], matches[1]]]) expect(computeMoneyball(order, [])).toEqual(expected);
    expect(JSON.stringify(matches)).toBe(frozen);
    // x1 (b beats c) は x2 より先: a に負ける時点の b は 1516。
    const b = expected.players.find((p) => p.playerId === 'b')!;
    expect(b.history[1]).toBe(1516);
  });

  it('a draw between equals changes nothing; against a stronger side it gains', () => {
    expect(run([play(['a'], ['b'], 1, 1)]).of('a').elo).toBe(1500);
    const { of } = run([...beats('b', 'c', 3), play(['a'], ['b'], 1, 1)]);
    expect(of('a').elo).toBeGreaterThan(1500);
    expect(of('a').draws).toBe(1);
  });

  it('counts the skipped games and computes without them', () => {
    const { result } = run([play(['a'], ['b'], 2, 0), play(['a'], ['b'], 2, 0, { finished: false }), play(['a'], ['a'], 2, 0)]);
    expect(result.matchCount).toBe(1);
    expect(result.skipped).toEqual({ unfinished: 1, duplicate_player: 1 });
    expect(result.algoVersion).toBe(ALGO_VERSION);
  });

  it('keeps a player with no id apart by name', () => {
    const match = play(['a'], ['b'], 2, 0);
    match.teamA.players = [{ playerId: null, name: 'Ｔａｒｏ' }];
    expect(computeMoneyball([match], []).players.map((p) => p.key)).toEqual(['id:b', 'name:taro']);
  });
});

describe('giant killer', () => {
  it('counts an opponent 50 or more above, not 49.9', () => {
    expect(isUpsetChance(1500, 1549.9)).toBe(false);
    expect(isUpsetChance(1500, 1550)).toBe(true);
    expect(isUpsetChance(1550, 1500)).toBe(false);
  });

  it('counts the games against a stronger side', () => {
    const two = run([...beats('s', 'z', 2), play(['a'], ['s'], 2, 0)]); // s ≈ 1530.5
    expect(two.of('a').upsetGames).toBe(0);
    const four = run([...beats('s', 'z', 4), play(['a'], ['s'], 2, 0)]); // s ≈ 1555.9
    expect(four.of('a')).toMatchObject({ upsetGames: 1, upsetWins: 1 });
    expect(four.of('s').upsetGames).toBe(0);
  });

  it('weights upset points by the number of players (gallon)', () => {
    const lead = ['e', 'f', 'g', 'h'];
    const others = ['w', 'x', 'y', 'z'];
    const { of } = run([...Array.from({ length: 16 }, () => play(lead, others, 1, 0)), play(['a', 'b', 'c', 'd'], lead, 1, 0)]);
    const strong = of('e').history.at(-2)!;
    expect(strong - 1500).toBeGreaterThanOrEqual(50);
    expect(of('a').upsetPoints).toBeCloseTo(0.25 * (1 - 1 / (1 + 10 ** ((strong - 1500) / 400))), 12);
  });
});

describe('strength of schedule', () => {
  it('weights singles 1600 and gallon 1400 to 1560', () => {
    expect(strengthOfSchedule([{ weight: 1, rating: 1600 }, { weight: 0.25, rating: 1400 }])).toBe(1560);
  });

  it('uses the opponents’ rating before each game', () => {
    const matches = [play(['a'], ['b'], 2, 0), play(['a'], ['b'], 2, 0)];
    expect(run(matches).of('a').sos).toBe((1500 + 1484) / 2);
  });
});

describe('overperformance', () => {
  const five = (a: string, b: string) => beats(a, b, 5);

  it('compares Elo and 3DA percentiles among players with 5 games or more', () => {
    const { of } = run([...five('a', 'b'), play(['c'], ['d'], 2, 0)], [stat('a', 40), stat('b', 60), stat('c', 90), stat('d', 10)]);
    expect(of('a').overperformance).toBe(100);
    expect(of('b').overperformance).toBe(-100);
    expect(of('c').overperformance).toBeNull();
  });

  it('ranks within each division', () => {
    const second = five('c', 'd').map((m) => ({ ...m, division: 1 }));
    const { of } = run([...five('a', 'b'), ...second], [stat('a', 60), stat('b', 50), stat('c', 30), stat('d', 20)]);
    expect(['a', 'b', 'c', 'd'].map((id) => of(id).overperformance)).toEqual([0, 0, 0, 0]);
  });

  it('uses the middle rank for ties', () => {
    expect(percentiles([1, 2, 2, 3])).toEqual([0, 50, 50, 100]);
  });

  it('is null for a population of none or one', () => {
    expect(percentiles([])).toEqual([]);
    expect(percentiles([7])).toEqual([null]);
    const { of } = run(five('a', 'b'), [stat('a', 40), stat('b', null)]);
    expect(of('a').overperformance).toBeNull();
    expect(of('b').overperformance).toBeNull();
  });
});

describe('deciders', () => {
  it.each([
    [2, 1, 1],
    [3, 2, 1],
    [1, 0, 0],
    [3, 0, 0],
    [2, 0, 0],
  ])('%i-%i', (a, b, deciders) => {
    const { of } = run([play(['a'], ['b'], a, b)]);
    expect(of('a')).toMatchObject({ deciderGames: deciders, deciderWins: deciders });
    expect(of('b')).toMatchObject({ deciderGames: deciders, deciderWins: 0 });
  });
});

describe('tags', () => {
  it('are given only with five games or more', () => {
    const { of } = run(Array.from({ length: 5 }, () => play(['a'], ['b'], 2, 1)));
    expect(of('a').tags).toContain('clutch_winner');
    expect(run(Array.from({ length: 4 }, () => play(['a'], ['b'], 2, 1))).of('a').tags).toEqual([]);
  });

  it('clutch needs four deciders with 60% won', () => {
    const played = (deciders: number, wins: number) => run([...Array.from({ length: deciders }, (_, i) => play(['a'], ['b'], i < wins ? 2 : 1, i < wins ? 1 : 2)), ...Array.from({ length: 5 - deciders }, () => play(['a'], ['b'], 2, 0))]).of('a');
    expect(played(3, 3).tags).not.toContain('clutch_winner');
    expect(played(4, 3).tags).toContain('clutch_winner');
    expect(played(4, 2).tags).not.toContain('clutch_winner');
    expect(played(5, 3).tags).toContain('clutch_winner'); // ちょうど 60%
  });

  it('giant killer needs two games against a stronger side with half won', () => {
    // s を 1550 以上にしてから a が対戦する。出場数は、格下 q との試合で 5 に合わせる。
    const played = (games: [number, number][]) => run([...beats('s', 'z', 6), ...games.map(([a, b]) => play(['a'], ['s'], a, b)), ...beats('a', 'q', 5 - games.length)]).of('a');
    const one = played([[2, 0]]);
    expect(one.upsetGames).toBe(1);
    expect(one.tags).not.toContain('giant_killer');
    const two = played([[0, 2], [2, 0]]);
    expect(two).toMatchObject({ upsetGames: 2, upsetWins: 1 });
    expect(two.tags).toContain('giant_killer');
  });
});

describe('feature flag', () => {
  it('is on for ATDO only, by key or league id', () => {
    expect(isMoneyballEnabled('ATDO')).toBe(true);
    expect(isMoneyballEnabled('lg_l3hI_3397')).toBe(true);
    for (const other of ['TDO', 'TDA', 'Light League', 'lg_3qgW_6619', 'lg_Ev9v_7379', '', null, undefined]) expect(isMoneyballEnabled(other)).toBe(false);
  });
});

describe('player identity and division', () => {
  it('a game whose division is unreadable keeps the division already known', () => {
    const result = computeMoneyball([play(['a'], ['b'], 2, 0), play(['a'], ['b'], 2, 0, { division: null })], []);
    expect(result.players.map((p) => p.division)).toEqual([0, 0]);
  });

  it('stores the trimmed player id, the one the player card looks up', () => {
    const match = play(['a'], ['b'], 2, 0);
    match.teamA.players = [{ playerId: ' a ', name: 'A' }];
    expect(computeMoneyball([match], []).players.map((p) => p.playerId)).toEqual(['a', 'b']);
  });
});
