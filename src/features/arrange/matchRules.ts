/**
 * 試合のルール (上がり方・ブル) を、アレンジ評価の前に確かめる (docs/ARRANGE_INTEGRATION.md §4.1)。
 *
 * n01 の記録には上がり方とブルのルールが無いので、ルールは次の 2 つからだけ決める。試合の記録から推測はしない。
 * 1. 公式ルール (`OFFICIAL_RULES`): 主催団体のルールとして確認したもの。根拠 (オーナーの確認・公開文書)・
 *    適用範囲・確認日を持つ。確認していない項目は「未確認」のまま持つ。n01 の記録 (ダーツ種別) が合わなければ使わない。
 * 2. 利用者による指定: 公式ルールで決まらない項目を、利用者が選んだもの。初期値は「未確認」。
 *    既定ではその試合 (ゲーム) だけに保存する。利用者が選んだときだけ、同じシーズン・ディビジョン・
 *    ゲーム枠・形式 (開始点・人数) の全試合に共有する。ほかのシーズン・形式へは引き継がない。
 *
 * 01 Arrangement Support が評価できるのは Double Out・セパレートブルだけ (protocol v1)。入り方は前提に無いので:
 * - Leg の開始点が、ゲーム枠の開始点と違えば評価しない (別の形式の Leg にルールを当てはめない)。
 * - ストレートインと確かめられない試合は、開始点が 350 を超える Leg だけを評価する
 *   (350 以下から始まるラウンドは、そのサイドが得点した後 = 入った後にしか無いため)。
 * - 公式にダブルインの試合は、各サイドの最初の得点がダブルインで出せる点数か確かめ、出せなければ評価しない。
 */
import { useSyncExternalStore } from 'react';
import { slotsFor, type SeasonDocument, type SeasonSlot, type ThrowLeg } from '../matches/parse';

export type OutRule = 'double' | 'master' | 'single';
export type BullRule = 'separate' | 'fat';
export type InRule = 'straight' | 'double';

export const OUT_LABELS: Record<OutRule, string> = { double: 'ダブルアウト', master: 'マスターアウト', single: 'シングルアウト' };
export const BULL_LABELS: Record<BullRule, string> = { separate: 'セパレートブル', fat: 'ファットブル' };

/** The game a leg belongs to, as League Order read it from n01 (never from a title). */
export interface GameRuleContext {
  /** n01 の試合 ID (既定の、指定の適用範囲)。 */
  mid: string;
  leagueId: string | null;
  tournamentId: string | null;
  seasonTitle: string | null;
  /** `tournament/get` の `softdarts` (`null` = 記録なし)。 */
  softdarts: boolean | null;
  /** 対戦カードのディビジョン (`null` = 不明)。 */
  division: number | null;
  /** このゲームの枠 (そのディビジョンの日程の 1 ゲーム)。 */
  slot: Pick<SeasonSlot, 'schid' | 'label' | 'matchType' | 'startScore' | 'numPart'> | null;
  /** n01 がこのリーグに付けている JDO 大会の印 (`league/get` の `jdo`。`null` = 読んでいない・無い)。 */
  jdoEvent?: boolean | null;
}

/**
 * The game of a division's schedule, for `GameView` (the match id is added there). The slot is looked
 * up in the division's own schedule only: a game id of another division's schedule is not this game.
 */
export function seasonRuleContext(
  season: Pick<SeasonDocument, 'leagueId' | 'tournamentId' | 'title' | 'softdarts' | 'slots' | 'divisionSlots'>,
  schid: string | null,
  division: number | null,
): Omit<GameRuleContext, 'mid'> {
  const slot = schid ? (slotsFor(season, division).find((entry) => entry.schid === schid) ?? null) : null;
  return { leagueId: season.leagueId, tournamentId: season.tournamentId, seasonTitle: season.title, softdarts: season.softdarts ?? null, division, slot, jdoEvent: null };
}

/** One game format a rulebook names, with its in rule. */
export interface OfficialGame {
  label: string;
  startScore: number;
  numPart: number;
  in: InRule;
}

