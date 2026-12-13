import { describe, expect, it } from 'vitest';
import type { ThrowLeg } from '../matches/parse';
import fixture from './legReview.fixture.json';
import { parseThrowLeg } from '../matches/parse';
import { afterInconsistent, parseLegReview, parseRoundReview, roundsKey, roundsOfLeg, type RoundInput, type RoundReview, type SkippedRound } from './review';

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
      [1, 1, 100, 401],
      [1, 2, 100, 301],
      [1, 3, 100, 201],
      [1, 4, 100, 101],
    ]));
    expect(gap.rounds.filter((round) => round.id.startsWith('0:1:'))).toHaveLength(4);
    expect(gap.rounds.filter((round) => round.id.startsWith('0:0:')).map((round) => round.id)).toEqual(['0:0:1', '0:0:2']);
    expect(gap.skipped).toEqual([
      { id: '0:0:4', side: 0, round: 4, reason: 'GAP' },
      { id: '0:0:5', side: 0, round: 5, reason: 'GAP' },
    ]);

    // A missing round number (read as 0) or a repeated one breaks the chain too.
    expect(roundsOfLeg(leg([[0, 0, 180, 321], [0, 2, 140, 181]])).skipped.map((entry) => entry.reason)).toEqual(['ABOVE_RANGE', 'NO_START']);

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
    const noDarts = leg([[0, 1, 180, 321], [0, 2, 151, 170], [1, 1, 100, 401], [1, 2, 100, 301]]);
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

/** Each visit of the record is answered once: sent or skipped, never both, never twice. */
function eachOnce({ rounds, skipped }: { rounds: RoundInput[]; skipped: SkippedRound[] }): boolean {
  const ids = [...rounds.map((round) => round.id), ...skipped.map((entry) => entry.id)];
  return new Set(ids).size === ids.length;
}

