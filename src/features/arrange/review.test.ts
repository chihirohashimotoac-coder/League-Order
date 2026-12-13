import { describe, expect, it } from 'vitest';
import type { ThrowLeg } from '../matches/parse';
import fixture from './legReview.fixture.json';
import { afterInconsistent, parseLegReview, parseRoundReview, roundsKey, roundsOfLeg, type RoundReview } from './review';

/** A finished 01 leg from visits [side, round, score, left, darts?, finish?]. */
function leg(visits: [0 | 1, number, number, number, number?, boolean?][], extra: Partial<ThrowLeg> = {}): ThrowLeg {
  return {
    index: 0,
    first: 0,
    ended: true,
    winner: 0,
    thrower: null,
    round: null,
    member: null,
    left: null,
    start: [501, 501],
    numbers: null,
    marks: null,
    points: null,
    bull: false,
    dartsTotal: null,
    throws: visits.map(([side, round, score, left, darts, finish]) => ({ kind: '01', side, round, score, left, darts: darts ?? 3, finish: !!finish, member: '名前', memberId: 'oid' })),
    ...extra,
  };
}

// The leg of the fixture (made by 01 Arrangement Support's own evaluator, `evaluateRounds`).
const FIXTURE_LEG = leg([
  [0, 1, 180, 321],
  [1, 1, 100, 401],
  [0, 2, 140, 181],
  [1, 2, 0, 401],
  [0, 3, 60, 121],
  [1, 3, 140, 261],
  [0, 4, 81, 40],
  [1, 4, 100, 161],
  [0, 5, 40, 0, 1, true],
]);

describe('rounds sent for evaluation', () => {
  it('chains each visit from the previous left, and sends numbers only (no name, no n01 id)', () => {
    const { rounds, skipped } = roundsOfLeg(FIXTURE_LEG);
    expect(skipped).toEqual([]);
    expect(rounds).toEqual(fixture.rounds);
    expect(JSON.stringify(rounds)).not.toMatch(/名前|oid/u);
  });

  it('never guesses a start: after a missing visit, or without the leg start, the rest of the side is skipped', () => {
    const gap = roundsOfLeg(leg([
      [0, 1, 180, 321],
      [0, 2, 140, 181],
      [0, 4, 81, 40],
      [0, 5, 40, 0, 1, true],
    ]));
    expect(gap.rounds.map((round) => round.id)).toEqual(['0:0:1', '0:0:2']);
    expect(gap.skipped).toEqual([
      { id: '0:0:4', side: 0, round: 4, reason: 'GAP' },
      { id: '0:0:5', side: 0, round: 5, reason: 'GAP' },
    ]);

    // A missing round number (read as 0) or a repeated one breaks the chain too.
    expect(roundsOfLeg(leg([[0, 0, 180, 321], [0, 2, 140, 181]])).skipped.map((entry) => entry.reason)).toEqual(['ABOVE_RANGE', 'NO_START']);
    expect(roundsOfLeg(leg([[0, 1, 180, 321], [0, 1, 100, 221], [0, 2, 21, 200]])).rounds.map((round) => round.id)).toEqual(['0:0:1']);

    const noStart = roundsOfLeg(leg([[0, 1, 180, 321], [1, 1, 60, 41]], { start: null }));
    expect(noStart.skipped).toEqual([
      { id: '0:0:1', side: 0, round: 1, reason: 'ABOVE_RANGE' },
      { id: '0:1:1', side: 1, round: 1, reason: 'NO_START' },
    ]);
  });

  it('after a visit that does not add up, the rest of the side is unknown (a bust keeps the chain)', () => {
    const bust = roundsOfLeg(leg([[0, 1, 180, 321], [0, 2, 0, 321], [0, 3, 100, 221]]));
    expect(bust.rounds.map((round) => round.id)).toEqual(['0:0:1', '0:0:2', '0:0:3']);
    expect(bust.rounds[2]).toMatchObject({ start: 321, scored: 100, left: 221 });

    const { rounds, skipped } = roundsOfLeg(leg([
      [0, 1, 180, 321],
      [0, 2, 100, 200],
      [0, 3, 60, 140],
      [0, 4, 100, 40],
    ]));
    // R2 is sent (01 Arrangement Support says it does not add up); after it, no start is sure.
    expect(rounds.map((round) => round.id)).toEqual(['0:0:1', '0:0:2']);
    expect(skipped.map((entry) => [entry.id, entry.reason])).toEqual([
      ['0:0:3', 'AFTER_INCONSISTENT'],
      ['0:0:4', 'AFTER_INCONSISTENT'],
    ]);
  });

  it('an answer that a visit does not add up (an impossible score) hides the later visits of that side', () => {
    const { rounds } = roundsOfLeg(leg([[0, 1, 200, 301], [0, 2, 179, 122], [0, 3, 82, 40], [1, 1, 100, 401]]));
    const reviews = new Map([[rounds[1].id, { reason: 'INCONSISTENT' } as RoundReview]]);
    expect(afterInconsistent(rounds, reviews)).toEqual([{ id: '0:0:3', side: 0, round: 3, reason: 'AFTER_INCONSISTENT' }]);
  });

  it('a finish without its darts, or one that does not fit the leg, is never evaluated', () => {
    const noDarts = leg([[0, 1, 180, 321], [0, 2, 151, 170]]);
    noDarts.throws.push({ kind: '01', side: 0, round: 3, score: 170, left: 0, darts: 3, dartsMissing: true, finish: true, member: null });
    expect(roundsOfLeg(noDarts).skipped).toEqual([{ id: '0:0:3', side: 0, round: 3, reason: 'NO_DARTS' }]);

    // The loser's finish, a second finish, or a visit after the finish: the whole leg is withheld.
    const loser = roundsOfLeg(leg([[0, 1, 180, 321], [1, 1, 100, 401], [0, 2, 321, 0, 3, true]], { winner: 1 }));
    expect(loser.rounds).toEqual([]);
    expect(new Set(loser.skipped.map((entry) => entry.reason))).toEqual(new Set(['LEG_MISMATCH']));
    expect(roundsOfLeg(leg([[0, 1, 100, 40], [0, 2, 40, 0, 1, true], [0, 3, 0, 0]], { start: [140, 501] })).rounds).toEqual([]);
    // Ended without a finish (a round limit): the visits are evaluated, nothing claims a finish.
    expect(roundsOfLeg(leg([[0, 1, 180, 321], [1, 1, 100, 401]], { winner: 1 })).rounds).toHaveLength(2);
  });

  it('sends nothing for an unfinished leg or a leg decided at the bull', () => {
    expect(roundsOfLeg({ ...FIXTURE_LEG, ended: false }).rounds).toEqual([]);
    expect(roundsOfLeg({ ...FIXTURE_LEG, bull: true }).rounds).toEqual([]);
  });

  it('a corrected record is a different request', () => {
    const { rounds } = roundsOfLeg(FIXTURE_LEG);
    expect(roundsKey(rounds)).toBe(roundsKey(roundsOfLeg(FIXTURE_LEG).rounds));
    expect(roundsKey(rounds)).not.toBe(roundsKey(rounds.map((round, i) => (i === 2 ? { ...round, scored: 57, left: 124 } : round))));
  });
});