export interface OfficialRuleSource {
  id: string;
  organization: string;
  /** 上がり方・ブルの根拠: 公開文書か、オーナー (主催団体の規則を知る運営者) の確認か。 */
  basis: 'document' | 'owner';
  /** 確認した文書 (入り方など、文書で確かめた項目の出典)。 */
  documents: { title: string; url: string; revised: string }[];
  /** 確認した日 (YYYY-MM-DD)。 */
  checkedOn: string;
  /** 対象の n01 リーグ (`jdoEvents` のときは `null`)。 */
  leagueId: string | null;
  /** n01 が JDO 大会の印 (`jdo`) を付けたリーグすべて。 */
  jdoEvents?: true;
  /** 対象のシーズン (tdid → n01 の表示名)。`null` = そのリーグの全シーズン。 */
  seasons: Readonly<Record<string, string>> | null;
  softdarts: false;
  /** 入り方を確かめたゲーム形式 (ここに無い形式も対象。その入り方は未確認)。 */
  games: readonly OfficialGame[];
  /** 確認した上がり方 (`null` = 未確認: 利用者の指定が要る)。 */
  out: OutRule | null;
  /** 確認したブルの得点 (`null` = 未確認: 利用者の指定が要る)。 */
  bull: BullRule | null;
  /** 根拠 (確認の内容・条文の抜粋)。 */
  quotes: readonly string[];
}

const TDO_DOCUMENTS = [
  { title: 'TDOリーグ競技規則 (第4版)', url: 'https://www.tokyodarts.org/html/download/tdo_league_rule_v4.pdf', revised: '2017-06-29' },
  { title: 'TDOパブリーグ規約 (第4版)', url: 'https://www.tokyodarts.org/html/download/tdo_kiyaku.pdf', revised: '2017-06-29' },
];
const OWNER = 'オーナーの確認 (2026-12-13):「JDO も TDO も TDA もすべてセパレートブル・ダブルアウト」、ATDO も同じ';

/**
 * 公式ルール表。主催団体のルールとして確認したものだけを置く。上がり方・ブルは 2026-12-13 にオーナーが
 * ATDO・TDO・TDA・JDO とも「セパレートブル・ダブルアウト」と確認した (全シーズン・スティールの 01)。
 * 入り方は文書で確かめたものだけ (TDO)。ほかは未確認として扱う (開始点が 350 を超える Leg だけ評価)。
 */
export const OFFICIAL_RULES: readonly OfficialRuleSource[] = [
  {
    id: 'atdo-owner-2026-12-13',
    organization: 'ATDO',
    basis: 'owner',
    documents: [],
    checkedOn: '2026-12-13',
    leagueId: 'lg_l3hI_3397',
    seasons: null,
    softdarts: false,
    games: [],
    out: 'double',
    bull: 'separate',
    quotes: [OWNER],
  },
  {
    id: 'tdo-owner-2026-12-13',
    organization: 'TDO (東京ダーツオーガニゼイション)',
    basis: 'owner',
    documents: TDO_DOCUMENTS,
    checkedOn: '2026-12-13',
    leagueId: 'lg_3qgW_6619',
    seasons: null,
    softdarts: false,
    // 入り方は競技規則 第8条1 と規約 第7条1 (2026-12-13 に PDF で確認)。
    games: [
      { label: 'チームゲーム 1001', startScore: 1001, numPart: 4, in: 'straight' },
      { label: 'ダブルスゲーム 501', startScore: 501, numPart: 2, in: 'double' },
      { label: 'シングルスゲーム 501', startScore: 501, numPart: 1, in: 'straight' },
    ],
    out: 'double',
    bull: 'separate',
    quotes: [
      OWNER,
      '競技規則 第8条1「レッグのスタートは、チームゲームおよびシングルスがストレートスタート、ダブルスがダブルスタートとする。」',
      '競技規則 第9条1「レッグのフィニッシュはダブルのエリアにダーツを刺して残点数を０にしなければならない。」',
      '規約 第7条1「チームゲーム：１００１…ストレートスタート･ダブルアウト」「ダブルスゲーム：５０１…ダブルスタート･ダブルアウト」「シングルスゲーム：５０１…ストレートスタート･ダブルアウト」',
    ],
  },
  {
    id: 'tda-owner-2026-12-13',
    organization: 'TDA',
    basis: 'owner',
    documents: [],
    checkedOn: '2026-12-13',
    leagueId: 'lg_Ev9v_7379',
    seasons: null,
    softdarts: false,
    games: [],
    out: 'double',
    bull: 'separate',
    quotes: [OWNER],
  },
  {
    id: 'jdo-owner-2026-12-13',
    organization: 'JDO (n01 の JDO 大会の印があるリーグ)',
    basis: 'owner',
    documents: [],
    checkedOn: '2026-12-13',
    leagueId: null,
    jdoEvents: true,
    seasons: null,
    softdarts: false,
    games: [],
    out: 'double',
    bull: 'separate',
    quotes: [OWNER, 'JDO の大会は n01 の `league/get` の `jdo` (年度) で見分ける (タイトルからは判断しない)。'],
  },
];

