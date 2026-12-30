import type {
  AppSettings,
  LeagueFormat,
  PairSetting,
  Player,
  SavedOrder,
  SeasonCommit,
  Team,
} from '../domain/types';
import { DEFAULT_N01_SETTINGS, GAME_KINDS, PAIR_AFFINITIES } from '../domain/types';
import { clampHistoryDepth } from '../domain/n01/recency';
import { asDiscipline, asPresetKey } from '../domain/types';
import { distinctPairs } from '../domain/games/pairKey';
import { normaliseSavedOrder } from '../domain/normalise';
import { parsePprInput } from '../domain/players/strength';
import {
  parseFormatSource,
  parseGameMeta,
  parsePlayerBinding,
  parsePprSource,
  parseTeamBinding,
} from '../domain/n01/parse';
import { DEFAULT_SETTINGS, type Snapshot } from './repository';
import { parseLeagueRules } from '../domain/orders/leagueRules';
import { parseRuleAnswers } from '../domain/orders/ruleResolution';
import { parseViewerSettings } from '../features/matches/watchSettings';
import { sameValue } from '../utils/merge';
import { ledgerProblems, totalsBelowLedger } from './integrity';

/**
 * JSON export / import (spec §23).
 *
 * Import validates the whole file before touching storage: an invalid backup is
 * rejected outright rather than applied halfway. Unknown fields are dropped and
 * missing optional fields are filled with the same defaults the app uses, so a backup
 * from an older build still imports cleanly.
 *
 * 復元はデータ全体を置き換えるので、読み落としは「無言で消える」ことになる。そのため:
 * - 必須の区分がない・配列の要素が壊れている・ID が重複する・台帳とオーダーが矛盾するファイルは断る。
 * - 構造の壊れたオーダーだけは、台帳が参照していなければ除いて読み、件数を知らせる。
 * - 省略してよいのは、旧版が書かなかったものだけ (PPR・discipline・版・台帳など)。
 */

export const BACKUP_SCHEMA_VERSION = 1;

export interface BackupFile {
  schemaVersion: number;
  app: 'darts-league-order';
  exportedAt: string;
  data: Snapshot;
}

export function createBackup(snapshot: Snapshot): BackupFile {
  return {
    schemaVersion: BACKUP_SCHEMA_VERSION,
    app: 'darts-league-order',
    exportedAt: new Date().toISOString(),
    data: snapshot,
  };
}

export function serialiseBackup(snapshot: Snapshot): string {
  return JSON.stringify(createBackup(snapshot), null, 2);
}

