/**
 * 試合のルール (上がり方・ブル・入り方) を、アレンジ評価の前に決める (docs/ARRANGE_INTEGRATION.md §4.1)。
 *
 * アレンジ評価のスコア履歴は、すべて n01 の公開 API (`match/get`・`match/throws`) から読む。n01 の記録には
 * 上がり方・ブル・入り方の項目が無い。そこで、上がり方とブルは次の順に決める (上が優先)。
 * 1. 試合に紐づく明示的な情報: ゲーム枠が 01 でない (記録と矛盾) → 判定不能。
 * 2. 主催団体のルールとしてオーナーが確認したリーグ (`OWNER_CONFIRMED`、ダブルアウト・セパレートブル)。
 * 3. 利用者による指定 (その試合だけ。この端末に保存)。
 * 4. 標準評価条件: n01 の 01 ゲームはダブルアウト・セパレートブルとして評価する (League Order の製品仕様。
 *    n01 の公式仕様ではない)。大会がソフトダーツ (`softdarts`) なら使わない (ファットブルなどがありうる)。
 * 5. どれにも当たらない (スコア履歴の取得元が分からない・ソフトダーツ) → 判定不能。
 *
 * 入り方は上がり方・ブルと別に決める (`inRuleOf`)。文書で確かめた範囲 (TDO の 7 シーズン・3 形式) だけを
 * 使い、それ以外は「不明」。入り方が分からなくても、入った後のラウンドは評価する (`review.ts`)。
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
  /** n01 の試合 ID (利用者の指定の適用範囲)。 */
  mid: string | null;
  /** スコア履歴の取得元。`GameView` は n01 の API からだけ読むので `'n01'`。`null` = 不明。 */
  source: 'n01' | null;
  leagueId: string | null;
  tournamentId: string | null;
  /** `tournament/get` の `softdarts` (`null` = 大会が無い・記録なし)。 */
  softdarts: boolean | null;
  /** このゲームの枠 (対戦カードのディビジョンの日程の 1 ゲーム。`null` = 不明)。 */
  slot: Pick<SeasonSlot, 'schid' | 'matchType' | 'startScore' | 'numPart'> | null;
}

/** No game information at all: only where the record came from. */
export const N01_GAME: Omit<GameRuleContext, 'mid'> = { source: 'n01', leagueId: null, tournamentId: null, softdarts: null, slot: null };

/**
 * The season part of a game's context. The slot is looked up in the division's own schedule only:
 * a game id of another division's schedule is not this game.
 */
export function seasonRuleContext(
  season: Pick<SeasonDocument, 'leagueId' | 'tournamentId' | 'softdarts' | 'slots' | 'divisionSlots'>,
  schid: string | null,
  division: number | null,
): Omit<GameRuleContext, 'mid'> {
  const slot = schid ? (slotsFor(season, division).find((entry) => entry.schid === schid) ?? null) : null;
  return { source: 'n01', leagueId: season.leagueId, tournamentId: season.tournamentId, softdarts: season.softdarts ?? null, slot };
}

// --------------------------------------------------------------------------- confirmed rules

/** 主催団体のルールとして、オーナーが「ダブルアウト・セパレートブル」と確認したリーグ (公式文書による確認ではない)。 */
export const OWNER_CONFIRMED: Readonly<Record<string, string>> = {
  lg_l3hI_3397: 'ATDO',
  lg_3qgW_6619: 'TDO (東京ダーツオーガニゼイション)',
  lg_Ev9v_7379: 'TDA',
};
export const OWNER_CHECKED_ON = '2026-12-13';

export const TDO_DOCUMENTS = [
  { title: 'TDOリーグ競技規則 (第4版)', url: 'https://www.tokyodarts.org/html/download/tdo_league_rule_v4.pdf' },
  { title: 'TDOパブリーグ規約 (第4版)', url: 'https://www.tokyodarts.org/html/download/tdo_kiyaku.pdf' },
] as const;

/**
 * TDO の入り方 (競技規則 第8条1・規約 第7条1、2026-12-13 に PDF で確認)。規約の試合形式と n01 の日程が
 * 一致することを確かめたシーズンだけ (事務局の検証用大会などは含まない)。
 */
const TDO_IN_RULES = {
  leagueId: 'lg_3qgW_6619',
  seasons: new Set(['t_sJo6_5442', 't_Kny6_0292', 't_AMdg_3124', 't_NHzT_6218', 't_q428_0541', 't_i3FQ_9507', 't_AGFj_0259']),
  games: [
    { label: 'チームゲーム 1001', startScore: 1001, numPart: 4, in: 'straight' },
    { label: 'ダブルスゲーム 501', startScore: 501, numPart: 2, in: 'double' },
    { label: 'シングルスゲーム 501', startScore: 501, numPart: 1, in: 'straight' },
  ],
} as const;

/** The in rule the documents settle for this leg (its game format and both starts must be the documented ones), else `null` (unknown). */
export function inRuleOf(context: GameRuleContext | null, leg: Pick<ThrowLeg, 'start'>): { rule: InRule; label: string } | null {
  const slot = context?.slot;
  if (!context || !slot || slot.matchType !== '01' || context.leagueId !== TDO_IN_RULES.leagueId || !context.tournamentId || !TDO_IN_RULES.seasons.has(context.tournamentId)) return null;
  const game = TDO_IN_RULES.games.find((entry) => entry.startScore === slot.startScore && entry.numPart === slot.numPart);
  if (!game || !leg.start || leg.start.some((start) => start !== game.startScore)) return null;
  return { rule: game.in, label: game.label };
}