describe('the leg record is checked before anything is sent', () => {
  it('a repeated identical row is one visit; both players’ same round number is not a repeat', () => {
    const doubled = leg([[0, 1, 180, 321], [0, 1, 180, 321], [1, 1, 100, 401], [0, 2, 140, 181], [1, 2, 60, 341]], { winner: -1 });
    const result = roundsOfLeg(doubled);
    expect(result.rounds.map((round) => round.id)).toEqual(['0:0:1', '0:0:2', '0:1:1', '0:1:2']);
    expect(result.skipped).toEqual([]);
    expect(eachOnce(result)).toBe(true);
  });

  it('rows of the same round that disagree are neither picked nor merged: that round and the rest of the side are held', () => {
    const result = roundsOfLeg(leg([[0, 1, 180, 321], [1, 1, 100, 401], [0, 2, 140, 181], [0, 2, 100, 221], [0, 3, 21, 160], [1, 2, 60, 341]], { winner: -1 }));
    expect(result.rounds.map((round) => round.id)).toEqual(['0:0:1', '0:1:1', '0:1:2']);
    expect(result.skipped).toEqual([
      { id: '0:0:2', side: 0, round: 2, reason: 'DUPLICATE' },
      { id: '0:0:3', side: 0, round: 3, reason: 'DUPLICATE' },
    ]);
    expect(eachOnce(result)).toBe(true);
    // A disagreement on the finishing visit leaves the leg's end unknown: nothing is evaluated.
    const finish = roundsOfLeg(leg([[0, 1, 180, 321], [1, 1, 100, 401], [0, 2, 321, 0, 3, true], [0, 2, 100, 221]]));
    expect(finish.rounds).toEqual([]);
    expect(new Set(finish.skipped.map((entry) => entry.reason))).toEqual(new Set(['LEG_MISMATCH']));
  });

  it('a row of the record that cannot be read holds the whole leg', () => {
    const raw = {
      leg: 0, first: 0, end: 1, winner: 0, start: [501, 501],
      throws: [{ p: 0, r: 1, score: 180, left: 321, darts: 3 }, { p: 1, r: 1, left: 401, darts: 3 }, { p: 0, r: 2, score: 140, left: 181, darts: 3 }],
    };
    const parsed = parseThrowLeg(raw, false)!;
    expect(parsed.unreadableThrows).toBe(1);
    const result = roundsOfLeg(parsed);
    expect(result.rounds).toEqual([]);
    expect(new Set(result.skipped.map((entry) => entry.reason))).toEqual(new Set(['UNREADABLE']));
    expect(parseThrowLeg({ ...raw, throws: raw.throws.slice(0, 1) }, false)!.unreadableThrows).toBeUndefined();
  });

  it('a finish is checked against the winner, the throwing order and the end of the leg', () => {
    const held = (extra: Partial<ThrowLeg>, visits: [0 | 1, number, number, number, number?, boolean?][] = [[0, 1, 180, 321], [1, 1, 100, 401], [0, 2, 321, 0, 3, true]]): boolean => {
      const result = roundsOfLeg(leg(visits, extra));
      return result.rounds.length === 0 && result.skipped.every((entry) => entry.reason === 'LEG_MISMATCH');
    };
    expect(held({})).toBe(false); // the first thrower finishes in R2 before the other's R2
    expect(held({ winner: -1 })).toBe(true); // a draw with a finish
    expect(held({ winner: null })).toBe(true); // no winner to check against
    expect(held({ first: 1 })).toBe(true); // the other threw first, so its R2 is missing
    expect(held({ first: null })).toBe(true); // the order is unknown: not guessed
    // The first thrower finishes, then the other throws the same round.
    expect(held({}, [[0, 1, 180, 321], [1, 1, 100, 401], [0, 2, 321, 0, 3, true], [1, 2, 60, 341]])).toBe(true);
    // The second thrower finishes after the first's visit of that round.
    expect(held({ winner: 1 }, [[0, 1, 180, 321], [1, 1, 180, 321], [0, 2, 60, 261], [1, 2, 321, 0, 3, true]])).toBe(false);
    // The end of the leg (n01's left and darts per side) agrees with the last visits, or the leg is held.
    expect(held({ left: [0, 401], dartsTotal: [6, 3] })).toBe(false);
    expect(held({ left: [0, 301] })).toBe(true);
    expect(held({ dartsTotal: [5, 3] })).toBe(true);
    // Without a finish (a round limit), the end is still checked.
    expect(held({ winner: 1, left: [321, 401] }, [[0, 1, 180, 321], [1, 1, 100, 401]])).toBe(false);
    expect(held({ winner: 1, left: [321, 301] }, [[0, 1, 180, 321], [1, 1, 100, 401]])).toBe(true);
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

  it('rejects an answer that contradicts itself or the visit it answers (the contract of protocol v1)', () => {
    type Result = (typeof fixture.results)[number];
    const byId = (id: string): Result => fixture.results.find((result) => result.id === id)!;
    const rejected = (id: string, change: (result: Result) => unknown): boolean =>
      parseLegReview(fixture.results.map((result) => (result.id === id ? change(structuredClone(result)) : result)), fixture.rounds) === null;
    expect(parseLegReview(fixture.results, fixture.rounds)).not.toBeNull();
    const setup = '0:0:3'; // 181 → 121, evaluated in the SETUP range
    const checkout = '0:0:4'; // 121 → 40
    const finish = '0:0:5'; // 40 → 0
    const above = '0:0:1'; // 501: out of range
    expect(byId(setup).alternatives.length).toBeGreaterThan(0);
    const cases: [string, string, (result: Result) => unknown][] = [
      ['a finish with a tenpai', finish, (r) => ({ ...r, outcome: { ...r.outcome, tenpai: true } })],
      ['a finish with a tier', finish, (r) => ({ ...r, outcome: { ...r.outcome, tierJa: 'テンパイ' } })],
      ['a finish with other leaves', finish, (r) => ({ ...r, alternatives: byId(setup).alternatives })],
      ['tenpai and bogey at once', setup, (r) => ({ ...r, outcome: { ...r.outcome, bogey: true } })],
      ['no tenpai answer without a finish', setup, (r) => ({ ...r, outcome: { ...r.outcome, tenpai: null } })],
      ['a note on a tenpai', setup, (r) => ({ ...r, improvementJa: '届きました' })],
      ['four other leaves', setup, (r) => ({ ...r, alternatives: [...r.alternatives, ...r.alternatives].slice(0, 4).map((a, i) => ({ ...a, leave: 40 + i })) })],
      ['the same leave twice', setup, (r) => ({ ...r, alternatives: [r.alternatives[0], r.alternatives[0]] })],
      ['a leave of 1', setup, (r) => ({ ...r, alternatives: [{ ...r.alternatives[0], leave: 1 }] })],
      ['a leave not below the start', setup, (r) => ({ ...r, alternatives: [{ ...r.alternatives[0], leave: 181 }] })],
      ['a checkout route that leaves points', checkout, (r) => ({ ...r, start: { ...r.start, recommended: { ...r.start!.recommended, leave: 20 } } })],
      ['a setup route without a leave', setup, (r) => ({ ...r, start: { ...r.start, recommended: { ...r.start!.recommended, leave: null } } })],
      ['a setup route leaving more than the start', setup, (r) => ({ ...r, start: { ...r.start, recommended: { ...r.start!.recommended, leave: 200 } } })],
      ['a checkout route outside the checkout phase', setup, (r) => ({ ...r, start: { ...r.start, recommended: { ...r.start!.recommended, kind: 'checkout', leave: null } } })],
      ['a checkout phase without the chance', checkout, (r) => ({ ...r, start: { ...r.start, checkoutChance: false } })],
      ['other leaves in the checkout phase', checkout, (r) => ({ ...r, alternatives: byId(setup).alternatives.map((a) => ({ ...a, leave: 40 })).slice(0, 1) })],
      ['a SETUP start above 350', setup, (r) => ({ ...r, start: { ...r.start, phase: 'above-range' } })],
      ['out of range at a start of 350 or below', setup, (r) => ({ ...r, status: 'not-evaluated', reason: 'OUT_OF_RANGE', outcome: null, alternatives: [], improvementJa: null })],
      ['no score for a visit that scored', setup, (r) => ({ ...r, status: 'not-evaluated', reason: 'ZERO_SCORE', outcome: null, alternatives: [], improvementJa: null })],
      ['an inconsistent visit with a start', setup, (r) => ({ ...r, status: 'not-evaluated', reason: 'INCONSISTENT', outcome: null, alternatives: [], improvementJa: null })],
      ['an evaluation above 350', above, (r) => ({ ...r, status: 'evaluated', reason: null, outcome: byId(setup).outcome })],
    ];
    expect(cases.filter(([, id, change]) => !rejected(id, change)).map(([name]) => name)).toEqual([]);
  });

  it('accepts an answer without the optional tier label', () => {
    const third = fixture.results[3];
    const outcome: Record<string, unknown> = { ...third.outcome };
    delete outcome.tierJa;
    const review = parseRoundReview({ ...third, outcome });
    expect(review?.outcome?.tierJa).toBeNull();
  });
});

describe('the in rule (§4: double in is a start condition, apart from the out rule)', () => {
  // A 301 leg: every visit is in range, so the rounds up to each side's first score matter.
  const from301 = (first0: number, first1: number): ThrowLeg =>
    leg(
      [
        [0, 1, 0, 301],
        [1, 1, first1, 301 - first1],
        [0, 2, first0, 301 - first0],
        [1, 2, 60, 241 - first1],
        [0, 3, 100, 201 - first0],
      ],
      { start: [301, 301], ended: true, winner: null },
    );
  const reasons = (result: ReturnType<typeof roundsOfLeg>): string[] => result.skipped.map((entry) => `${entry.id}:${entry.reason}`);

  it('straight in (confirmed): every visit is evaluated as usual', () => {
    const result = roundsOfLeg(from301(60, 45), 'straight');
    expect(result.rounds.map((round) => round.id)).toEqual(['0:0:1', '0:0:2', '0:0:3', '0:1:1', '0:1:2']);
    expect(result.skipped).toEqual([]);
  });

  it('in rule unknown or double: the visits up to the first score are not sent, the visits after it are', () => {
    for (const inRule of [null, 'double'] as const) {
      const result = roundsOfLeg(from301(60, 45), inRule);
      expect(reasons(result)).toEqual(['0:0:1:BEFORE_START', '0:0:2:START_ROUND', '0:1:1:START_ROUND']);
      expect(result.rounds.map((round) => [round.id, round.start])).toEqual([
        ['0:0:3', 241],
        ['0:1:2', 256],
      ]);
    }
  });

  it('a first visit from above 350 is out of range anyway: it is sent, and the rest as usual', () => {
    const result = roundsOfLeg(leg([[0, 1, 140, 361], [0, 2, 60, 301]], { winner: null }), null);
    expect(result.rounds.map((round) => round.id)).toEqual(['0:0:1', '0:0:2']);
    expect(result.skipped).toEqual([]);
  });

  it('double in: a first score no double-in visit can make (180) holds the leg; 140 or 170 does not', () => {
    const held = roundsOfLeg(leg([[0, 1, 180, 321], [1, 1, 60, 441]], { winner: null }), 'double');
    expect(held.rounds).toEqual([]);
    expect(held.skipped.every((entry) => entry.reason === 'RULE_MISMATCH')).toBe(true);
    for (const score of [140, 170]) expect(roundsOfLeg(leg([[0, 1, score, 501 - score], [1, 1, 60, 441]], { winner: null }), 'double').skipped).toEqual([]);
    // Unknown in rule: never judged against double in.
    expect(roundsOfLeg(leg([[0, 1, 180, 321], [1, 1, 60, 441]], { winner: null }), null).skipped).toEqual([]);
  });

  it('double in after a missing round: the first score is not known, so it is not judged against double in', () => {
    const result = roundsOfLeg(leg([[0, 2, 180, 181], [1, 1, 60, 441]], { winner: null }), 'double');
    expect(reasons(result)).toEqual(['0:0:2:ABOVE_RANGE']); // held from the missing round (above 350: out of range)
  });
});

describe('round numbers that are not whole numbers from 0 to 999 (中1)', () => {
  it('hold the leg as unreadable, without work in proportion to the number', () => {
    for (const round of [1000, 1e15, Number.MAX_VALUE, -1, 2.5, 2 ** 53, Number.NaN, Number.POSITIVE_INFINITY]) {
      const started = performance.now();
      const result = roundsOfLeg(leg([[0, 1, 100, 401], [0, round, 60, 341], [1, 1, 60, 441]], { winner: null }), 'double');
      expect(performance.now() - started).toBeLessThan(200);
      expect(result.rounds).toEqual([]);
      expect(result.skipped.every((entry) => entry.reason === 'UNREADABLE')).toBe(true);
    }
  });
});