export type ImportResult =
  | { ok: true; snapshot: Snapshot; warnings: string[] }
  | { ok: false; errors: string[] };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function asNumber(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function asRating(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** A PPR from a backup: a number within 0..180, otherwise Unknown (never 0). */
function asBackupPpr(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  const parsed = parsePprInput(String(value));
  return parsed.ok ? parsed.value : null;
}

function asBoolean(value: unknown, fallback = false): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

function parseSkills(value: unknown): Player['skills'] {
  const skills: Player['skills'] = {};
  if (!isRecord(value)) return skills;
  for (const kind of GAME_KINDS) {
    const level = value[kind];
    if (typeof level === 'number' && level >= 1 && level <= 5) {
      skills[kind] = Math.round(level) as 1 | 2 | 3 | 4 | 5;
    }
  }
  return skills;
}

function parseKindCounts(value: unknown): Player['seasonAppearancesByKind'] {
  const counts: Player['seasonAppearancesByKind'] = {};
  if (!isRecord(value)) return counts;
  for (const kind of GAME_KINDS) {
    const count = value[kind];
    if (typeof count === 'number' && Number.isFinite(count)) counts[kind] = Math.max(0, Math.round(count));
  }
  return counts;
}

function hasArrays(value: unknown, keys: readonly string[]): boolean {
  return isRecord(value) && keys.every((key) => Array.isArray(value[key]));
}

/** 要素がすべてレコードで、`key` の ID を持ち、重複がないか。 */
const allRecords = (value: unknown, key: string): boolean =>
  (value as unknown[]).every((entry) => isRecord(entry) && isId(entry[key])) && new Set((value as Record<string, unknown>[]).map((entry) => entry[key])).size === (value as unknown[]).length;

/** 要素がすべて `check` を満たすレコードの配列か。 */
const allRows = (value: unknown, check: (row: Record<string, unknown>) => boolean): boolean => Array.isArray(value) && value.every((row) => isRecord(row) && check(row));
const hasStrings = (value: unknown, keys: readonly string[]): boolean => isRecord(value) && keys.every((key) => typeof value[key] === 'string');
const hasNumbers = (value: unknown, keys: readonly string[]): boolean => isRecord(value) && keys.every((key) => isFiniteNumber(value[key]));

const SCORE_KEYS = ['strength', 'gameFit', 'pairFit', 'fairness', 'novelty', 'consecutivePenalty', 'seasonImbalance', 'total', 'display'];
const METRIC_KEYS = ['totalSlots', 'participantCount', 'appearanceSpread', 'appearanceStdDev', 'fairnessExcess', 'maxConsecutive'];
const isMatch = (value: unknown): boolean => hasStrings(value, ['leagueName', 'teamName', 'opponentName', 'matchDate']);
const isFactors = (value: unknown): boolean => allRows(value, (row) => hasStrings(row, ['label', 'detail']));

const isThrowOrder = (value: unknown): boolean => allRows(value, (row) => isId(row.gameId) && hasArrays(row, ['order', 'strongOrder']) && allRows(row.basis, (member) => isId(member.playerId) && isFiniteNumber(member.strength)));

const isPrediction = (value: unknown): boolean =>
  hasNumbers(value, ['expectedGames', 'gameCount']) &&
  typeof (value as Record<string, unknown>).opponentName === 'string' &&
  allRows((value as Record<string, unknown>).games, (row) => isId(row.gameId) && hasNumbers(row, ['probability', 'opponentStrength']) && Array.isArray(row.reasons) && row.reasons.every((reason) => typeof reason === 'string'));

/** 値がすべて `check` を満たすレコードか。 */
const allValues = (value: unknown, check: (row: Record<string, unknown>) => boolean): boolean => isRecord(value) && allRows(Object.values(value), check);

const isLikely = (value: unknown): boolean => allRows(value, (row) => typeof row.name === 'string' && isFiniteNumber(row.probability));

/** 相手の情報 (`OpponentContext`): 開いたとき・手で直したときの勝率の計算が読む項目。版 2 で増えた項目は、なくてもよい。 */
const isOpponent = (value: unknown): boolean =>
  hasNumbers(value, ['version', 'leagueMeanPpr']) &&
  hasStrings(value, ['opponentName', 'orderConfidence', 'confidence']) &&
  allValues((value as Record<string, unknown>).players, (row) => hasNumbers(row, ['strength', 'legs', 'formAdjustment', 'first9Adjustment']) && optional(row.first9Excess, isFiniteNumber)) &&
  allValues(
    (value as Record<string, unknown>).games,
    (row) =>
      hasStrings(row, ['confidence']) &&
      hasNumbers(row, ['numPart', 'samples']) &&
      [row.legsToWin, row.startScore].every((entry) => optional(entry, isFiniteNumber)) &&
      allRows(row.sides, (side) => hasNumbers(side, ['strength', 'probability']) && optional(side.members, (members) => allRows(members, (member) => hasNumbers(member, ['strength', 'finish'])))) &&
      isLikely(row.likely) &&
      optional(row.order, (order) => hasNumbers(order, ['samples']) && isLikely((order as Record<string, unknown>).leaders)),
  );

/** 戦力の根拠 (`StrengthBasis`)。 */
const isStrengthBasis = (value: unknown): boolean =>
  isRecord(value) &&
  allRows(value.seasons, (row) => typeof row.title === 'string') &&
  allValues(value.players, (row) => hasArrays(row, ['seasons']) && hasStrings(row, ['origin', 'confidence']) && hasNumbers(row, ['legs']) && [row.ppr, row.currentPpr].every((entry) => optional(entry, isFiniteNumber)));

/** 役割ごとの実績 (`RoleStrengthContext`)。 */
const isRoleStrength = (value: unknown): boolean =>
  isRecord(value) && allValues(value.players, (row) => optional(row.evidence, (evidence) => allValues(evidence, (cell) => hasNumbers(cell, ['games', 'weight', 'sum']))));

/** 出場回数の一覧 (`kinds`: 種目別の回数の項目名) が、割り当てを数えたものと同じか。違えば、反映で誤った累計になる。 */
function countsAssignments(games: Record<string, unknown>[], assignments: Record<string, unknown>[], list: unknown, kinds: 'byKind' | 'countByKind'): boolean {
  const kindsOf = new Map(games.map((game) => [game.id, game.kinds as string[]]));
  const expected = new Map<unknown, { count: number; byKind: Record<string, number> }>();
  for (const { gameId, playerIds } of assignments) {
    for (const id of new Set(playerIds as unknown[])) {
      const tally = expected.get(id) ?? { count: 0, byKind: {} };
      tally.count += 1;
      for (const kind of kindsOf.get(gameId) ?? []) tally.byKind[kind] = (tally.byKind[kind] ?? 0) + 1;
      expected.set(id, tally);
    }
  }
  const rows = list as Record<string, unknown>[];
  const listed = rows.filter((row) => row.count !== 0);
  // 出場していない選手の行には、種目別の回数もない。
  if (rows.some((row) => row.count === 0 && !(isRecord(row[kinds]) && Object.values(row[kinds]).every((count) => count === 0)))) return false;
  return listed.length === expected.size && listed.every((row) => sameValue({ count: row.count, byKind: row[kinds] }, expected.get(row.playerId)));
}

/** 生成し直すのに要る入力と、結果の画面が読む出力がそろっているか。どれも最初の版から書いている項目。 */
function isReopenable(input: Record<string, unknown>, solution: Record<string, unknown>): boolean {
  return (
    allRows(input.pairs, (row) => isId(row.a) && isId(row.b)) &&
    allRows(input.locks, (row) => isId(row.gameId) && isId(row.playerId) && isCount(row.slotIndex)) &&
    isRecord(input.settings) &&
    optional(input.opponent, isOpponent) &&
    optional(input.strengthBasis, isStrengthBasis) &&
    optional(input.roleStrength, isRoleStrength) &&
    allRows(solution.warnings, (row) => typeof row.message === 'string') &&
    hasArrays(solution, ['tallies']) &&
    allRecords(solution.tallies, 'playerId') &&
    allRows(solution.tallies, (row) => hasNumbers(row, ['seasonBefore', 'seasonTotal', 'maxConsecutive']) && [row.effectiveRating, row.effectivePpr].every((value) => optional(value, isFiniteNumber))) &&
    countsAssignments(input.games as Record<string, unknown>[], solution.assignments as Record<string, unknown>[], solution.tallies, 'countByKind') &&
    isRecord(solution.explanation) &&
    allRows(solution.explanation.games, (row) => isId(row.gameId) && Array.isArray(row.playerIds) && isFactors(row.factors)) &&
    isFactors(solution.explanation.overall) &&
    isRecord(solution.metrics) &&
    hasNumbers(solution.metrics, METRIC_KEYS) &&
    [solution.metrics.averageRating, solution.metrics.averagePpr].every((value) => optional(value, isFiniteNumber)) &&
    optional(solution.metrics.discipline, (value) => typeof value === 'string') &&
    optional(solution.throwOrder, isThrowOrder) &&
    optional(solution.prediction, isPrediction) &&
    hasNumbers(solution.score, SCORE_KEYS) &&
    hasStrings(solution.meta, ['label', 'stage']) &&
    hasNumbers(solution.meta, ['nodesVisited', 'elapsedMs'])
  );
}

/**
 * 割り当てが、同じ記録のゲーム・人数・選手と合うか。選手は、その記録が持つ当時の一覧で調べる (後で消した選手や、その日
 * だけの助っ人もいる)。`complete` (確定した版): ゲームが 1 件以上あり、どのゲームも 1 人以上で、すべてに割り当てがある。
 * アプリが書く版は、いつもこの形。空の版は、反映し直すと前の版の累計を消してしまう。
 */
function isPlayable(games: Record<string, unknown>[], assignments: Record<string, unknown>[], players: Record<string, unknown>[], complete: boolean): boolean {
  const seats = new Map(games.map((game) => [game.id, game.playerCount]));
  const known = new Set(players.map((player) => player.id));
  return (
    (!complete || (games.length > 0 && assignments.length === games.length && games.every((game) => isCount(game.playerCount) && game.playerCount > 0))) &&
    assignments.every(({ gameId, playerIds }) => {
      const ids = playerIds as unknown[];
      return seats.get(gameId) === ids.length && new Set(ids).size === ids.length && ids.every((id) => known.has(id));
    })
  );
}

/** 試合・選手・出場者・割り当ての配列がそろい、要素も読めるか。 */
function hasLineup(games: unknown, assignments: unknown, complete: boolean): boolean {
  if (!hasArrays(games, ['games', 'players', 'participants']) || !hasArrays(assignments, ['assignments'])) return false;
  const row = games as Record<string, unknown>;
  return (
    allRecords(row.games, 'id') &&
    allRows(row.games, (game) => hasArrays(game, ['kinds']) && typeof game.name === 'string' && hasNumbers(game, ['order', 'playerCount'])) &&
    allRecords(row.players, 'id') &&
    allRows(row.players, (player) => typeof player.name === 'string' && isRecord(player.skills) && isCount(player.seasonAppearances) && isKindCounts(player.seasonAppearancesByKind) && optional(player.rating, isFiniteNumber)) &&
    allRecords(row.participants, 'playerId') &&
    allRows(row.participants, (entry) => hasArrays(entry, ['excludedGameIds', 'excludedKinds'])) &&
    allRecords((assignments as Record<string, unknown>).assignments, 'gameId') &&
    ((assignments as Record<string, unknown>).assignments as unknown[]).every((entry) => hasArrays(entry, ['playerIds'])) &&
    isPlayable(row.games as Record<string, unknown>[], (assignments as Record<string, Record<string, unknown>[]>).assignments, row.players as Record<string, unknown>[], complete)
  );
}

/** True when a saved order carries the nested arrays the app and the upgrade read. 確定した版は `versionProblem` が見る。 */
function isUsableOrder(row: Record<string, unknown>): boolean {
  if (!isId(row.id) || !isId(row.teamId) || !hasLineup(row.input, row.solution, false) || !optional(row.match, isMatch) || typeof row.title !== 'string') return false;
  return isReopenable(row.input as Record<string, unknown>, row.solution as Record<string, unknown>);
}

/**
 * 確定した版の一覧の、最初の問題 (なければ null)。版が壊れたオーダーは、下書きと違って除かずに断る: 除いて全置換すると、
 * 同じオーダーの正常な版 (確定した履歴) まで消える。
 */
function versionProblem(versions: unknown): string | null {
  if (versions === undefined) return null;
  if (!Array.isArray(versions)) return '確定版の一覧が壊れています';
  for (const [index, version] of (versions as unknown[]).entries()) {
    if (!isRecord(version) || !isCount(version.version)) return `${index + 1} 番目の確定版が壊れています`;
    const problem = (reason: string): string => `確定版 v${String(version.version)} ${reason}`;
    // 版は 1 から増える番号。最新版は配列の最後を読むので、順番も確かめる。
    if (version.version <= (index > 0 ? (versions[index - 1] as Record<string, number>).version : 0)) return problem('の番号の順番が正しくありません');
    if (!Array.isArray(version.games) || version.games.length === 0) return problem('にゲームがありません');
    if (version.games.some((game) => !isRecord(game) || !isCount(game.playerCount) || game.playerCount === 0)) return problem('の必要人数が正しくありません');
    const readable =
      hasLineup(version, version, true) &&
      hasStrings(version, ['fingerprint', 'label']) &&
      isMatch(version.match) &&
      hasArrays(version, ['appearances', 'tallies']) &&
      allRecords(version.tallies, 'playerId') &&
      isAppearances(version.appearances) &&
      countsAssignments(version.games, version.assignments as Record<string, unknown>[], version.appearances, 'byKind');
    if (!readable) return problem('の割り当て・選手・出場記録などが欠けているか、食い違っています');
  }
  return null;
}

function parseN01Settings(value: unknown): NonNullable<AppSettings['n01']> {
  const row = isRecord(value) ? value : {};
  return {
    autoSync: asBoolean(row.autoSync, DEFAULT_N01_SETTINGS.autoSync),
    historyDepth: clampHistoryDepth(row.historyDepth),
    showPredictions: asBoolean(row.showPredictions, DEFAULT_N01_SETTINGS.showPredictions),
  };
}

/** 数値の設定: 範囲 `min`〜`max` の数だけを受け付ける。 */
type Range = readonly [min: number, max: number, integer?: boolean];
const inRange = (value: unknown, [min, max, integer]: Range): value is number =>
  typeof value === 'number' && value >= min && value <= max && (!integer || Number.isInteger(value));

const OPTIMIZER_RANGES = {
  defaultMaxConsecutive: [1, 100, true],
  timeLimitMs: [50, 60_000],
  nodeLimit: [1, 10_000_000, true],
  maxCombosPerGame: [1, 10_000, true],
  beamWidth: [1, 1024, true],
} satisfies Partial<Record<keyof AppSettings['optimizer'], Range>>;
const WEIGHT_RANGE: Range = [0, 10];

/** 許可した項目だけを、型と範囲を確かめて読む。不正な値は既定値にして `rejected` に加える。 */
function parseOptimizer(value: unknown, rejected: string[]): AppSettings['optimizer'] {
  const row = isRecord(value) ? value : {};
  const result = { ...DEFAULT_SETTINGS.optimizer };
  const take = <K extends keyof AppSettings['optimizer']>(key: K, ok: boolean): void => {
    if (ok) result[key] = row[key] as AppSettings['optimizer'][K];
    else if (row[key] !== undefined) rejected.push(key);
  };
  for (const [key, range] of Object.entries(OPTIMIZER_RANGES)) take(key as keyof typeof OPTIMIZER_RANGES, inRange(row[key], range as Range));
  for (const key of ['consecutiveMode', 'minAppearanceMode'] as const) take(key, row[key] === 'hard' || row[key] === 'soft');
  take('fairnessScope', row.fairnessScope === 'today' || row.fairnessScope === 'season');
  take('skewGainThreshold', row.skewGainThreshold === null || inRange(row.skewGainThreshold, [0, 1]));
  return result;
}

function parseWeights(value: unknown, rejected: string[]): AppSettings['customWeights'] {
  const row = isRecord(value) ? value : {};
  const result = { ...DEFAULT_SETTINGS.customWeights };
  for (const key of [...(Object.keys(result) as (keyof typeof result)[]), 'opponentWin' as const]) {
    if (inRange(row[key], WEIGHT_RANGE)) result[key] = row[key];
    else if (row[key] !== undefined) rejected.push(key);
  }
  return result;
}

const isId = (value: unknown): value is string => typeof value === 'string' && value !== '';
const isCount = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 0;
const optional = (value: unknown, check: (value: unknown) => boolean): boolean => value === undefined || value === null || check(value);
const isFiniteNumber = (value: unknown): boolean => typeof value === 'number' && Number.isFinite(value);
const isKindCounts = (value: unknown): boolean => isRecord(value) && Object.values(value).every(isCount);
const isAppearance = (value: unknown): boolean => isRecord(value) && isId(value.playerId) && isCount(value.count) && isKindCounts(value.byKind);
const isAppearances = (value: unknown): boolean => Array.isArray(value) && value.every(isAppearance) && allRecords(value, 'playerId');

/** 読み込むのに欠かせない項目がそろい、型が正しいか。旧版が書かなかった項目は、なくてもよい。 */
const VALID: Record<'teams' | 'players' | 'formats' | 'pairs' | 'seasonCommits', (row: Record<string, unknown>) => boolean> = {
  teams: (row) => optional(row.name, (name) => typeof name === 'string'),
  players: (row) =>
    isId(row.teamId) &&
    optional(row.name, (name) => typeof name === 'string') &&
    optional(row.rating, isFiniteNumber) &&
    // 累計は最初の版から書いている: 欠けていれば、0 回に戻さずに断る。
    isFiniteNumber(row.seasonAppearances) &&
    (row.seasonAppearances as number) >= 0 &&
    isKindCounts(row.seasonAppearancesByKind),
  formats: (row) =>
    Array.isArray(row.games) && allRecords(row.games, 'id') && row.games.every((game) => Array.isArray(game.kinds) && optional(game.playerCount, (count) => inRange(count, [1, 100]))),
  pairs: (row) => isId(row.a) && isId(row.b) && isId(row.teamId) && optional(row.affinity, (value) => PAIR_AFFINITIES.includes(value as PairSetting['affinity'])),
  seasonCommits: (row) => isId(row.teamId) && isCount(row.committedVersion) && row.committedVersion > 0 && isAppearances(row.appearances),
};

const LABELS = { teams: 'チーム', players: 'メンバー', formats: 'フォーマット', pairs: 'ペア設定', orders: 'オーダー', seasonCommits: 'シーズン台帳' } as const;

/**
 * Parses and validates a backup file.
 * Returns every problem found rather than failing on the first one.
 */
export function parseBackup(raw: string): ImportResult {
  try {
    return parseFile(raw);
  } catch (error) {
    // 検証で想定していない壊れ方: 何も置き換えずに、理由を示す。
    return { ok: false, errors: [`ファイルの内容を読み取れませんでした: ${(error as Error).message}`] };
  }
}

function parseFile(raw: string): ImportResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    return { ok: false, errors: [`JSON として解析できませんでした: ${(error as Error).message}`] };
  }

  const errors: string[] = [];
  const warnings: string[] = [];

  if (!isRecord(parsed)) {
    return { ok: false, errors: ['ファイルの最上位がオブジェクトではありません。'] };
  }
  if (parsed.app !== 'darts-league-order') {
    warnings.push('このアプリで作成されたバックアップではない可能性があります。');
  }
  const version = asNumber(parsed.schemaVersion, 0);
  if (version > BACKUP_SCHEMA_VERSION) {
    errors.push(
      `バックアップのスキーマ版 ${version} はこのアプリ (対応版 ${BACKUP_SCHEMA_VERSION}) より新しいため読み込めません。`,
    );
  }
  const data = parsed.data;
  if (!isRecord(data)) {
    errors.push('data セクションがありません。');
    return { ok: false, errors };
  }

  /** その区分の配列。ない・要素が壊れている・ID が重複するなら `errors` に加える。 */
  const rowsOf = (key: keyof typeof LABELS): Record<string, unknown>[] => {
    const rows = data[key];
    if (!Array.isArray(rows)) {
      errors.push(`${LABELS[key]} (${key}) の一覧がありません。ファイルが途中で切れているか、このアプリのバックアップではありません。`);
      return [];
    }
    if (key === 'orders') return rows as Record<string, unknown>[];
    const bad = rows.flatMap((row, index) => (isRecord(row) && isId(row.id) && VALID[key](row) ? [] : [index + 1]));
    if (bad.length > 0) errors.push(`${LABELS[key]} (${key}) の ${bad.slice(0, 5).join('・')} 番目${bad.length > 5 ? `など ${bad.length} 件` : ''}が壊れています。`);
    return rows.filter(isRecord);
  };
  const requireUnique = (key: keyof typeof LABELS, ids: readonly string[]): void => {
    if (new Set(ids).size < ids.length) errors.push(`${LABELS[key]} (${key}) の ID が重複しています。`);
  };

  const teams: Team[] = rowsOf('teams')
    .map((row) => ({
      id: asString(row.id),
      name: asString(row.name, '名称未設定チーム'),
      leagueName: typeof row.leagueName === 'string' ? row.leagueName : undefined,
      note: typeof row.note === 'string' ? row.note : undefined,
      demo: row.demo === true ? true : undefined,
      createdAt: asNumber(row.createdAt, Date.now()),
      // n01 link (docs/N01_DATA_MODEL.md §4): kept only when complete.
      n01: parseTeamBinding(row.n01),
    }))
    .filter((team) => team.id !== '');

  const teamIds = new Set(teams.map((team) => team.id));

  const playerRows = rowsOf('players');
  const unreadPpr = playerRows.filter((row) => row.ppr !== undefined && row.ppr !== null && asBackupPpr(row.ppr) === null).length;
  if (unreadPpr > 0) warnings.push(`PPR が 0〜180 の数値でない選手 ${unreadPpr} 名は、PPR 未入力として読み込みます。`);
  const badSkills = playerRows.filter((row) => isRecord(row.skills) && Object.keys(row.skills).length > Object.keys(parseSkills(row.skills)).length).length;
  if (badSkills > 0) warnings.push(`読めない適性がある選手 ${badSkills} 名は、その適性だけを除いて読み込みます。`);
  const players: Player[] = playerRows
    .map((row) => ({
      id: asString(row.id),
      teamId: asString(row.teamId),
      name: asString(row.name, '名称未設定'),
      rating: asRating(row.rating),
      // Backups written before PPR existed have no `ppr`: Unknown, never 0.
      ppr: asBackupPpr(row.ppr),
      skills: parseSkills(row.skills),
      note: typeof row.note === 'string' ? row.note : undefined,
      seasonAppearances: Math.max(0, Math.round(asNumber(row.seasonAppearances, 0))),
      seasonAppearancesByKind: parseKindCounts(row.seasonAppearancesByKind),
      archived: asBoolean(row.archived),
      createdAt: asNumber(row.createdAt, Date.now()),
      n01: parsePlayerBinding(row.n01),
      pprSource: parsePprSource(row.pprSource),
    }))
    .filter((player) => player.id !== '');

  const formats: LeagueFormat[] = rowsOf('formats')
    .map((row) => ({
      id: asString(row.id),
      teamId: typeof row.teamId === 'string' ? row.teamId : null,
      name: asString(row.name, '名称未設定フォーマット'),
      note: typeof row.note === 'string' ? row.note : undefined,
      // Never guessed from the name: an old backup's format is UNSPECIFIED.
      discipline: asDiscipline(row.discipline),
      games: (Array.isArray(row.games) ? row.games : [])
        .filter(isRecord)
        .map((game, index) => ({
          id: asString(game.id, `game_${index}`),
          order: Math.max(1, Math.round(asNumber(game.order, index + 1))),
          name: asString(game.name, `Game ${index + 1}`),
          kinds: (Array.isArray(game.kinds) ? game.kinds : [])
            .filter((kind): kind is (typeof GAME_KINDS)[number] =>
              GAME_KINDS.includes(kind as (typeof GAME_KINDS)[number]),
            )
            .slice(),
          playerCount: Math.max(1, Math.round(asNumber(game.playerCount, 1))),
          n01: parseGameMeta(game.n01),
        }))
        .map((game) => (game.kinds.length === 0 ? { ...game, kinds: ['CUSTOM' as const] } : game)),
      createdAt: asNumber(row.createdAt, Date.now()),
      source: parseFormatSource(row.source),
      // League rules: kept as written (a damaged value is kept and flagged, never dropped).
      leagueRules: parseLeagueRules(row.leagueRules),
    }))
    .filter((format) => format.id !== '');

  const pairRows: PairSetting[] = rowsOf('pairs')
    .map((row) => {
      const a = asString(row.a);
      const b = asString(row.b);
      const affinityRaw = asString(row.affinity, 'NEUTRAL');
      const affinity = PAIR_AFFINITIES.includes(affinityRaw as PairSetting['affinity'])
        ? (affinityRaw as PairSetting['affinity'])
        : 'NEUTRAL';
      return {
        id: asString(row.id),
        teamId: asString(row.teamId),
        a: a < b ? a : b,
        b: a < b ? b : a,
        affinity,
        pastTogetherCount: Math.max(0, Math.round(asNumber(row.pastTogetherCount, 0))),
      };
    })
    .filter((pair) => pair.id !== '' && pair.a !== '' && pair.b !== '');
  const pairs = distinctPairs(pairRows);
  if (pairs.length < pairRows.length) warnings.push(`同じ 2 人のペア設定が重なっています。禁止を優先して 1 件にまとめます (${pairRows.length} 件 → ${pairs.length} 件)。`);

  const orderRows = rowsOf('orders');
  // An order whose snapshot lacks the arrays every screen reads cannot be opened, and
  // upgrading it would throw: it is skipped with a warning instead of failing the import.
  // 確定した版が壊れていれば、ファイルごと断る (台帳に載っているかどうかは問わない)。
  for (const row of orderRows) {
    const problem = isRecord(row) ? versionProblem(row.versions) : null;
    if (problem) errors.push(`オーダー「${asString(row.title) || asString(row.id, '名前なし')}」の${problem}。置き換えると確定した履歴が失われるため、読み込めません。`);
  }
  const usableOrders = orderRows.filter((row) => isRecord(row) && isUsableOrder(row));
  if (usableOrders.length < orderRows.length) {
    const titles = orderRows.flatMap((row) => (isRecord(row) && !isUsableOrder(row) ? [asString(row.title) || asString(row.id, '名前なし')] : []));
    warnings.push(`構造が壊れているオーダー ${orderRows.length - usableOrders.length} 件を読み込みません${titles.length > 0 ? ` (${titles.slice(0, 5).join('、')})` : ''}。`);
  }
  const orders: SavedOrder[] = usableOrders
    .filter((row) => !versionProblem(row.versions))
    .map((row) =>
      normaliseSavedOrder({
        ...(row as unknown as SavedOrder),
        // Backups written before versioning existed carry no versions: those orders are
        // read back as drafts rather than being rejected.
        versions: Array.isArray(row.versions) ? (row.versions as SavedOrder['versions']) : [],
      }),
    );

  // 台帳は版と同時にできた (IndexedDB v2)。どのオーダーにも版がなければ、台帳ができる前のファイル。
  const beforeLedger = data.seasonCommits === undefined && Array.isArray(data.orders) && !orderRows.some((row) => isRecord(row) && row.versions !== undefined && !(Array.isArray(row.versions) && row.versions.length === 0));
  const seasonCommits: SeasonCommit[] = (beforeLedger ? [] : rowsOf('seasonCommits'))
    .map((row) => ({
      id: asString(row.id),
      teamId: asString(row.teamId),
      committedVersion: Math.max(1, Math.round(asNumber(row.committedVersion, 1))),
      committedAt: asNumber(row.committedAt, Date.now()),
      appearances: (row.appearances as unknown[])
        .filter(isRecord)
        .map((record) => ({
          playerId: asString(record.playerId),
          count: Math.round(asNumber(record.count, 0)),
          byKind: parseKindCounts(record.byKind),
        }))
        .filter((record) => record.playerId !== ''),
    }));

  if (!isRecord(data.settings)) errors.push('設定 (settings) がありません。ファイルが途中で切れているか、このアプリのバックアップではありません。');
  const settingsRow = isRecord(data.settings) ? data.settings : {};
  const rejected: string[] = [];
  const settings: AppSettings = {
    activeTeamId:
      typeof settingsRow.activeTeamId === 'string' ? settingsRow.activeTeamId : null,
    optimizer: parseOptimizer(settingsRow.optimizer, rejected),
    lastPreset: asPresetKey(settingsRow.lastPreset),
    customWeights: parseWeights(settingsRow.customWeights, rejected),
    n01: parseN01Settings(settingsRow.n01),
    ...(isRecord(settingsRow.ruleAnswers) ? { ruleAnswers: parseRuleAnswers(settingsRow.ruleAnswers) } : {}),
    ...parseViewerSettings(settingsRow as unknown as Record<string, unknown>),
  };

  for (const key of ['watch', 'followed', 'me', 'analytics', 'analyticsCompare'] as const) {
    const written = settingsRow[key];
    if (written !== undefined && written !== null && !(Array.isArray(written) && written.length === 0) && settings[key] === undefined) rejected.push(key);
  }
  if (rejected.length > 0) warnings.push(`設定のうち、値が正しくない ${rejected.length} 項目 (${rejected.join('、')}) は既定値にします。`);
  for (const [key, list] of [['teams', teams], ['players', players], ['formats', formats], ['pairs', pairRows], ['orders', orders], ['seasonCommits', seasonCommits]] as const) {
    requireUnique(key, list.map((row) => row.id));
    const orphans = key === 'teams' ? 0 : (list as readonly { teamId: string | null }[]).filter((row) => row.teamId !== null && !teamIds.has(row.teamId)).length;
    if (orphans > 0) warnings.push(`${LABELS[key]} ${orphans} 件は、所属チームがバックアップに含まれていません (画面には表示されません)。`);
  }
  // 台帳が正。反映済みの印が食い違っていれば、台帳に合わせる。
  const committed = new Set(seasonCommits.map((commit) => commit.id));
  const mismarked = orders.filter((order) => Boolean(order.seasonApplied) !== committed.has(order.id));
  for (const order of orders) order.seasonApplied = committed.has(order.id);
  if (mismarked.length > 0) {
    warnings.push(
      beforeLedger
        ? `オーダー ${mismarked.length} 件は、台帳ができる前にシーズン累計へ反映されています。累計はそのまま引き継ぎます (もう一度反映すると、二重に加算されます)。`
        : `反映済みの印が台帳と食い違うオーダー ${mismarked.length} 件は、台帳に合わせます。`,
    );
  }
  const season = { teams, players, orders, seasonCommits };
  if (errors.length === 0) errors.push(...ledgerProblems(season));
  warnings.push(...totalsBelowLedger(season));
  if (settings.activeTeamId !== null && !teamIds.has(settings.activeTeamId)) {
    settings.activeTeamId = teams[0]?.id ?? null;
  }

  if (errors.length > 0) return { ok: false, errors };
  return {
    ok: true,
    snapshot: { teams, players, formats, pairs, orders, seasonCommits, settings },
    warnings,
  };
}
