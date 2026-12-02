/**
 * Core domain types for the Darts League Order Optimizer.
 *
 * This module is intentionally free of any React / DOM / IndexedDB dependency so
 * that the domain and the optimizer stay pure and testable in isolation
 * (see docs/DESIGN.md §12).
 */

import type {
  N01FormatSource,
  N01GameMeta,
  N01PlayerBinding,
  N01TeamBinding,
  PprSource,
} from './n01/types';
import type { OpponentContext } from './prediction/opponentContext';
import type { MatchPrediction } from './prediction/predictOrder';
import type { ConfidenceLevel } from './prediction/confidence';
import type { StrengthBasis } from './n01/historyStrength';
import type { RoleSource, RoleStrengthContext } from './prediction/roleStrength';
import type { OrderFallback, ThrowOrderModelVersion } from './prediction/throwOrder';

export type TeamId = string;
export type PlayerId = string;
export type GameId = string;
export type FormatId = string;
export type OrderId = string;
export type PairId = string;

/**
 * A darts Rating.
 *
 * `null` means **Unknown** — the value was never entered. It is NEVER equivalent
 * to `0`; see `resolveRatings()` in `domain/players/rating.ts` for how Unknown is
 * handled during scoring (design record D-06).
 */
export type Rating = number | null;

/**
 * A PPR (points per round) average.
 *
 * Like {@link Rating}, `null` means **Unknown** and is never read as `0`. The
 * theoretical maximum is 180 (three treble-20s every round).
 */
export type Ppr = number | null;

/** Inclusive bounds accepted for a PPR average. */
export const PPR_MIN = 0;
export const PPR_MAX = 180;

/**
 * Which kind of darts a league is played in.
 *
 * Stored on the format, not the team: one team can enter a soft league and a steel
 * league at the same time. `UNSPECIFIED` is what every format created before the field
 * existed reads back as — it is never guessed from the format's name.
 */
export const DARTS_DISCIPLINES = ['SOFT', 'STEEL', 'UNSPECIFIED'] as const;

export type DartsDiscipline = (typeof DARTS_DISCIPLINES)[number];

export const DARTS_DISCIPLINE_LABELS: Record<DartsDiscipline, string> = {
  SOFT: 'Soft Darts',
  STEEL: 'Steel Darts',
  UNSPECIFIED: '未設定',
};

/** Short badge text (`SOFT` / `STEEL` / `未設定`). */
export const DARTS_DISCIPLINE_TAGS: Record<DartsDiscipline, string> = {
  SOFT: 'SOFT',
  STEEL: 'STEEL',
  UNSPECIFIED: '未設定',
};

/** Reads a stored value back as a discipline; anything unknown is `UNSPECIFIED`. */
export function asDiscipline(value: unknown): DartsDiscipline {
  return value === 'SOFT' || value === 'STEEL' ? value : 'UNSPECIFIED';
}

/** Game aptitude on a 1..5 scale. `undefined` means "not specified" (neutral), not 0. */
export type SkillLevel = 1 | 2 | 3 | 4 | 5;

export const GAME_KINDS = [
  'G501',
  'CRICKET',
  'SINGLES',
  'DOUBLES',
  'TRIOS',
  'GALLON',
  'TEAM',
  'CUSTOM',
] as const;

export type GameKind = (typeof GAME_KINDS)[number];

export const GAME_KIND_LABELS: Record<GameKind, string> = {
  G501: '501',
  CRICKET: 'Cricket',
  SINGLES: 'Singles',
  DOUBLES: 'Doubles',
  TRIOS: 'Trios',
  GALLON: 'Gallon',
  TEAM: 'Team Game',
  CUSTOM: 'Custom',
};

/**
 * Labels for the kind toggles in the format editor.
 *
 * The 01 game is shown as `01` there (the family name, which covers 301 / 501 / 701),
 * while the stored identifier stays `G501` so saved data and game names are untouched.
 */
export const FORMAT_KIND_CHIP_LABELS: Record<GameKind, string> = {
  ...GAME_KIND_LABELS,
  G501: '01',
};

/**
 * Kinds that describe how many players share a game — the "role" a player fills.
 * `G501` / `CRICKET` describe the game played, not the role, and are never one.
 */
export const STRUCTURAL_KINDS = ['SINGLES', 'DOUBLES', 'TRIOS', 'GALLON', 'TEAM'] as const;

export type StructuralKind = (typeof STRUCTURAL_KINDS)[number];

/** Kinds for which a per-player aptitude can be stored and scored. */
export const SKILL_KINDS: readonly GameKind[] = [
  'G501',
  'CRICKET',
  'SINGLES',
  'DOUBLES',
  'TRIOS',
];

export type PlayerSkills = Partial<Record<GameKind, SkillLevel>>;