// --------------------------------------------------------------------------- the verdict

export interface UserRules {
  out: OutRule | null;
  bull: BullRule | null;
  /** 保存ごとに新しい ID: 同じ値を選び直しても、別の評価になる (前の応答を使い回さない)。 */
  rev: string;
}

export interface RuleScope {
  key: string;
  /** 利用者に見せる適用範囲。 */
  label: string;
}

/** The part of the rules an official rulebook settles for this game (its out rule, say), when it names the game. */
export interface OfficialPart {
  source: OfficialRuleSource;
  /** The game format whose in rule the source names (`null`: not named, the in rule is unknown). */
  game: OfficialGame | null;
}

export type RuleVerdict =
  | { kind: 'official'; source: OfficialRuleSource; game: OfficialGame | null }
  /** `official`: the items the rulebook settles (the rest are the user's). */
  | { kind: 'user'; rules: UserRules; out: 'double'; bull: 'separate'; scope: RuleScope; official: OfficialPart | null }
  /** `PARTIAL`: the rulebook names the game but not every item; `scope`: where the partial choice is stored. */
  | { kind: 'unknown'; reason: 'NO_SOURCE' | 'CONFLICT' | 'PARTIAL'; note: string; official: OfficialPart | null; partial: UserRules | null; scope: RuleScope | null }
  | { kind: 'unsupported'; by: 'official' | 'user'; out: OutRule | null; bull: BullRule | null; source: OfficialRuleSource | null; official: OfficialPart | null; scope: RuleScope | null };

/** Where a choice can be stored: this game alone (the default), or every game of the same format of the season's division. */
export function ruleScopes(context: GameRuleContext, sources: readonly OfficialRuleSource[] = OFFICIAL_RULES): { match: RuleScope | null; shared: RuleScope | null } {
  const match = context.mid ? { key: `match:${context.mid}`, label: 'この試合 (ゲーム) だけ' } : null;
  const slot = context.slot;
  // A game the rulebook contradicts is chosen for alone: a shared choice would carry over to it unseen.
  const found = officialFor(context, sources);
  const shared =
    !(found && 'conflict' in found) && context.tournamentId && slot && slot.matchType === '01' && slot.startScore !== null
      ? {
          key: `season:${context.tournamentId}:${context.division ?? '-'}:${slot.schid}:${slot.startScore}:${slot.numPart}`,
          label: `${context.seasonTitle ?? 'このシーズン'}${context.division !== null ? ` ・ ディビジョン ${context.division + 1}` : ''} ・ ${slot.label} (${slot.startScore}・${slot.numPart} 人) の全試合`,
        }
      : null;
  return { match, shared };
}

