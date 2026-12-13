import { isRoundNumber, type LiveThrow01, type ThrowLeg } from '../matches/parse';
import type { InRule } from './matchRules';

/**
 * The evaluation of a leg's rounds by 01 Arrangement Support (protocol v1, `evaluate-rounds`).
 *
 * Only the numbers of each visit are sent — start, scored, left, darts, finished — never a
 * name, a team or an id of n01. The rules sent are Double Out with a separate bull: a leg is
 * only sent when its game is evaluated under them (`matchRules`). The record holds no aim, so this is an evaluation of what was left
 * and what came of it, never of a decision (docs/ARRANGE_INTEGRATION.md §4).
 */

export const RULES = { out: 'double', bull: 'separate' } as const;

export interface RoundInput {
  id: string;
  start: number;
  scored: number;
  left: number;
  darts: number;
  finished: boolean;
}

/** A visit that is not sent (or whose answer is not shown): its start cannot be read from the record. */
export interface SkippedRound {
  id: string;
  side: 0 | 1;
  round: number;
  /**
   * `NO_START` / `GAP`: the leg's start or an earlier visit is missing. `DUPLICATE`: rows of this
   * (or an earlier) round of the side disagree. `AFTER_INCONSISTENT`: an earlier visit does not
   * add up. `ABOVE_RANGE`: the start is unknown but certainly above 350 (out of range either way).
   * `NO_DARTS`: a finish without its number of darts. `LEG_MISMATCH`: the finish, the winner, the
   * throwing order and the end of the leg do not agree. `UNREADABLE`: a row of the leg's record
   * could not be read (a round number that is not a whole number from 0 to 999 included; 0 is then a gap). `BEFORE_START`:
   * a 0 before the side's first score, when the in rule is not known to be straight (not in yet, or no
   * score). `START_ROUND`: the side's first score then (double in: the darts before the double cannot
   * be told apart). `RULE_MISMATCH`: a first score double in cannot make, in a double-in game.
   */
  reason: 'NO_START' | 'GAP' | 'DUPLICATE' | 'ABOVE_RANGE' | 'AFTER_INCONSISTENT' | 'NO_DARTS' | 'LEG_MISMATCH' | 'UNREADABLE' | 'BEFORE_START' | 'START_ROUND' | 'RULE_MISMATCH';
}

/** 01 Arrangement Support evaluates visits from 350 or below (its SETUP range). */
const EVALUATED_UP_TO = 350;

export const roundId = (leg: number, side: 0 | 1, round: number): string => `${leg}:${side}:${round}`;

/** One round of one side: its distinct rows (identical repeats are one row; more than one = they disagree). */
interface RoundRecord {
  round: number;
  rows: LiveThrow01[];
}

const sameRow = (a: LiveThrow01, b: LiveThrow01): boolean =>
  a.score === b.score && a.left === b.left && a.darts === b.darts && a.finish === b.finish && !a.dartsMissing === !b.dartsMissing;

/** The rows of one side, grouped by round number, in round order. */
function sideRecord(all: LiveThrow01[], side: 0 | 1): RoundRecord[] {
  const byRound = new Map<number, LiveThrow01[]>();
  for (const row of all) {
    if (row.side !== side) continue;
    const rows = byRound.get(row.round) ?? [];
    if (!rows.some((held) => sameRow(held, row))) rows.push(row);
    byRound.set(row.round, rows);
  }
  return [...byRound].sort((a, b) => a[0] - b[0]).map(([round, rows]) => ({ round, rows }));
}

/**
 * Whether the record of the leg contradicts itself: the end of each side (n01's `left` and
 * `darts`) against its last visit, and a finish against the winner, the throwing order (`first`)
 * and the visits after it. An unknown winner or order is not guessed: it holds the leg.
 */