export interface Player {
  id: PlayerId;
  teamId: TeamId;
  name: string;
  /** `null` = Unknown rating. */
  rating: Rating;
  /**
   * PPR average. `null` = Unknown. Players stored before the field existed are read
   * back with `null` (see `domain/normalise.ts`); scoring also treats a missing value
   * as `null`, never as `0`.
   */
  ppr: Ppr;
  skills: PlayerSkills;
  note?: string;
  /** Season-cumulative appearance count. */
  seasonAppearances: number;
  /** Season-cumulative appearance count broken down by game kind. */
  seasonAppearancesByKind: Partial<Record<GameKind, number>>;
  archived: boolean;
  createdAt: number;
  /**
   * Where the roster entry comes from on n01 (docs/N01_MASTER_DESIGN.md §2). Absent on
   * players created by hand. A sync rewrites only this record and the name — never the
   * Rating, aptitudes, notes or season counts.
   */
  n01?: N01PlayerBinding;
  /**
   * Which PPR the optimizer uses. Absent means the default: `n01` for a linked player,
   * `manual` otherwise (see `domain/n01/effectivePpr.ts`).
   */
  pprSource?: PprSource;
  /**
   * True for a helper who plays in one order only (今回限りの助っ人). Such a player exists
   * in that order's `players` and its saved versions — never in the team roster, the next
   * order's candidates or the season totals.
   */
  guest?: boolean;
}

export interface Team {
  id: TeamId;
  name: string;
  /** League this team plays in. Used on shared orders; purely descriptive. */
  leagueName?: string;
  note?: string;
  /**
   * True for the bundled sample team, so the UI can label it as demo data and nobody
   * mistakes it for a real roster. Absent on every team a captain creates.
   */
  demo?: boolean;
  createdAt: number;
  /** Present when the team is linked to an n01 league team. */
  n01?: N01TeamBinding;
}

/**
 * Context about the match itself: who it is against, when, and in which league.
 *
 * This is deliberately NOT part of `OrderInput`. It has no effect on constraints,
 * scoring or search — it only appears on the shared image and text — so keeping it out
 * of the optimizer's input leaves the engine's behaviour untouched.
 */
export interface MatchInfo {
  /** Empty string when unset. */
  leagueName: string;
  teamName: string;
  opponentName: string;
  /** `YYYY-MM-DD`, or an empty string when unset. */
  matchDate: string;
}

export function createMatchInfo(teamName = '', leagueName = ''): MatchInfo {
  return { leagueName, teamName, opponentName: '', matchDate: '' };
}

/** One game (one row of the order sheet) inside a league format. */
export interface GameSlotDef {
  id: GameId;
  /** 1-based display order. Also defines adjacency for consecutive-appearance rules. */
  order: number;
  name: string;
  /**
   * One or more kinds. A "Doubles 501" game carries `['DOUBLES', 'G501']` so that
   * both aptitudes are scored and either kind can be used in an exclusion rule.
   */
  kinds: GameKind[];
  /** Required number of players for this game. */
  playerCount: number;
  /** What n01 says about the game, on formats managed by n01. */
  n01?: N01GameMeta;
}

export interface LeagueFormat {
  id: FormatId;
  /** `null` = shared across all teams. */
  teamId: TeamId | null;
  name: string;
  note?: string;
  /**
   * Soft or steel. Formats stored before the field existed are read back as
   * `UNSPECIFIED` (see `domain/normalise.ts`); it is never guessed.
   */
  discipline: DartsDiscipline;
  games: GameSlotDef[];
  createdAt: number;
  /**
   * Set on formats that n01 manages: they are rewritten by each sync and are read-only
   * in the editor ("copy to a manual format" makes an editable one).
   */
  source?: N01FormatSource;
  /** League rules (manual formats only). Absent = none; formats stored before it have none. */
  leagueRules?: LeagueRules;
}

/**
 * Competition kinds a league rule can cap (競技区分). They describe what is played, never how
 * many play — that is the structural kind (人数区分), a separate axis.
 */
export const RULE_PLAY_KINDS = ['G501', 'CRICKET', 'CUSTOM'] as const;

export type RulePlayKind = (typeof RULE_PLAY_KINDS)[number];

/**
 * Optional league rules of a manual format (リーグ規則). Every rule is a hard condition, and
 * only the ones written here exist: an absent key is "no rule", never 0. See
 * `domain/orders/leagueRules.ts` for how each one is counted.
 */
export interface LeagueRules {
  /** Games one player may play in each player-count category (Singles, Doubles …). */
  maxPerStructure?: Partial<Record<StructuralKind, number>>;
  /** Games one player may play in each competition kind (01, Cricket …). */
  maxPerPlayKind?: Partial<Record<RulePlayKind, number>>;
  /** Doubles games the same two players may play together (A/B and B/A are one pair). */
  maxSameDoublesPair?: number;
  /** Distinct helpers (league status HELPER) fielded in one order. */
  maxHelpers?: number;
  /**
   * Where each cap comes from, keyed like the editor (`structure:SINGLES`, `pair` …). Absent on
   * rules made before it existed and on rules typed in the format editor, which read as
   * `format`. Never changes what is counted, only how the rule is labelled.
   */
  origins?: Partial<Record<string, LeagueRuleOrigin>>;
  /** The catalog entry (`domain/orders/ruleCatalog.ts`) the league caps came from. */
  catalogId?: string;
}