function officialFor(context: GameRuleContext, sources: readonly OfficialRuleSource[]): OfficialPart | { source: OfficialRuleSource; conflict: string } | null {
  const matching = sources.filter(
    (entry) =>
      (entry.leagueId !== null ? entry.leagueId === context.leagueId : entry.jdoEvents === true && context.jdoEvent === true) &&
      (entry.seasons === null || (context.tournamentId !== null && Object.hasOwn(entry.seasons, context.tournamentId))),
  );
  const source = matching[0];
  if (!source) return null;
  if (matching.length > 1) return { source, conflict: 'この試合に当てはまる公式ルールが複数あり、どれに従うか確定できないため、公式ルールを適用できません。' };
  if (context.softdarts !== source.softdarts) return { source, conflict: 'n01 のダーツ種別 (スティール / ソフト) を公式ルール (スティール) と照合できないため、公式ルールを適用できません。' };
  const slot = context.slot;
  if (slot && slot.matchType !== '01') return { source, conflict: 'このゲームは 01 ではないため、公式ルールを適用できません。' };
  const game = slot ? (source.games.find((entry) => entry.startScore === slot.startScore && entry.numPart === slot.numPart) ?? null) : null;
  return { source, game };
}

export function resolveRules(context: GameRuleContext, stored: ReadonlyMap<string, UserRules>, sources: readonly OfficialRuleSource[] = OFFICIAL_RULES): RuleVerdict {
  const found = officialFor(context, sources);
  const official = found && 'game' in found ? found : null;
  const fixedOut = official?.source.out ?? null;
  const fixedBull = official?.source.bull ?? null;
  if (official && ((fixedOut !== null && fixedOut !== 'double') || (fixedBull !== null && fixedBull !== 'separate'))) {
    return { kind: 'unsupported', by: 'official', out: fixedOut, bull: fixedBull, source: official.source, official, scope: null };
  }
  if (official && fixedOut && fixedBull) return { kind: 'official', source: official.source, game: official.game };
  // The game's own choice first, then the one shared with its format.
  const { match, shared } = ruleScopes(context, sources);
  const own = match ? stored.get(match.key) : undefined;
  const common = !own && shared ? stored.get(shared.key) : undefined;
  const chosen = own ?? common ?? null;
  const scope = own ? match : common ? shared : null;
  const out = fixedOut ?? chosen?.out ?? null;
  const bull = fixedBull ?? chosen?.bull ?? null;
  if (chosen && scope && out && bull) {
    if (out !== 'double' || bull !== 'separate') return { kind: 'unsupported', by: 'user', out, bull, source: null, official, scope };
    return { kind: 'user', rules: chosen, out, bull, scope, official };
  }
  if (official) {
    const settled = [fixedOut ? OUT_LABELS[fixedOut] : null, fixedBull ? BULL_LABELS[fixedBull] : null].filter(Boolean).join('・');
    const missing = [fixedOut ? null : '上がり方', fixedBull ? null : 'ブルの得点 (セパレート / ファット)'].filter(Boolean).join('と');
    return { kind: 'unknown', reason: 'PARTIAL', note: `公式ルールとして確認できたのは「${settled}」までで、${missing}は確認できていません。`, official, partial: chosen, scope };
  }
  const conflict = found && 'conflict' in found ? found.conflict : null;
  const note = conflict ?? 'n01 の記録には上がり方とブルのルールが無く、この試合の公式ルールも確認できていません。';
  return { kind: 'unknown', reason: conflict ? 'CONFLICT' : 'NO_SOURCE', note, official: null, partial: chosen, scope };
}

const SINGLE_DART = new Set<number>([0, 25, 50]);
for (let n = 1; n <= 20; n += 1) [n, 2 * n, 3 * n].forEach((score) => SINGLE_DART.add(score));
/** What a double-in visit can score: a double (or the inner bull) first, then up to two darts. */
const DOUBLE_IN_VISIT = new Set<number>();
for (const opener of [...Array.from({ length: 20 }, (_, i) => 2 * (i + 1)), 50]) for (const a of SINGLE_DART) for (const b of SINGLE_DART) DOUBLE_IN_VISIT.add(opener + a + b);

/**
 * Whether each side's first scoring visit could have been scored under double-in. A side whose record
 * misses a round before its first score is not judged here (its later visits are skipped as GAP).
 */