function legMismatch(leg: ThrowLeg, sides: [RoundRecord[], RoundRecord[]]): boolean {
  for (const side of [0, 1] as const) {
    const records = sides[side];
    const last = records.at(-1);
    // A side whose rows disagree is held at that round anyway; its end cannot be compared.
    if (!last || records.some((record) => record.rows.length > 1)) continue;
    if (leg.left && leg.left[side] !== last.rows[0].left) return true;
    const visits = records.map((record) => record.rows[0]);
    if (leg.dartsTotal && !visits.some((visit) => visit.dartsMissing) && leg.dartsTotal[side] !== visits.reduce((sum, visit) => sum + visit.darts, 0)) return true;
  }
  const finishes = ([0, 1] as const).flatMap((side) => sides[side].filter((record) => record.rows.some((row) => row.finish)).map((record) => ({ side, record })));
  if (finishes.length === 0) return false; // ended without a finish (a round limit): nothing claims one
  if (finishes.length > 1) return true;
  const [{ side, record }] = finishes;
  if (record.rows.length > 1 || leg.winner !== side || sides[side].at(-1) !== record) return true;
  if (leg.first !== 0 && leg.first !== 1) return true;
  // The other side threw this round before the finish (it threw first), or had not thrown it yet.
  const otherLast = sides[side === 0 ? 1 : 0].at(-1)?.round ?? 0;
  return otherLast !== (leg.first === side ? record.round - 1 : record.round);
}

const SINGLE_DART = new Set<number>([0, 25, 50]);
for (let n = 1; n <= 20; n += 1) [n, 2 * n, 3 * n].forEach((score) => SINGLE_DART.add(score));
/** What a double-in visit can score: a double (or the inner bull) first, then up to two darts. */
const DOUBLE_IN_VISIT = new Set<number>();
for (const opener of [...Array.from({ length: 20 }, (_, i) => 2 * (i + 1)), 50]) for (const a of SINGLE_DART) for (const b of SINGLE_DART) DOUBLE_IN_VISIT.add(opener + a + b);

/**
 * Whether each side's first score fits double in. Only a side whose record runs unbroken from round 1
 * to its first score is judged (after a gap, the first score is not known; that side is held anyway).
 */
function firstScoresFitDoubleIn(sides: [RoundRecord[], RoundRecord[]]): boolean {
  for (const records of sides) {
    let expected = 1;
    for (const { round, rows } of records) {
      if (round !== expected || rows.length > 1) break;
      if (rows[0].score > 0) {
        if (!DOUBLE_IN_VISIT.has(rows[0].score)) return false;
        break;
      }
      expected += 1;
    }
  }
  return true;
}

/**
 * The visits of a finished 01 leg, in order, each with the score it started from (the leg's
 * start, then the previous visit's left). The record is checked first: a row that cannot be read
 * or a finish that does not fit the leg holds the whole leg; identical repeats of a row count
 * once. A side's chain then stops at the first thing the record cannot vouch for — no start, a
 * missing round, rows of a round that disagree, a visit that does not add up (start − scored ≠
 * left; a bust keeps the start with 0 scored), a finish without its darts — and every later visit
 * of that side is skipped, never guessed. Each visit is sent or skipped once. Unfinished legs and
 * legs decided at the bull give nothing.
 *
 * In rule (`inRule`, `null` = not known): unless the game is known to be straight-in, a side's visits
 * up to its first score are not sent from 350 or below (`BEFORE_START` / `START_ROUND`); the visits after
 * it are evaluated as usual. In a double-in game, a first score double in cannot make holds the leg.
 */