/**
 * - `official`: the league's published regulations (catalog, basis official).
 * - `requirement`: a rule the League Order owner stated for the league (catalog, basis requirement).
 * - `format`: written in the format editor.
 * - `answer`: the captain's answer to "may one player play this twice?".
 */
export const LEAGUE_RULE_ORIGINS = ['official', 'requirement', 'format', 'answer'] as const;

export type LeagueRuleOrigin = (typeof LEAGUE_RULE_ORIGINS)[number];

/** The captain's answers for one scope (`n01:<lgid>` or `format:<id>`): cap per player-count kind. */
export interface RuleAnswerSet {
  caps: Partial<Record<StructuralKind, number>>;
  updatedAt: number;
}

/**
 * A player's standing under the league rules for one order (大会資格). Kept on the order's
 * participant row, independent of `Player.guest`, which only says where the player is stored.
 */
export const LEAGUE_STATUSES = ['REGULAR', 'HELPER'] as const;

export type LeagueStatus = (typeof LEAGUE_STATUSES)[number];

export const LEAGUE_STATUS_LABELS: Record<LeagueStatus, string> = {
  REGULAR: '正規登録',
  HELPER: '助っ人',
};

export function formatDiscipline(format: Pick<LeagueFormat, 'discipline'> | null | undefined): DartsDiscipline {
  return asDiscipline(format?.discipline);
}

export const PAIR_AFFINITIES = [
  'VERY_GOOD',
  'GOOD',
  'NEUTRAL',
  'DISCOURAGED',
  'FORBIDDEN',
] as const;

export type PairAffinity = (typeof PAIR_AFFINITIES)[number];

export const PAIR_AFFINITY_LABELS: Record<PairAffinity, string> = {
  VERY_GOOD: '非常に良い',
  GOOD: '良い',
  NEUTRAL: '普通',
  DISCOURAGED: '非推奨',
  FORBIDDEN: '禁止',
};

/** Soft score contribution per affinity. FORBIDDEN is a hard constraint, not a score. */
export const PAIR_AFFINITY_VALUES: Record<Exclude<PairAffinity, 'FORBIDDEN'>, number> = {
  VERY_GOOD: 1,
  GOOD: 0.75,
  NEUTRAL: 0.5,
  DISCOURAGED: 0.15,
};

export interface PairSetting {
  id: PairId;
  teamId: TeamId;
  /** Canonically ordered so that `a < b` lexicographically. */
  a: PlayerId;
  b: PlayerId;
  affinity: PairAffinity;
  /** How many times this pair has already played together (drives the "new pair" preset). */
  pastTogetherCount: number;
}

// ---------------------------------------------------------------------------
// Order input
// ---------------------------------------------------------------------------

/** Inclusive range of game display orders in which a player may be fielded. */
export interface AppearanceWindow {
  /** Earliest allowed game `order` (inclusive). `undefined` = no lower bound. */
  fromOrder?: number;
  /** Latest allowed game `order` (inclusive). `undefined` = no upper bound. */
  toOrder?: number;
}

export interface ParticipantConfig {
  playerId: PlayerId;
  /** Players with `include: false` are never fielded (hard). */
  include: boolean;
  /** Hard: specific games this player cannot play. */
  excludedGameIds: GameId[];
  /** Hard: kinds this player cannot play (matches if the game carries the kind). */
  excludedKinds: GameKind[];
  /** Hard: window of game orders this player is available for. */
  window?: AppearanceWindow;
  /** Minimum appearances. Hard or soft per `OptimizerSettings.minAppearanceMode`. */
  minAppearances?: number;
  /** Maximum appearances. Always hard. */
  maxAppearances?: number;
  /** Max consecutive games. Hard or soft per `OptimizerSettings.consecutiveMode`. */
  maxConsecutive?: number;
  /**
   * Per-order rating override (e.g. a guest whose rating differs today).
   * `undefined` = use the player's stored rating. `null` = force Unknown.
   */
  ratingOverride?: Rating;
  /**
   * League status in this order (大会資格), read only by the helper rule. Absent = not stated:
   * never taken as REGULAR, and never derived from `Player.guest`.
   */
  leagueStatus?: LeagueStatus;
}

/** A pinned assignment that re-generation must preserve (hard). */
export interface LockEntry {
  gameId: GameId;
  /** 0-based slot index inside the game. */
  slotIndex: number;
  playerId: PlayerId;
}

export type FairnessScope = 'today' | 'season';
export type ConstraintMode = 'hard' | 'soft';

