import type { StandardRoute } from './standardRoutes.generated';
import { STANDARD_ROUTES, STANDARD_ROUTES_TWO_DARTS } from './standardRoutes.generated';

/**
 * Checkout routes (アガリ候補) and a simple leg / game estimate for spectators.
 *
 * Routes are the standard routes (基準ルート) of 01 Arrangement Support: the bundled table, or the
 * one the live sheet passes in (the table last fetched from its engine, `routeTable.ts`): the Excel first
 * candidates for 41–170, the approved rules for 2–40 and for two darts left at 51–70, and with
 * three darts the ranking's next route when it is graded S or A. Bogey numbers (169, 168, 166,
 * 165, 163, 162, 159) and anything above 170 have none. Shown as a reference for spectators,
 * never as advice to the player.
 */

/** A table of standard routes: with three darts, and with two darts where it differs. */
export interface RouteTableData {
  three: Readonly<Record<number, StandardRoute>>;
  two: Readonly<Record<number, StandardRoute>>;
}

export const BUNDLED_ROUTES: RouteTableData = { three: STANDARD_ROUTES, two: STANDARD_ROUTES_TWO_DARTS };

/** The standard route for `left` with `dartsInHand` darts (3 at the start of a visit), or `null`. */
export function standardRoute(left: number, dartsInHand = 3, table: RouteTableData = BUNDLED_ROUTES): StandardRoute | null {
  if (dartsInHand === 2 && table.two[left]) return table.two[left];
  const route = table.three[left] ?? null;
  return route && route.route.length <= dartsInHand ? route : null;
}

const label = (id: string): string => (id === 'SB' ? 'S-BULL' : id);

/** Display labels of the standard route (`SB` is the single bull), or `null` when none. */
export function checkoutRoute(left: number, dartsInHand = 3, table: RouteTableData = BUNDLED_ROUTES): string[] | null {
  const route = standardRoute(left, dartsInHand, table);
  return route ? route.route.map(label) : null;
}

/**
 * The checkout candidates shown on the live sheet with three darts in hand: the standard route,
 * then the ranking's next route when 01 Arrangement Support grades it S or A. Empty when none.
 */
export function checkoutCandidates(left: number, table: RouteTableData = BUNDLED_ROUTES): { route: string[]; grade: 'standard' | 'S' | 'A' }[] {
  const route = standardRoute(left, 3, table);
  if (!route) return [];
  const out: { route: string[]; grade: 'standard' | 'S' | 'A' }[] = [{ route: route.route.map(label), grade: 'standard' }];
  if (route.second) out.push({ route: route.second.route.map(label), grade: route.second.grade });
  return out;
}

// ---------------------------------------------------------------------------
// Leg estimate (参考予測) from the points left, the averages and who throws next
// ---------------------------------------------------------------------------
//
// A reference model (docs/LIVE_ESTIMATE.md). The leg chance is recalibrated on one season of
// real games and checked on another; the game chance is not checked. Its assumptions are
// fixed numbers, not a player's record: an average with little evidence is
// pulled towards 45; finishing takes about 1.6 visits from a number with a standard route and
// 2 otherwise; the spread of visits is a fixed function of their mean. It is applied only to a
// 01 leg with the points left, the next thrower and (for the game) the start score and the legs
// needed known — see `liveEstimateScope`. Never to Cricket, never with 501 assumed.

const erf = (x: number): number => {
  // Abramowitz–Stegun 7.1.26.
  const t = 1 / (1 + 0.3275911 * Math.abs(x));
  const y = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
  return x >= 0 ? y : -y;
};
const phi = (x: number): number => 0.5 * (1 + erf(x / Math.SQRT2));

/** A 3-dart average with little evidence is pulled towards 45 (a typical league average). */
export function shrunkAverage(average: number | null, darts: number): number {
  const weight = Math.min(1, darts / 60);
  return (average ?? 45) * weight + 45 * (1 - weight);
}

/** Visits still needed to finish `left`: setting up at the average, then about two visits at a double. */
function visits(left: number, average: number): { mean: number; sd: number } {
  if (left <= 0) return { mean: 0, sd: 0.01 };
  const setup = Math.max(0, (left - 40) / Math.max(15, average));
  const mean = setup + (left <= 170 && checkoutRoute(left) ? 1.6 : 2);
  return { mean, sd: 0.45 * Math.sqrt(mean) + 0.5 };
}

/**
 * Recalibration of the raw model: p' = σ(a · logit p), symmetric (left / right is arbitrary).
 * `a` was fitted (log loss) on 60 finished games of ATDO 2026 2nd and checked on 60 games of a
 * different season, ATDO 2026 3rd: Brier 0.2412 → 0.2263 there (always-50 %: 0.25). The raw
 * model is far too sure near the end of a leg — league players need more than ~1.6 visits to
 * check out. See docs/LIVE_ESTIMATE.md and `scripts/validate-live-estimate.ts`.
 */
export const LEG_CALIBRATION = 0.46;

function calibrate(p: number): number {
  const clamped = Math.min(0.99, Math.max(0.01, p));
  return 1 / (1 + Math.exp(-LEG_CALIBRATION * Math.log(clamped / (1 - clamped))));
}

/** Chance that side 0 wins the leg (recalibrated). `next` throws first from here. */
export function legChance(left: [number, number], average: [number, number], next: 0 | 1): number {
  return calibrate(rawLegChance(left, average, next));
}

/** The model before recalibration (kept for re-fitting / checking `LEG_CALIBRATION`). */
export function rawLegChance(left: [number, number], average: [number, number], next: 0 | 1): number {
  const a = visits(left[0], average[0]);
  const b = visits(left[1], average[1]);
  const sd = Math.sqrt(a.sd * a.sd + b.sd * b.sd);
  // Throwing first wins a tie in visits.
  const edge = next === 0 ? 0.5 : -0.5;
  return Math.min(0.99, Math.max(0.01, phi((b.mean - a.mean + edge) / sd)));
}

/** Chance that side 0 wins a fresh leg of `start` from the two averages (throwing first alternates). */
export function freshLegChance(average: [number, number], start = 501): number {
  return (legChance([start, start], average, 0) + legChance([start, start], average, 1)) / 2;
}

/** What the live estimate needs, and why it is withheld when something is missing. */
export type EstimateScope =
  | { leg: true; game: true }
  | { leg: true; game: false; reason: string }
  | { leg: false; game: false; reason: string };

export function liveEstimateScope(input: {
  cricket: boolean;
  left: [number, number] | null;
  thrower: 0 | 1 | null;
  startScore: number | null;
  limitLeg: number | null;
  drawMode: number | null;
  /** The game's throws are all read (the averages come from them). */
  complete: boolean;
}): EstimateScope {
  if (input.cricket) return { leg: false, game: false, reason: 'Cricket は対象外です' };
  if (!input.complete) return { leg: false, game: false, reason: 'このゲームの記録がそろっていません' };
  if (!input.left || input.thrower === null) return { leg: false, game: false, reason: 'Leg の合間です' };
  if (!input.startScore || input.startScore <= 0) return { leg: true, game: false, reason: '開始点数が不明です' };
  if (!input.limitLeg || input.limitLeg < 1) return { leg: true, game: false, reason: '勝利に必要な Leg 数が不明です' };
  if (input.drawMode === 1) return { leg: true, game: false, reason: '引き分けのある形式は対象外です' };
  return { leg: true, game: true };
}