describe('the engine’s answer', () => {
  it('reads 01 Arrangement Support’s real answer for the leg', () => {
    const reviews = parseLegReview(fixture.results, fixture.rounds);
    expect(reviews).not.toBeNull();
    expect(reviews!.get('0:0:1')?.reason).toBe('OUT_OF_RANGE');
    expect(reviews!.get('0:0:4')?.start?.checkoutChance).toBe(true);
    expect(reviews!.get('0:0:5')?.outcome?.finished).toBe(true);
    // 321 → 181: three darts could have left 170 or below; said as a fact, not as a judgement.
    expect(reviews!.get('0:0:2')?.improvementJa).toMatch(/区別できません/u);
    expect(reviews!.get('0:0:2')?.alternatives.length).toBeGreaterThan(0);
  });

  it('rejects an answer that does not match the request or the schema', () => {
    expect(parseLegReview(fixture.results.slice(1), fixture.rounds)).toBeNull();
    expect(parseLegReview([...fixture.results.slice(1), fixture.results[1]], fixture.rounds)).toBeNull();
    expect(parseLegReview('x', fixture.rounds)).toBeNull();
    const [first] = fixture.results;
    expect(parseRoundReview({ ...first, status: 'great' })).toBeNull();
    expect(parseRoundReview({ ...first, start: { ...first.start, left: '121' } })).toBeNull();
    expect(parseRoundReview({ ...fixture.results[3], outcome: { ...fixture.results[3].outcome, reasons: [{ label: 1 }] } })).toBeNull();
  });

  it('rejects an answer for other numbers than were sent', () => {
    const swap = (i: number, result: unknown): unknown[] => fixture.results.map((r, j) => (j === i ? result : r));
    const third = fixture.results[3];
    expect(parseLegReview(swap(3, { ...third, start: { ...third.start, left: third.start!.left + 1 } }), fixture.rounds)).toBeNull();
    expect(parseLegReview(swap(3, { ...third, outcome: { ...third.outcome, left: third.outcome!.left + 1 } }), fixture.rounds)).toBeNull();
    expect(parseLegReview(swap(3, { ...third, outcome: { ...third.outcome, finished: true } }), fixture.rounds)).toBeNull();
    // A finish sent with left 1 is not answered by a finish with left 0.
    const sent = fixture.rounds.map((round) => (round.id === '0:0:5' ? { ...round, left: 1 } : round));
    expect(parseLegReview(fixture.results, sent)).toBeNull();
  });

  it('each status comes with its own fields', () => {
    const third = fixture.results[3];
    expect(parseRoundReview({ ...third, reason: 'OUT_OF_RANGE' })).toBeNull();
    expect(parseRoundReview({ ...third, status: 'not-evaluated', reason: 'ZERO_SCORE' })).toBeNull();
    expect(parseRoundReview({ ...third, outcome: null })).toBeNull();
  });

  it('accepts an answer without the optional tier label', () => {
    const third = fixture.results[3];
    const outcome: Record<string, unknown> = { ...third.outcome };
    delete outcome.tierJa;
    const review = parseRoundReview({ ...third, outcome });
    expect(review?.outcome?.tierJa).toBeNull();
  });
});