export function roundsOfLeg(leg: ThrowLeg, inRule: InRule | null = null): { rounds: RoundInput[]; skipped: SkippedRound[] } {
  const rounds: RoundInput[] = [];
  const skipped: SkippedRound[] = [];
  if (!leg.ended || leg.bull) return { rounds, skipped };
  const all = leg.throws.filter((entry): entry is LiveThrow01 => entry.kind === '01');
  const sides: [RoundRecord[], RoundRecord[]] = [sideRecord(all, 0), sideRecord(all, 1)];
  // A round number no leg has (not a whole number, negative, above `MAX_ROUND`): the record cannot be read (0 is a gap).
  const badRound = all.some((row) => row.round !== 0 && !isRoundNumber(row.round));
  const held: SkippedRound['reason'] | null =
    leg.unreadableThrows || badRound ? 'UNREADABLE' : legMismatch(leg, sides) ? 'LEG_MISMATCH' : inRule === 'double' && !firstScoresFitDoubleIn(sides) ? 'RULE_MISMATCH' : null;
  for (const side of [0, 1] as const) {
    let before: number | null = leg.start?.[side] ?? null;
    let broken: SkippedRound['reason'] | null = held ?? (before === null ? 'NO_START' : null);
    let expected = 1;
    let started = inRule === 'straight';
    for (const { round, rows } of sides[side]) {
      const id = roundId(leg.index, side, round);
      const visit = rows[0];
      if (!broken && round !== expected) broken = expected === 1 ? 'NO_START' : 'GAP';
      if (!broken && rows.length > 1) broken = 'DUPLICATE';
      if (!broken && visit.finish && visit.dartsMissing) broken = 'NO_DARTS';
      expected = round + 1;
      if (broken || before === null) {
        // The start is at least score + left (or left, after a bust): above 350 it needs no guess.
        const above = rows.every((row) => row.score + row.left > EVALUATED_UP_TO);
        skipped.push({ id, side, round, reason: broken !== held && above ? 'ABOVE_RANGE' : (broken ?? 'NO_START') });
        continue;
      }
      const opening = !started;
      if (visit.score > 0) started = true;
      if (opening && before <= EVALUATED_UP_TO) {
        skipped.push({ id, side, round, reason: visit.score > 0 ? 'START_ROUND' : 'BEFORE_START' });
        if (before - visit.score !== visit.left) broken = 'AFTER_INCONSISTENT';
        before = visit.left;
        continue;
      }
      rounds.push({ id, start: before, scored: visit.score, left: visit.left, darts: visit.darts, finished: visit.finish });
      // 01 Arrangement Support says why this one is not evaluated; the next ones have no sure start.
      if (before - visit.score !== visit.left) broken = 'AFTER_INCONSISTENT';
      before = visit.left;
    }
  }
  return { rounds, skipped };
}

/**
 * After a visit 01 Arrangement Support found not to add up (an impossible score, say), the later
 * visits of that side started from a left nobody can vouch for: their answers are not shown.
 */
export function afterInconsistent(rounds: readonly RoundInput[], reviews: ReadonlyMap<string, RoundReview>): SkippedRound[] {
  const out: SkippedRound[] = [];
  const brokenSides = new Set<string>();
  for (const round of rounds) {
    const [leg, side, number] = round.id.split(':');
    const key = `${leg}:${side}`;
    if (brokenSides.has(key)) out.push({ id: round.id, side: Number(side) as 0 | 1, round: Number(number), reason: 'AFTER_INCONSISTENT' });
    else if (reviews.get(round.id)?.reason === 'INCONSISTENT') brokenSides.add(key);
  }
  return out;
}

/** A short, stable fingerprint of the rounds (two 32-bit hashes): a corrected record is a new request. */
export function roundsKey(rounds: readonly RoundInput[]): string {
  let djb = 5381;
  let fnv = 0x811c9dc5;
  for (const char of JSON.stringify(rounds)) {
    const code = char.charCodeAt(0);
    djb = ((djb * 33) ^ code) >>> 0;
    fnv = Math.imul(fnv ^ code, 0x01000193) >>> 0;
  }
  return `${rounds.length}-${djb.toString(36)}-${fnv.toString(36)}`;
}

// --------------------------------------------------------------------------- the answer

export interface Recommendation {
  kind: 'checkout' | 'setup' | 'next-visit';
  routeText: string;
  leave: number | null;
  gradeLabel: string;
}

export interface RoundReview {
  id: string;
  status: 'evaluated' | 'not-evaluated';
  reason: string | null;
  noteJa: string | null;
  start: { left: number; phase: 'checkout' | 'bogey' | 'setup' | 'above-range'; checkoutChance: boolean; recommended: Recommendation | null } | null;
  outcome: {
    finished: boolean;
    left: number;
    tenpai: boolean | null;
    bogey: boolean;
    tierJa: string | null;
    profileJa: string | null;
    standardRoute: string | null;
    reasons: { label: string; summary: string; polarity: 'positive' | 'negative' | 'neutral' }[];
  } | null;
  /** `tierJa` is `null` when the engine sends none (an optional label in protocol v1). */
  alternatives: { routeText: string; leave: number; tierJa: string | null; tenpai: boolean; gradeLabel: string }[];
  improvementJa: string | null;
}