export function doubleInConsistent(leg: Pick<ThrowLeg, 'throws'>): boolean {
  for (const side of [0, 1] as const) {
    const rows = leg.throws.filter((row) => row.kind === '01' && row.side === side) as Extract<ThrowLeg['throws'][number], { kind: '01' }>[];
    const first = rows.filter((row) => row.score > 0).reduce<number | null>((min, row) => (min === null || row.round < min ? row.round : min), null);
    if (first === null) continue;
    // After a missing round the first score is not known (that side's visits are skipped anyway).
    const rounds = new Set(rows.map((row) => row.round));
    if (!Array.from({ length: first }, (_, i) => i + 1).every((round) => rounds.has(round))) continue;
    if (rows.some((row) => row.round === first && row.score > 0 && !DOUBLE_IN_VISIT.has(row.score))) return false;
  }
  return true;
}

/**
 * 評価してよいときは評価の鍵 (ルールが変われば変わる)、だめなら理由。Leg の開始点はゲーム枠と同じでなければならず、
 * ストレートインと確かめられないときは開始点が 350 を超える Leg だけ、公式にダブルインなら最初の得点も確かめる。
 */
export function evaluationGate(verdict: RuleVerdict, context: GameRuleContext | null, leg: Pick<ThrowLeg, 'start' | 'throws'>): { key: string } | { blocked: string } {
  if (verdict.kind !== 'official' && verdict.kind !== 'user') {
    return { blocked: verdict.kind === 'unsupported' ? '01 Arrangement Support が評価できるのは、ダブルアウト・セパレートブルの試合だけです。' : verdict.note };
  }
  const expected = context?.slot?.startScore ?? null;
  if (expected !== null && leg.start && leg.start.some((start) => start !== expected)) {
    return { blocked: `この Leg の開始点 (${leg.start.join('・')}) がゲーム枠の開始点 (${expected}) と一致しないため、ルールを当てはめられず評価しません。` };
  }
  const game = verdict.kind === 'official' ? verdict.game : (verdict.official?.game ?? null);
  if (game?.in !== 'straight') {
    if (!(leg.start && leg.start.every((start) => start > 350))) {
      return {
        blocked:
          game?.in === 'double'
            ? 'このゲームはダブルイン (公式ルール) で、開始点が 350 以下のため評価しません (ダブルインでは、評価する残し方の前提が変わります)。'
            : 'このゲームは入り方 (ストレートイン) を確認できず、開始点が 350 以下のため評価しません (ダブルインでは、評価する残し方の前提が変わります)。',
      };
    }
    if (game?.in === 'double' && !doubleInConsistent(leg)) {
      return { blocked: '最初の得点が、ダブルイン (公式ルール) では出せない点数として記録されています。記録とルールが合わないため、この Leg は評価しません。' };
    }
  }
  return { key: verdict.kind === 'official' ? `o-${verdict.source.id}` : `u-${verdict.rules.rev}` };
}

// --------------------------------------------------------------------------- the user's choices

/**
 * 利用者による指定。チームのデータ・JSON バックアップには含めず、この端末の localStorage にだけ保存する
 * (アレンジ評価の表示設定と同じ)。読めない値は捨てる (未確認に戻る)。
 */
export const MATCH_RULES_STORAGE_KEY = 'league-order:arrange-rules';

const OUTS = new Set<string>(['double', 'master', 'single']);
const BULLS = new Set<string>(['separate', 'fat']);
const KEY = /^(season:[^:]+:(-|\d+):[^:]+:\d+:\d+|match:[^:]+)$/u;
const REV = /^[0-9a-f]{16}$/u;
const listeners = new Set<() => void>();
/**
 * このタブで保存できなかった指定 (`null` = 解除)。キーごとに保存済みの値へ重ね、次に保存できたときに書き込む。
 * `base` は変更したときの保存済みの値の `rev`: 別のタブがそのキーを書き換えていたら、そちらを残す (重ねない)。
 */
const pending = new Map<string, { value: UserRules | null; base: string | null }>();
let cachedRaw: string | null | undefined;
let cachedPending = -1;
let pendingVersion = 0;
let cached: ReadonlyMap<string, UserRules> = new Map();

function storage(): Storage | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
}