export const PRESET_KEYS = [
  'OPPONENT_OPTIMIZED',
  'WIN_FIRST',
  'BALANCED',
  'FAIRNESS_FIRST',
  'DEVELOPMENT',
  'NEW_PAIR',
  'CUSTOM',
] as const;

export type PresetKey = (typeof PRESET_KEYS)[number];

/** A stored or imported preset name; an unknown one (hand-edited, another build) is BALANCED. */
export function asPresetKey(value: unknown): PresetKey {
  return PRESET_KEYS.includes(value as PresetKey) ? (value as PresetKey) : 'BALANCED';
}

export const PRESET_LABELS: Record<PresetKey, string> = {
  OPPONENT_OPTIMIZED: '対戦相手最適化',
  WIN_FIRST: '勝利優先',
  BALANCED: 'バランス',
  FAIRNESS_FIRST: '公平性優先',
  DEVELOPMENT: '育成重視',
  NEW_PAIR: '新ペア試行',
  CUSTOM: 'カスタム',
};

export interface ScoreWeights {
  strength: number;
  gameFit: number;
  pairFit: number;
  fairness: number;
  /**
   * Spread of each structural role (Singles, Doubles, …) across players. Weights stored
   * before it existed are completed by `normaliseWeights()`.
   */
  roleFairness: number;
  novelty: number;
  consecutive: number;
  season: number;
  /**
   * Estimated chance of winning each game against the predicted opponent line-ups
   * (docs/OPPONENT_OPTIMIZER.md). Only the opponent-optimised preset uses it; absent or
   * 0 everywhere else, which leaves every other preset exactly as it was.
   */
  opponentWin?: number;
}

export interface OptimizerSettings {
  /** Default max consecutive games when a participant does not override it. */
  defaultMaxConsecutive: number;
  consecutiveMode: ConstraintMode;
  minAppearanceMode: ConstraintMode;
  fairnessScope: FairnessScope;
  timeLimitMs: number;
  nodeLimit: number;
  maxCombosPerGame: number;
  beamWidth: number;
  /**
   * The match-outcome gain (0.03 = 3 points) one game of bias towards stronger players has
   * to earn over the even split (see `optimizer/skewGate.ts`). Absent = the engine's
   * default; `null` switches the gate off (calibration runs only).
   */
  skewGainThreshold?: number | null;
}

export interface OrderInput {
  teamId: TeamId;
  formatId: FormatId;
  /** Snapshot of the games, so a saved order stays reproducible if the format changes. */
  games: GameSlotDef[];
  players: Player[];
  participants: ParticipantConfig[];
  pairs: PairSetting[];
  locks: LockEntry[];
  preset: PresetKey;
  weights: ScoreWeights;
  settings: OptimizerSettings;
  /**
   * Snapshot of the format's discipline at generation time, so a saved order is scored
   * the same way after the format is edited. Orders saved before it existed read back
   * as `UNSPECIFIED`.
   */
  discipline: DartsDiscipline;
  /**
   * Snapshot of the format's league rules at generation time, so a saved order is checked
   * against the rules it was made under after the format is edited. Absent = no rules.
   */
  leagueRules?: LeagueRules;
  /**
   * The opponent the order is made against (Phase 4): our players' predicted strengths
   * and, per game, the distribution of the opponent side. Self-contained, so a saved
   * order can always be re-evaluated as it was generated. Absent = no opponent data.
   */
  opponent?: OpponentContext;
  /**
   * Where each player's PPR in `players` came from (hand-entered, this season, earlier
   * seasons, carried over) and how well the data behind it stands. Absent on orders made
   * before it existed, which are read as "no evidence" wherever evidence is required.
   */
  strengthBasis?: StrengthBasis;
  /**
   * The throw-order model the order was generated with (docs/THROW_ORDER_MODEL.md). Absent on
   * orders saved before it existed: those keep being predicted with the order-free model they
   * were made with, so a saved order is never silently re-scored by a newer model.
   */
  throwOrderModel?: ThrowOrderModelVersion;
  /** The role evidence behind each player's role strengths, as it stood at generation time. */
  roleStrength?: RoleStrengthContext;
  /**
   * What the opponent term of one run maximises (docs/UNDERDOG_PLAN.md): the match outcome
   * (default), or — for the underdog plan only — P(at least one game) or the expected games won.
   * Set on the engine's own run inputs, never on a stored order.
   */
  searchObjective?: SearchObjective;
}

export type SearchObjective = 'match' | 'atLeastOne' | 'expectedWins';

// ---------------------------------------------------------------------------
// Order output
// ---------------------------------------------------------------------------

export interface GameAssignment {
  gameId: GameId;
  /** Players assigned to this game, in slot order. */
  playerIds: PlayerId[];
}

export type ExplanationTone = 'positive' | 'neutral' | 'negative';