type Rec = Record<string, unknown>;
const isRec = (value: unknown): value is Rec => typeof value === 'object' && value !== null && !Array.isArray(value);
const str = (value: unknown): value is string => typeof value === 'string';
const strOrNull = (value: unknown): value is string | null => value === null || typeof value === 'string';
const int = (value: unknown): value is number => Number.isInteger(value);
const PHASES = new Set(['checkout', 'bogey', 'setup', 'above-range']);
const KINDS = new Set(['checkout', 'setup', 'next-visit']);
const POLARITIES = new Set(['positive', 'negative', 'neutral']);

function recommendation(value: unknown): Recommendation | null | undefined {
  if (value === null) return null;
  if (!isRec(value) || !KINDS.has(value.kind as string) || !str(value.routeText) || !(value.leave === null || int(value.leave)) || !str(value.gradeLabel)) return undefined;
  return { kind: value.kind as Recommendation['kind'], routeText: value.routeText, leave: value.leave as number | null, gradeLabel: value.gradeLabel };
}

/** One round of the engine's answer, field by field; `null` when anything is off. */
export function parseRoundReview(value: unknown): RoundReview | null {
  if (!isRec(value) || !str(value.id) || (value.status !== 'evaluated' && value.status !== 'not-evaluated') || !strOrNull(value.reason) || !strOrNull(value.noteJa) || !strOrNull(value.improvementJa)) return null;
  let start: RoundReview['start'] = null;
  if (value.start !== null) {
    const s = value.start;
    const recommended = isRec(s) ? recommendation(s.recommended) : undefined;
    if (!isRec(s) || !int(s.left) || !PHASES.has(s.phase as string) || typeof s.checkoutChance !== 'boolean' || recommended === undefined) return null;
    start = { left: s.left, phase: s.phase as NonNullable<RoundReview['start']>['phase'], checkoutChance: s.checkoutChance, recommended };
  }
  let outcome: RoundReview['outcome'] = null;
  if (value.outcome !== null) {
    const o = value.outcome;
    if (!isRec(o) || typeof o.finished !== 'boolean' || !int(o.left) || !(o.tenpai === null || typeof o.tenpai === 'boolean') || typeof o.bogey !== 'boolean') return null;
    if (!(o.tierJa === undefined || strOrNull(o.tierJa)) || !strOrNull(o.profileJa) || !strOrNull(o.standardRoute) || !Array.isArray(o.reasons)) return null;
    const reasons = o.reasons.filter((r): r is Rec => isRec(r) && str(r.label) && str(r.summary) && POLARITIES.has(r.polarity as string));
    if (reasons.length !== o.reasons.length) return null;
    outcome = {
      finished: o.finished,
      left: o.left,
      tenpai: o.tenpai as boolean | null,
      bogey: o.bogey,
      tierJa: (o.tierJa as string | null | undefined) ?? null,
      profileJa: o.profileJa,
      standardRoute: o.standardRoute,
      reasons: reasons.map((r) => ({ label: r.label as string, summary: r.summary as string, polarity: r.polarity as 'positive' | 'negative' | 'neutral' })),
    };
  }
  if (!Array.isArray(value.alternatives)) return null;
  const alternatives = value.alternatives.filter((a): a is Rec => isRec(a) && str(a.routeText) && int(a.leave) && (a.tierJa === undefined || str(a.tierJa)) && typeof a.tenpai === 'boolean' && str(a.gradeLabel));
  if (alternatives.length !== value.alternatives.length) return null;
  // Each status with its own fields: evaluated = a start and an outcome, no reason; not evaluated =
  // a reason, no outcome, nothing to compare.
  const fits =
    value.status === 'evaluated'
      ? value.reason === null && start !== null && outcome !== null
      : value.reason !== null && outcome === null && alternatives.length === 0 && value.improvementJa === null;
  if (!fits) return null;
  const review: RoundReview = {
    id: value.id,
    status: value.status,
    reason: value.reason,
    noteJa: value.noteJa,
    start,
    outcome,
    alternatives: alternatives.map((a) => ({ routeText: a.routeText as string, leave: a.leave as number, tierJa: (a.tierJa as string | undefined) ?? null, tenpai: a.tenpai as boolean, gradeLabel: a.gradeLabel as string })),
    improvementJa: value.improvementJa,
  };
  return keepsContract(review) ? review : null;
}