function newRev(): string {
  const words = crypto.getRandomValues(new Uint32Array(2));
  return Array.from(words, (word) => word.toString(16).padStart(8, '0')).join('');
}

export function parseStoredRules(raw: string | null): Map<string, UserRules> {
  const out = new Map<string, UserRules>();
  if (!raw) return out;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return out;
  }
  if (typeof value !== 'object' || value === null || (value as { version?: unknown }).version !== 2) return out;
  const scopes = (value as { scopes?: unknown }).scopes;
  if (typeof scopes !== 'object' || scopes === null || Array.isArray(scopes)) return out;
  for (const [key, entry] of Object.entries(scopes as Record<string, unknown>)) {
    if (!KEY.test(key) || typeof entry !== 'object' || entry === null) continue;
    const { out: o, bull: b, rev } = entry as Record<string, unknown>;
    if (!(o === null || (typeof o === 'string' && OUTS.has(o))) || !(b === null || (typeof b === 'string' && BULLS.has(b))) || typeof rev !== 'string' || !REV.test(rev)) continue;
    if (o === null && b === null) continue;
    out.set(key, { out: o as OutRule | null, bull: b as BullRule | null, rev });
  }
  return out;
}

function readRaw(): string | null {
  try {
    return storage()?.getItem(MATCH_RULES_STORAGE_KEY) ?? null;
  } catch {
    return null;
  }
}

export function readStoredRules(): ReadonlyMap<string, UserRules> {
  const raw = readRaw();
  if (raw !== cachedRaw || cachedPending !== pendingVersion) {
    const next = parseStoredRules(raw);
    for (const [key, { value, base }] of pending) {
      if ((next.get(key)?.rev ?? null) !== base) continue; // changed in another tab since: that stays
      if (value) next.set(key, value);
      else next.delete(key);
    }
    cachedRaw = raw;
    cachedPending = pendingVersion;
    cached = next;
  }
  return cached;
}

/**
 * 指定を保存する (値が `null`、または上がり方・ブルとも `null` なら解除)。保存できたら true。
 * 保存できなければ、このタブだけで反映し (キーごと)、false を返す: 画面はそのことを伝える。
 */
export function saveUserRules(changes: ReadonlyArray<readonly [string, { out: OutRule | null; bull: BullRule | null } | null]>): boolean {
  const saved0 = parseStoredRules(readRaw());
  for (const [key, rules] of changes) {
    const base = pending.get(key)?.base ?? saved0.get(key)?.rev ?? null;
    pending.set(key, { value: rules && (rules.out !== null || rules.bull !== null) ? { out: rules.out, bull: rules.bull, rev: newRev() } : null, base });
  }
  pendingVersion += 1;
  const next = new Map(readStoredRules());
  const store = storage();
  let saved = false;
  try {
    store?.setItem(MATCH_RULES_STORAGE_KEY, JSON.stringify({ version: 2, scopes: Object.fromEntries(next) }));
    saved = store !== null;
  } catch {
    saved = false;
  }
  if (saved) {
    pending.clear();
    pendingVersion += 1;
  }
  for (const listener of [...listeners]) listener();
  return saved;
}

/** Whether a choice for this scope is held in this tab only (its save failed). */
export function isUnsaved(scopeKey: string): boolean {
  const entry = pending.get(scopeKey);
  return entry !== undefined && (parseStoredRules(readRaw()).get(scopeKey)?.rev ?? null) === entry.base;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  const onStorage = (event: StorageEvent): void => {
    if (event.key === MATCH_RULES_STORAGE_KEY || event.key === null) listener();
  };
  window.addEventListener('storage', onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', onStorage);
  };
}

const EMPTY: ReadonlyMap<string, UserRules> = new Map();

export function useStoredRules(): ReadonlyMap<string, UserRules> {
  return useSyncExternalStore(subscribe, readStoredRules, () => EMPTY);
}

/** For tests: forget what this tab could not save. */
export function resetStoredRulesForTests(): void {
  pending.clear();
  pendingVersion += 1;
  cachedRaw = undefined;
  cached = new Map();
}