// --------------------------------------------------------------------------- the verdict

export interface UserRules {
  out: OutRule | null;
  bull: BullRule | null;
  /** 保存ごとに新しい ID: 選び直すと別の評価になる (前の応答を使い回さない)。 */
  rev: string;
}

export type RuleVerdict =
  | { kind: 'owner'; organization: string }
  | { kind: 'user'; rules: UserRules }
  /** `rules`: a partial choice of this game that settles nothing yet (shown in the picker, not used). */
  | { kind: 'standard'; rules: UserRules | null }
  | { kind: 'unsupported'; rules: UserRules }
  /** `choosable`: the user may settle it (not when the record itself contradicts a 01 game). `rules`: a partial choice. */
  | { kind: 'unknown'; note: string; choosable: boolean; rules: UserRules | null };

export const matchKey = (mid: string): string => `match:${mid}`;

export function resolveRules(context: GameRuleContext | null, stored: ReadonlyMap<string, UserRules>): RuleVerdict {
  if (!context) return { kind: 'unknown', note: 'この試合の情報が無く、ルールを確定できません。', choosable: false, rules: null };
  if (context.slot && context.slot.matchType !== '01') {
    return { kind: 'unknown', note: 'n01 の日程ではこのゲームが 01 ではないため、記録と矛盾します。', choosable: false, rules: null };
  }
  const organization = context.leagueId ? OWNER_CONFIRMED[context.leagueId] : undefined;
  if (organization && context.softdarts !== true) return { kind: 'owner', organization };
  const own = context.mid ? (stored.get(matchKey(context.mid)) ?? null) : null;
  if (own && ((own.out !== null && own.out !== 'double') || (own.bull !== null && own.bull !== 'separate'))) return { kind: 'unsupported', rules: own };
  if (own?.out && own.bull) return { kind: 'user', rules: own };
  const choosable = context.mid !== null;
  if (context.softdarts === true) {
    return { kind: 'unknown', note: 'ソフトダーツの大会 (n01 の設定) のため、標準のルール (ダブルアウト・セパレートブル) を当てはめられません。', choosable, rules: own };
  }
  if (context.source === 'n01') return { kind: 'standard', rules: own };
  return { kind: 'unknown', note: 'スコア履歴の取得元を確認できないため、ルールを確定できません。', choosable, rules: own };
}

/** The key the leg is evaluated under (`null`: not evaluated). A new choice or in rule is a new key: earlier answers are dropped. */
export function evaluationKey(verdict: RuleVerdict, inRule: InRule | null): string | null {
  if (verdict.kind === 'unknown' || verdict.kind === 'unsupported') return null;
  return `${verdict.kind === 'user' ? `u${verdict.rules.rev}` : 'std'}-${inRule ?? 'in?'}`;
}

// --------------------------------------------------------------------------- the user's choices

/**
 * 利用者による指定 (例外の試合だけ)。この端末の localStorage にだけ保存し、チームのデータ・JSON バックアップには
 * 含めない。保存は毎回、保存済みの値を読み直して、その試合のキーだけを書き換える (ほかの試合・ほかのタブの指定は
 * そのまま)。保存できなければ何も反映しない (保存されていない指定で評価しない)。
 */
export const MATCH_RULES_STORAGE_KEY = 'league-order:arrange-rules';

const OUTS = new Set<string>(['double', 'master', 'single']);
const BULLS = new Set<string>(['separate', 'fat']);
/** Only a game's own choice is read: the earlier shared keys (`season:…`) are dropped. */
const KEY = /^match:[^:]+$/u;
const REV = /^[0-9a-f]{16}$/u;
const listeners = new Set<() => void>();
let cachedRaw: string | null | undefined;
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

function otherFormat(raw: string): boolean {
  try {
    const value: unknown = JSON.parse(raw);
    return typeof value === 'object' && value !== null && (value as { version?: unknown }).version !== 2;
  } catch {
    return false;
  }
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
  if (raw !== cachedRaw) {
    cachedRaw = raw;
    cached = parseStoredRules(raw);
  }
  return cached;
}

/** この試合の指定を保存する (`null`、または両方 `null` なら解除)。保存できたら true。できなければ何も変えない。 */
export function saveUserRules(mid: string, rules: { out: OutRule | null; bull: BullRule | null } | null): boolean {
  const store = storage();
  if (!store) return false;
  try {
    const raw = store.getItem(MATCH_RULES_STORAGE_KEY);
    // Another version's format (a newer build in another tab, say) is not overwritten.
    if (raw && otherFormat(raw)) return false;
    const next = parseStoredRules(raw);
    if (rules && (rules.out !== null || rules.bull !== null)) next.set(matchKey(mid), { out: rules.out, bull: rules.bull, rev: newRev() });
    else next.delete(matchKey(mid));
    store.setItem(MATCH_RULES_STORAGE_KEY, JSON.stringify({ version: 2, scopes: Object.fromEntries(next) }));
  } catch {
    return false;
  }
  for (const listener of [...listeners]) listener();
  return true;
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