export type ExplanationKey =
  | 'strength'
  | 'gameFit'
  | 'pairFit'
  | 'fairness'
  | 'roleFairness'
  | 'novelty'
  | 'consecutive'
  | 'season'
  | 'constraint'
  | 'lock'
  | 'opponent'
  | 'throwOrder';

export interface ExplanationFactor {
  key: ExplanationKey;
  label: string;
  /** Normalised 0..1 value when the factor is a scored component. */
  value?: number;
  detail: string;
  tone: ExplanationTone;
}

export interface GameExplanation {
  gameId: GameId;
  playerIds: PlayerId[];
  factors: ExplanationFactor[];
}

export interface OrderExplanation {
  games: GameExplanation[];
  overall: ExplanationFactor[];
}

export interface PlayerTally {
  playerId: PlayerId;
  /** Appearances in this order. */
  count: number;
  /** Season-cumulative appearances BEFORE this order. */
  seasonBefore: number;
  /** Season-cumulative appearances including this order. */
  seasonTotal: number;
  /** Effective rating used for scoring (`null` only if there is no rating at all). */
  effectiveRating: number | null;
  /** True when `effectiveRating` was imputed because the stored rating is Unknown. */
  ratingImputed: boolean;
  /** Effective PPR used for scoring. Absent on orders saved before PPR existed. */
  effectivePpr?: number | null;
  /** True when `effectivePpr` was imputed because the stored PPR is Unknown. */
  pprImputed?: boolean;
  /** Longest run of consecutive games for this player. */
  maxConsecutive: number;
  countByKind: Partial<Record<GameKind, number>>;
}

export interface ScoreBreakdown {
  strength: number;
  gameFit: number;
  pairFit: number;
  fairness: number;
  /** Absent on solutions saved before role fairness existed. */
  roleFairness?: number;
  novelty: number;
  consecutivePenalty: number;
  seasonImbalance: number;
  /** Mean estimated game win probability against the opponent (opponent-aware runs). */
  opponentWin?: number;
  /** Raw weighted sum. */
  total: number;
  /** `total` mapped linearly onto 0..100 for display. */
  display: number;
}

export interface OrderMetrics {
  totalSlots: number;
  participantCount: number;
  /** max(count) - min(count) across participants. */
  appearanceSpread: number;
  appearanceStdDev: number;
  /** Excess sum-of-squared-deviation above the achievable minimum (0 = ideal). */
  fairnessExcess: number;
  maxConsecutive: number;
  /** Mean effective rating across all filled slots. */
  averageRating: number | null;
  /** Mean effective PPR across all filled slots. Absent on old solutions. */
  averagePpr?: number | null;
  /** True when at least one participant's rating was imputed. */
  hasImputedRating: boolean;
  /**
   * The share of Rating and PPR in the strength term actually used (each 0..1, summing
   * to 1, or both 0 when neither carried any information). Absent on old solutions.
   */
  strengthWeights?: StrengthWeights;
  /** Discipline the order was scored for. Absent on old solutions. */
  discipline?: DartsDiscipline;
  /**
   * Largest number of games one player plays inside any one structural role
   * (e.g. 3 = somebody plays three of the Singles). Absent on old solutions.
   */
  maxRoleConcentration?: number;
}

/** Composition of the strength term: how much Rating and PPR each contribute. */
export interface StrengthWeights {
  rating: number;
  ppr: number;
}

export interface OrderWarning {
  severity: 'warning' | 'info';
  code: string;
  message: string;
  gameId?: GameId;
  playerId?: PlayerId;
}

/**
 * What the bias gate decided (docs/DESIGN.md, appearance bias). A line-up that plays some
 * people more than the even split only stands when the estimated gain over the even
 * line-up is large enough for the size of the bias and the data behind it is confident
 * enough; otherwise the even line-up is used.
 */
export interface SkewGateReport {
  /**
   * `kept`: a biased line-up stood. `replaced`: the biased line-up was set aside for an even one.
   * `unverified`: no even line-up that may be shown could be found to judge it against, so the
   * bias is neither justified nor refuted (the search is reported as unfinished).
   */
  outcome: 'kept' | 'replaced' | 'unverified';
  /**
   * What the gain was measured against. `opponent`: the predicted opponent of this order.
   * `reference`: no opponent data, so an opponent as strong as our own average player — a
   * model reference, not a forecast of anyone.
   */
  basis: 'opponent' | 'reference';
  /** Estimated match-outcome gain of the biased line-up over the even one (0.03 = 3 points). */
  gain: number;
  /** The gain the bias had to reach; `null` when the data's confidence rules any bias out. */
  required: number | null;
  /** Size of the bias in one-game shifts: the excess squared deviation over the even line-up ÷ 2. */
  steps: number;
  /** The weakest confidence among the players whose number of games differs. */
  confidence: ConfidenceLevel;
  /** Games per player in the even line-up and in the biased one that was judged (by player id). */
  evenCounts: Record<PlayerId, number>;
  biasedCounts: Record<PlayerId, number>;
}

