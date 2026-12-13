import type { LiveThrow01, ThrowLeg } from '../matches/parse';

/**
 * The evaluation of a leg's rounds by 01 Arrangement Support (protocol v1, `evaluate-rounds`).
 *
 * Only the numbers of each visit are sent — start, scored, left, darts, finished — never a
 * name, a team or an id of n01. League Order's games are all Double Out with a separate bull,
 * so the rules are fixed. The record holds no aim, so this is an evaluation of what was left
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

/** A visit that is not sent: what it started from cannot be read from the record. */
export interface SkippedRound {
  id: string;
  side: 0 | 1;
  round: number;
  /**
   * `ABOVE_RANGE`: the start is unknown but certainly above 350 (out of range either way).
   * `AFTER_INCONSISTENT`: the previous visit does not add up, so its left is no sure start.
   */
  reason: 'NO_START' | 'GAP' | 'ABOVE_RANGE' | 'AFTER_INCONSISTENT';
}

/** 01 Arrangement Support evaluates visits from 350 or below (its SETUP range). */
const EVALUATED_UP_TO = 350;

export const roundId = (leg: number, side: 0 | 1, round: number): string => `${leg}:${side}:${round}`;

/**
 * The visits of a finished 01 leg, in order, each with the score it started from (the leg's
 * start, then the previous visit's left). After a missing visit (a gap in the round numbers), after
 * a visit that does not add up (start − scored ≠ left; a bust keeps the start with 0 scored), or
 * without the leg's start, a visit's start is unknown and it is skipped, never guessed.
 * Unfinished legs and legs decided at the bull give nothing.
 */
export function roundsOfLeg(leg: ThrowLeg): { rounds: RoundInput[]; skipped: SkippedRound[] } {
  const rounds: RoundInput[] = [];
  const skipped: SkippedRound[] = [];
  if (!leg.ended || leg.bull) return { rounds, skipped };
  for (const side of [0, 1] as const) {
    const visits = leg.throws.filter((entry): entry is LiveThrow01 => entry.kind === '01' && entry.side === side).sort((a, b) => a.round - b.round);
    let before: number | null = leg.start?.[side] ?? null;
    let unsure: SkippedRound['reason'] = 'NO_START';
    let expected = 1;
    for (const visit of visits) {
      const id = roundId(leg.index, side, visit.round);
      if (visit.round !== expected) {
        before = null;
        unsure = visit.round === 1 ? 'NO_START' : 'GAP';
      }
      expected = visit.round + 1;
      // The start is at least score + left (or left, after a bust): above 350 it needs no guess.
      if (before === null) skipped.push({ id, side, round: visit.round, reason: visit.score + visit.left > EVALUATED_UP_TO ? 'ABOVE_RANGE' : unsure });
      else {
        rounds.push({ id, start: before, scored: visit.score, left: visit.left, darts: visit.darts, finished: visit.finish });
        // 01 Arrangement Support says why this one is not evaluated; the next one has no sure start.
        if (before - visit.score !== visit.left) {
          before = null;
          unsure = 'AFTER_INCONSISTENT';
          continue;
        }
      }
      before = visit.left;
    }
  }
  return { rounds, skipped };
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
  return {
    id: value.id,
    status: value.status,
    reason: value.reason,
    noteJa: value.noteJa,
    start,
    outcome,
    alternatives: alternatives.map((a) => ({ routeText: a.routeText as string, leave: a.leave as number, tierJa: (a.tierJa as string | undefined) ?? null, tenpai: a.tenpai as boolean, gradeLabel: a.gradeLabel as string })),
    improvementJa: value.improvementJa,
  };
}

/** A review that answers this round: the same start, and the same left and finish when evaluated. */
function answers(review: RoundReview, round: RoundInput): boolean {
  if (review.start !== null && review.start.left !== round.start) return false;
  if (review.outcome !== null && (review.outcome.finished !== round.finished || review.outcome.left !== (round.finished ? 0 : round.left))) return false;
  return review.status === 'evaluated' ? review.start !== null && review.outcome !== null : review.reason !== null;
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