/** Rules of the game (Double Out): no visit leaves 1, and the lowest finish is 2. */
const MIN_LEFT = 2;
const MAX_ALTERNATIVES = 3;

/**
 * Whether the answer keeps the contract of protocol v1 between its own fields
 * (01 Arrangement Support docs/INTEGRATION.md "応答の不変条件", checked there by a contract test).
 * These are checks of the answer's form, not tactics: League Order never works out a route.
 */
function keepsContract(review: RoundReview): boolean {
  const { start, outcome, alternatives } = review;
  if (start) {
    const { phase, recommended } = start;
    if ((phase === 'checkout') !== start.checkoutChance) return false;
    if ((phase === 'above-range') !== start.left > EVALUATED_UP_TO) return false;
    if (phase === 'above-range' ? recommended !== null || review.reason !== 'OUT_OF_RANGE' : review.reason === 'OUT_OF_RANGE') return false;
    if (recommended) {
      if ((recommended.kind === 'checkout') !== (phase === 'checkout')) return false;
      if (recommended.kind === 'checkout' ? recommended.leave !== null : recommended.leave === null || recommended.leave < MIN_LEFT || recommended.leave >= start.left) return false;
    }
    if (phase === 'checkout' && (alternatives.length > 0 || review.improvementJa !== null)) return false;
    if (start.left < MIN_LEFT) return false;
  } else if (review.status === 'evaluated' || review.reason === 'OUT_OF_RANGE' || review.reason === 'ZERO_SCORE') return false;
  if (review.reason === 'INCONSISTENT' && start !== null) return false;
  if (alternatives.length > MAX_ALTERNATIVES || new Set(alternatives.map((a) => a.leave)).size !== alternatives.length) return false;
  if (alternatives.some((a) => a.leave < MIN_LEFT || (start !== null && a.leave >= start.left))) return false;
  if (outcome) {
    if (outcome.finished) {
      const quiet = outcome.tenpai === null && !outcome.bogey && outcome.tierJa === null && outcome.profileJa === null && outcome.standardRoute === null && outcome.reasons.length === 0;
      if (outcome.left !== 0 || !quiet || alternatives.length > 0 || review.improvementJa !== null || start?.phase !== 'checkout') return false;
    } else if (outcome.left < MIN_LEFT || outcome.tenpai === null || (outcome.tenpai && (outcome.bogey || review.improvementJa !== null))) return false;
  }
  return true;
}

/**
 * A review that answers this round: the same start, the same left and finish when evaluated,
 * and a reason that fits the numbers sent (no score only for a visit that scored nothing).
 */
function answers(review: RoundReview, round: RoundInput): boolean {
  if (review.start !== null && review.start.left !== round.start) return false;
  if (review.reason === 'ZERO_SCORE' && (round.scored !== 0 || round.finished)) return false;
  if (review.status === 'evaluated' && round.scored === 0 && !round.finished) return false;
  return review.outcome === null || (review.outcome.finished === round.finished && review.outcome.left === round.left);
}

/** The whole answer: one review per round sent, in any order; `null` when it does not match. */
export function parseLegReview(results: unknown, rounds: readonly RoundInput[]): Map<string, RoundReview> | null {
  if (!Array.isArray(results) || results.length !== rounds.length) return null;
  const byId = new Map<string, RoundReview>();
  for (const result of results) {
    const review = parseRoundReview(result);
    if (!review || byId.has(review.id)) return null;
    byId.set(review.id, review);
  }
  return rounds.every((round) => {
    const review = byId.get(round.id);
    return review !== undefined && answers(review, round);
  })
    ? byId
    : null;
}