export interface SolutionMeta {
  /** Which generation stage produced the returned assignment. */
  stage: 'dfs' | 'beam' | 'dfs+polish' | 'beam+polish';
  /** True when the branch-and-bound search completed without hitting a limit. */
  exhaustive: boolean;
  nodesVisited: number;
  elapsedMs: number;
  /** Candidate label shown in the comparison UI. */
  label: string;
  presetKey: PresetKey;
  /**
   * Set when this preset's own optimum is a line-up already shown as an earlier
   * candidate (named here): the candidate is then the preset's best *different* order,
   * and the UI says so rather than presenting a near-copy as the preset's choice.
   */
  alternativeTo?: string;
  /** Set when the run's line-up was judged against the even split (勝利優先 and 対戦相手最適化). */
  skewGate?: SkewGateReport;
  /** Set on the underdog plan (格上対策案): which objective it maximised. */
  underdog?: { objective: UnderdogObjective };
  /** How opponent data was used by this run (opponent-optimised preset only). */
  opponent?: {
    /** `applied` at full weight, `reduced` for weaker data, `fallback` when there was none. */
    mode: 'applied' | 'reduced' | 'fallback';
    baseWeight: number;
    effectiveWeight: number;
    confidence: ConfidenceLevel | null;
  };
}

/** One member's role strength, as an order decision used it (for the explanation). */
export interface ThrowOrderMemberBasis {
  playerId: PlayerId;
  /** Strength used to rank the members (PPR points, or the 0..1 blend × 100 without PPR). */
  strength: number;
  /** Role adjustment included in `strength` (PPR points). */
  roleDelta: number;
  source: RoleSource;
  confidence: ConfidenceLevel;
  /** n01 games observed in exactly this role. */
  games: number;
}

/**
 * How the throwing order of one multi-player game was decided (docs/THROW_ORDER_MODEL.md §6).
 * `order` is the order shown (the assignment); `strongOrder` is what the basic theory gives —
 * the strongest player in this game first — and is what "通常の順" means on screen.
 */
export interface ThrowOrderRecord {
  gameId: GameId;
  order: PlayerId[];
  strongOrder: PlayerId[];
  /** `strong`: the strong order; `model`: an estimate cleared every guardrail; `manual`: edited by hand. */
  adopted: 'strong' | 'model' | 'manual';
  /** Why the strong order was kept (`null` when it is simply the best, or another order was adopted). */
  fallback: OrderFallback | null;
  /** Estimated game win with the order shown and with the strong order (`null` without opponent data). */
  probability: number | null;
  strongProbability: number | null;
  /** The best alternative by the estimate, adopted or not (for the explanation and the backtest). */
  bestGain: number | null;
  confidence: ConfidenceLevel | null;
  /** The opponent's expected order in this game, worded for the screen (`null` = not modelled). */
  opponentTendency: string | null;
  /** True when the strength ranking is a 0..1 blend (no PPR known), not PPR points. */
  blendScale?: boolean;
  /** The members in strong order, with the strengths that ranked them. */
  basis: ThrowOrderMemberBasis[];
}

export interface OrderSolution {
  assignments: GameAssignment[];
  tallies: PlayerTally[];
  score: ScoreBreakdown;
  metrics: OrderMetrics;
  explanation: OrderExplanation;
  warnings: OrderWarning[];
  meta: SolutionMeta;
  /**
   * Estimated match outcome against the opponent (推定勝率), when the order input carries
   * opponent data. A model estimate, never a certainty.
   */
  prediction?: MatchPrediction;
  /** How each multi-player game's throwing order was decided. Absent on orders saved before it. */
  throwOrder?: ThrowOrderRecord[];
}

// ---------------------------------------------------------------------------
// Diagnostics (unsatisfiable inputs — see spec §31)
// ---------------------------------------------------------------------------

export type DiagnosticCode =
  | 'NO_PARTICIPANTS'
  | 'NO_GAMES'
  | 'GAME_INSUFFICIENT_ELIGIBLE'
  | 'GAME_ALL_COMBOS_FORBIDDEN'
  | 'CAPACITY_TOO_LOW'
  | 'MIN_TOTAL_TOO_HIGH'
  | 'MIN_UNREACHABLE'
  | 'LOCK_INVALID'
  | 'LOCK_CONFLICT'
  | 'SEARCH_EXHAUSTED'
  | 'INVALID_GAME'
  | 'LEAGUE_RULE_INVALID'
  | 'LEAGUE_STATUS_UNSET'
  | 'LEAGUE_RULE_CAPACITY';

export interface DiagnosticSuggestion {
  /** Human-readable remedy. */
  message: string;
  kind:
    | 'allowPlayerInGame'
    | 'addParticipant'
    | 'raiseMaxAppearances'
    | 'lowerMinAppearances'
    | 'relaxConsecutive'
    | 'relaxForbiddenPair'
    | 'removeLock'
    | 'reduceGames'
    | 'other';
  playerId?: PlayerId;
  gameId?: GameId;
  value?: number;
}

export interface Diagnostic {
  code: DiagnosticCode;
  message: string;
  gameId?: GameId;
  playerIds?: PlayerId[];
  suggestions: DiagnosticSuggestion[];
}

// ---------------------------------------------------------------------------
// Underdog plan (格上対策案, docs/UNDERDOG_PLAN.md)
// ---------------------------------------------------------------------------

export type UnderdogObjective = 'atLeastOne' | 'expectedWins';

export const UNDERDOG_OBJECTIVE_LABELS: Record<UnderdogObjective, string> = {
  atLeastOne: '1ゲーム以上取る確率',
  expectedWins: '期待勝ちゲーム数',
};

/** Estimated outcome of one plan (model estimates). */
export interface UnderdogPlanMetrics {
  win: number;
  draw: number;
  /** P(W ≥ 1): at least one game won. */
  atLeastOne: number;
  expectedGames: number;
  gameCount: number;
}

/**
 * The one underdog plan offered next to the standard 対戦相手最適化 plan, when the standard plan's
 * estimated match win is 20% or less against a stronger opponent known with MEDIUM+ confidence.
 * Never applied automatically.
 */
export interface UnderdogSuggestion {
  version: 1;
  objective: UnderdogObjective;
  solution: OrderSolution;
  standard: UnderdogPlanMetrics;
  plan: UnderdogPlanMetrics;
  /** The chosen plan's improvement on the common 0..1 scale (docs/UNDERDOG_PLAN.md §3). */
  improvement: number;
  /** Both plans' improvements on that scale (`null` = the plan could not be built). */
  compared: Record<UnderdogObjective, number | null>;
  /** Estimated match win given up against the standard plan (standard − plan). */
  matchWinLoss: number;
  confidence: ConfidenceLevel;
}

export type UnderdogReason =
  | 'no-opponent'
  | 'not-underdog'
  | 'low-confidence'
  | 'not-stronger'
  | 'no-improvement'
  | 'not-run';

export type UnderdogStatus = { eligible: true } | { eligible: false; reason: UnderdogReason };

export type GenerateResult =
  | {
      ok: true;
      candidates: OrderSolution[];
      diagnostics: Diagnostic[];
      /** The underdog plan, when one is offered. */
      underdog?: UnderdogSuggestion;
      /** Why an underdog plan is or is not offered (opponent-optimised runs). */
      underdogStatus?: UnderdogStatus;
    }
  | { ok: false; candidates: []; diagnostics: Diagnostic[] };

// ---------------------------------------------------------------------------
// Persistence
// ---------------------------------------------------------------------------

/**
 * Lifecycle of a saved order (追加要件 §2).
 *
 * The state is **derived**, never stored: it is a pure function of the finalized
 * versions and the content of the working copy (see `domain/orders/lifecycle.ts`).
 * That makes the transitions unambiguous and impossible to leave stale — opening the
 * share screen or regenerating an image cannot change it, while any edit that changes
 * what the team would see flips FINALIZED to UPDATED on its own.
 */
export type OrderLifecycleState = 'DRAFT' | 'FINALIZED' | 'UPDATED';

/** Appearances a single player accrued in one version of an order. */
export interface AppearanceRecord {
  playerId: PlayerId;
  count: number;
  byKind: Partial<Record<GameKind, number>>;
}

/**
 * An immutable snapshot taken when an order is finalized (追加要件 §4, §5).
 *
 * It carries its own copies of the games, players, participants and match context, so a
 * later rename, roster change or format edit can never rewrite what was already shared.
 */
export interface OrderVersion {
  /** 1-based, incrementing per finalization of the same order. */
  version: number;
  finalizedAt: number;
  /** Canonical digest of the shared content; drives the lifecycle state. */
  fingerprint: string;
  assignments: GameAssignment[];
  games: GameSlotDef[];
  players: Player[];
  participants: ParticipantConfig[];
  match: MatchInfo;
  tallies: PlayerTally[];
  /** Appearances this version contributes to season totals. */
  appearances: AppearanceRecord[];
  /** Order type (preset label) that produced it. */
  label: string;
  hasImputedRating: boolean;
  /** Discipline the version was generated for. Absent on versions made before it existed. */
  discipline?: DartsDiscipline;
  /** League rules the version was checked against. Absent = none (or made before rules existed). */
  leagueRules?: LeagueRules;
}

/**
 * Ledger entry recording exactly what a saved order has contributed to season totals
 * (追加要件 §12). The ledger — not a flag and not a dialog — is what makes committing
 * idempotent: re-committing applies the difference against this record, which is zero
 * when nothing changed.
 */
export interface SeasonCommit {
  /** Keyed by order: one active commit per order. */
  id: OrderId;
  teamId: TeamId;
  committedVersion: number;
  committedAt: number;
  /** The exact amounts currently reflected in the players' season totals. */
  appearances: AppearanceRecord[];
}

export type SeasonCommitStatus = 'none' | 'current' | 'outdated';

export interface SavedOrder {
  id: OrderId;
  teamId: TeamId;
  title: string;
  createdAt: number;
  updatedAt: number;
  /** Full input snapshot so the order can be reopened and re-optimised. */
  input: OrderInput;
  solution: OrderSolution;
  /** Match context captured alongside the order, for re-sharing it later. */
  match?: MatchInfo;
  /** Finalized snapshots, oldest first. Empty while the order is still a draft. */
  versions: OrderVersion[];
  /**
   * Legacy cache of "has been committed to the season".
   * The `seasonCommits` ledger is the source of truth; this is kept in step for
   * backups written by, and readable by, older builds.
   */
  seasonApplied: boolean;
}

/** n01 integration preferences (MASTER SPEC Phase 5 §10). Kept deliberately small. */
export interface N01Settings {
  /** Sync with n01 before building the next match's order. */
  autoSync: boolean;
  /** Previous seasons read for history (current + this many). */
  historyDepth: number;
  /** Show estimated win probabilities on the result screen. */
  showPredictions: boolean;
}

export const DEFAULT_N01_SETTINGS: N01Settings = {
  autoSync: true,
  historyDepth: 2,
  showPredictions: true,
};

export interface AppSettings {
  activeTeamId: TeamId | null;
  optimizer: OptimizerSettings;
  lastPreset: PresetKey;
  customWeights: ScoreWeights;
  /** Absent on settings stored before the n01 integration; read back with the defaults. */
  n01?: N01Settings;
  /** Answers to the appearance-count questions, by scope. Absent = none given yet. */
  ruleAnswers?: Record<string, RuleAnswerSet>;
  /** The league last watched (リーグを見る), so the match screens open on it. */
  watch?: WatchSettings;
  /** Players followed in the match screens (注目選手), matched by name. Absent = none. */
  followed?: FollowedPlayer[];
  /** 自分として保存した選手。チーム連携・名簿とは独立。Absent = 未保存。 */
  me?: SavedSelf;
  /** 分析で明示した閲覧対象 (公開リーグ・チーム)。アクティブチーム・オーダー設定とは独立。Absent = 所属チーム。 */
  analytics?: AnalyticsTarget;
  /** 保存した比較条件 (リーグ・チームごとに 1 件)。 */
  analyticsCompare?: SavedCompare[];
}

export interface AnalyticsTarget {
  leagueId: string;
  leagueTitle: string;
  /** 基準のシーズン。Absent = 観戦と同じ規則の既定シーズン (開催中、なければ最新)。 */
  tournamentId?: string;
  /** 基準のシーズンのチーム (`tpid`)。Absent = 未選択。 */
  teamId?: string;
  teamName?: string;
}

export interface SavedCompare {
  leagueId: string;
  /** 保存したときの基準シーズン。 */
  tournamentId: string;
  mode: 'current' | 'last3' | 'last12' | 'specified';
  mainScope: 'all01' | 'singles' | 'doubles' | 'others';
  othersPart: string;
  /** 比較範囲 (チーム内 / ディビジョン内 / リーグ全体)。 */
  scopeKind: 'team' | 'division' | 'league';
  teamId?: string;
  teamName?: string;
  selected: string | null;
  /** 比較する選手 (分析の personKey) と、解決できないときに出す名前。 */
  compare: { key: string; name: string }[];
  savedAt: number;
}

export interface FollowedPlayer {
  name: string;
  /** The team the player was followed from, for display only (matching is by name). */
  team: string | null;
  /**
   * 選手ページから追加したとき: その季で本人を確かめられる ID (2026-11-30)。古い保存データにはない
   * (名前だけで読み込む)。ライブの照合は今まで通り名前で、選手ページの表示はこれで本人かを確かめる。
   */
  ref?: PlayerRef;
}

/** 1 シーズンの中の選手 (公開 ID だけ)。`oid` はそのシーズンのメンバー ID。 */
export interface PlayerRef {
  league: string;
  season: string;
  oid: string;
  /** そのシーズンの所属チーム (`tpid`)。 */
  team: string | null;
}

/** 「自分として保存」した選手 (この端末に 1 人)。表示用の名前は保存時のもの。 */
export interface SavedSelf extends PlayerRef {
  name: string;
  teamName: string | null;
  leagueTitle: string;
  seasonTitle: string;
}

export interface WatchSettings {
  /** A league (its seasons) or one tournament / event. */
  kind: 'league' | 'tournament';
  /** `lgid` or `tdid`. */
  id: string;
  title: string;
}
