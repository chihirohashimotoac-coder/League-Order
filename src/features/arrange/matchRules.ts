/**
 * 試合のルール (上がり方・ブル) を、アレンジ評価の前に確かめる (docs/ARRANGE_INTEGRATION.md §4.1)。
 *
 * n01 の記録には上がり方とブルのルールが無いので、ルールは次の 2 つからだけ決める。推測はしない。
 * 1. 公式ルール (`OFFICIAL_RULES`): 主催団体の公開文書で確かめたリーグ・シーズン・ゲーム形式だけ。
 *    出典・適用範囲・確認日を持つ。n01 の記録 (ダーツ種別・ゲームの形式) が文書と合わなければ使わない。
 * 2. 利用者による指定: 公式ルールで決まらない試合で、利用者が選んだもの。初期値は「未確認」。
 *    シーズン × ゲーム枠 (シーズンの無い試合はその試合だけ) に保存し、ほかのシーズン・ゲームへは引き継がない。
 *
 * 01 Arrangement Support が評価できるのは Double Out・セパレートブルだけ (protocol v1)。入り方 (ダブルイン) は
 * 前提に無いので、ストレートインと確かめられない試合は、開始点が 350 を超える Leg だけを評価する
 * (350 以下から始まるラウンドは、そのサイドが得点した後 = 入った後にしか無いため)。
 */
import { useSyncExternalStore } from 'react';
import type { SeasonDocument, SeasonSlot } from '../matches/parse';

export type OutRule = 'double' | 'master' | 'single';
export type BullRule = 'separate' | 'fat';
export type InRule = 'straight' | 'double';

export const OUT_LABELS: Record<OutRule, string> = { double: 'ダブルアウト', master: 'マスターアウト', single: 'シングルアウト' };
export const BULL_LABELS: Record<BullRule, string> = { separate: 'セパレートブル', fat: 'ファットブル' };

/** The game a leg belongs to, as League Order read it from n01 (never from a title). */
export interface GameRuleContext {
  /** n01 の試合 ID (シーズンの無い試合の、指定の適用範囲)。 */
  mid: string;
  leagueId: string | null;
  tournamentId: string | null;
  seasonTitle: string | null;
  /** `tournament/get` の `softdarts` (`null` = 記録なし)。 */
  softdarts: boolean | null;
  /** このゲームの枠 (シーズンの日程の 1 ゲーム)。 */
  slot: Pick<SeasonSlot, 'schid' | 'label' | 'matchType' | 'startScore' | 'numPart'> | null;
}

/** The game of a season's schedule, for `GameView` (the match id is added there). */
export function seasonRuleContext(season: Pick<SeasonDocument, 'leagueId' | 'tournamentId' | 'title' | 'softdarts'>, slot: GameRuleContext['slot']): Omit<GameRuleContext, 'mid'> {
  return { leagueId: season.leagueId, tournamentId: season.tournamentId, seasonTitle: season.title, softdarts: season.softdarts ?? null, slot };
}

/** One game format a rulebook names, with its in rule. */
interface OfficialGame {
  label: string;
  startScore: number;
  numPart: number;
  in: InRule;
}

export interface OfficialRuleSource {
  id: string;
  organization: string;
  /** 文書名と版。 */
  documents: { title: string; url: string; revised: string }[];
  /** 出典を確認した日 (YYYY-MM-DD)。 */
  checkedOn: string;
  leagueId: string;
  /** 文書の形式と n01 の日程が一致することを確かめたシーズン (tdid → n01 の表示名)。 */
  seasons: Readonly<Record<string, string>>;
  softdarts: false;
  games: readonly OfficialGame[];
  out: OutRule;
  bull: BullRule;
  /** 根拠の条文 (原文の抜粋)。 */
  basis: readonly string[];
}

/**
 * 公式ルール表。公開文書で確かめたものだけを置く。ATDO・TDA は 2026-12-13 時点でリーグ規則の公開文書を
 * 確認できなかったため載せない (手動指定で評価できる)。新しいシーズンは、文書の版と n01 の日程を確かめてから足す。
 */
export const OFFICIAL_RULES: readonly OfficialRuleSource[] = [
  {
    id: 'tdo-pub-league-v4',
    organization: 'TDO (東京ダーツオーガニゼイション)',
    documents: [
      { title: 'TDOリーグ競技規則 (第4版)', url: 'https://www.tokyodarts.org/html/download/tdo_league_rule_v4.pdf', revised: '2017-06-29' },
      { title: 'TDOパブリーグ規約 (第4版)', url: 'https://www.tokyodarts.org/html/download/tdo_kiyaku.pdf', revised: '2017-06-29' },
    ],
    checkedOn: '2026-12-13',
    leagueId: 'lg_3qgW_6619',
    seasons: {
      t_sJo6_5442: 'TDO 2025-2nd Season (Test運用)',
      t_Kny6_0292: 'TDO 2025/3rd',
      t_AMdg_3124: 'TDO 2025/4th',
      t_NHzT_6218: 'TDO 2026/1st',
      t_q428_0541: 'TDO 2026/2nd',
      t_i3FQ_9507: 'TDO 2026/3rd',
      t_AGFj_0259: 'TDO 2026/4th',
    },
    softdarts: false,
    games: [
      { label: 'チームゲーム 1001', startScore: 1001, numPart: 4, in: 'straight' },
      { label: 'ダブルスゲーム 501', startScore: 501, numPart: 2, in: 'double' },
      { label: 'シングルスゲーム 501', startScore: 501, numPart: 1, in: 'straight' },
    ],
    out: 'double',
    bull: 'separate',
    basis: [
      '競技規則 第1条1「このルールはＴＤＯ主催のパブリーグに適用され…」',
      '競技規則 第2条2「ダーツボードはブリッスルダーツボードを使用する。」',
      '競技規則 第9条1「レッグのフィニッシュはダブルのエリアにダーツを刺して残点数を０にしなければならない。」',
      '競技規則 第7条8「残点数より多い得点、ダブルエリア以外で残点数が０点、または残点数が１点になった場合、バーストとなり…」',
      '競技規則 第8条1・2「…ダブルスがダブルスタートとする。」「ダブルスタートはダブルリングおよびダブルブルにダーツが刺さらなければ得点にならない。」(ダブルブルをダブルとし、インナーブル・アウターブルを区別する: 第6条6)',
      '規約 第7条1「チームゲーム：１００１…ストレートスタート･ダブルアウト」「ダブルスゲーム：５０１…ダブルスタート･ダブルアウト」「シングルスゲーム：５０１…ストレートスタート･ダブルアウト」',
    ],
  },
];

// --------------------------------------------------------------------------- the verdict

export interface UserRules {
  out: OutRule | null;
  bull: BullRule | null;
  /** When it was chosen (UNIX ms): a new choice is a new evaluation even with the same values. */
  savedAt: number;
}

export interface RuleScope {
  key: string;
  /** 利用者に見せる適用範囲。 */
  label: string;
}

export type RuleVerdict =
  | { kind: 'official'; source: OfficialRuleSource; game: OfficialGame; scope: RuleScope | null }
  | { kind: 'user'; rules: UserRules & { out: OutRule; bull: BullRule }; scope: RuleScope }
  | { kind: 'unknown'; reason: 'NO_SOURCE' | 'CONFLICT'; note: string; scope: RuleScope | null; partial: UserRules | null }
  | { kind: 'unsupported'; by: 'official' | 'user'; out: OutRule; bull: BullRule; scope: RuleScope | null; source: OfficialRuleSource | null };

/** シーズンの日程にあるゲームはシーズン × ゲーム枠、ほかはその試合だけ。 */
export function scopeOf(context: GameRuleContext): RuleScope | null {
  if (context.tournamentId && context.slot) {
    return { key: `season:${context.tournamentId}:${context.slot.schid}`, label: `${context.seasonTitle ?? 'このシーズン'} ・ ${context.slot.label} (このシーズンのこのゲーム枠の全試合)` };
  }
  return context.mid ? { key: `match:${context.mid}`, label: 'この試合 (ゲーム) だけ' } : null;
}

function officialFor(context: GameRuleContext): { source: OfficialRuleSource; game: OfficialGame } | { source: OfficialRuleSource; conflict: string } | null {
  const source = OFFICIAL_RULES.find((entry) => entry.leagueId === context.leagueId && context.tournamentId !== null && Object.hasOwn(entry.seasons, context.tournamentId));
  if (!source) return null;
  if (context.softdarts !== source.softdarts) return { source, conflict: 'n01 のダーツ種別が公式文書 (スティール) と一致しないため、公式ルールを適用できません。' };
  const slot = context.slot;
  const game = slot && slot.matchType === '01' ? source.games.find((entry) => entry.startScore === slot.startScore && entry.numPart === slot.numPart) : undefined;
  if (!game) return { source, conflict: 'このゲームの形式 (開始点・人数) が公式文書の試合形式と一致しないため、公式ルールを適用できません。' };
  return { source, game };
}

export function resolveRules(context: GameRuleContext, stored: ReadonlyMap<string, UserRules>): RuleVerdict {
  const scope = scopeOf(context);
  const official = officialFor(context);
  if (official && 'game' in official) {
    return official.source.out === 'double' && official.source.bull === 'separate'
      ? { kind: 'official', source: official.source, game: official.game, scope }
      : { kind: 'unsupported', by: 'official', out: official.source.out, bull: official.source.bull, scope, source: official.source };
  }
  const user = scope ? (stored.get(scope.key) ?? null) : null;
  if (user && user.out && user.bull) {
    if (user.out !== 'double' || user.bull !== 'separate') return { kind: 'unsupported', by: 'user', out: user.out, bull: user.bull, scope: scope!, source: null };
    return { kind: 'user', rules: { ...user, out: user.out, bull: user.bull }, scope: scope! };
  }
  const note = official ? official.conflict : 'n01 の記録には上がり方とブルのルールが無く、この試合の公式ルールも確認できていません。';
  return { kind: 'unknown', reason: official ? 'CONFLICT' : 'NO_SOURCE', note, scope, partial: user };
}

/**
 * 評価してよいときは評価の鍵 (ルールが変われば変わる)、だめなら理由。開始点が 350 以下の Leg は、
 * ストレートインと確かめられたときだけ評価する。
 */
export function evaluationGate(verdict: RuleVerdict, legStart: readonly number[] | null): { key: string } | { blocked: string } {
  if (verdict.kind === 'official' || verdict.kind === 'user') {
    const straightIn = verdict.kind === 'official' && verdict.game.in === 'straight';
    if (!straightIn && !(legStart && legStart.length === 2 && legStart.every((start) => start > 350))) {
      return { blocked: 'このゲームは入り方 (ストレートイン) を確認できず、開始点が 350 以下のため評価しません (ダブルインでは、評価する残し方の前提が変わります)。' };
    }
    return { key: verdict.kind === 'official' ? `o-${verdict.source.id}` : `u-${verdict.rules.savedAt.toString(36)}` };
  }
  return { blocked: verdict.kind === 'unsupported' ? '01 Arrangement Support が評価できるのは、ダブルアウト・セパレートブルの試合だけです。' : verdict.note };
}

// --------------------------------------------------------------------------- the user's choices

/**
 * 利用者による指定。チームのデータ・JSON バックアップには含めず、この端末の localStorage にだけ保存する
 * (アレンジ評価の表示設定と同じ)。読めない値は捨てる (未確認に戻る)。
 */
export const MATCH_RULES_STORAGE_KEY = 'league-order:arrange-rules';

const OUTS = new Set<string>(['double', 'master', 'single']);
const BULLS = new Set<string>(['separate', 'fat']);
const listeners = new Set<() => void>();
/** このタブで保存できなかった指定 (保存できない環境でも、このタブでは反映する)。 */
let memory: Map<string, UserRules> | null = null;
let cachedRaw: string | null | undefined;
let cached: ReadonlyMap<string, UserRules> = new Map();

function storage(): Storage | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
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
  if (typeof value !== 'object' || value === null || (value as { version?: unknown }).version !== 1) return out;
  const scopes = (value as { scopes?: unknown }).scopes;
  if (typeof scopes !== 'object' || scopes === null || Array.isArray(scopes)) return out;
  for (const [key, entry] of Object.entries(scopes as Record<string, unknown>)) {
    if (!/^(season:[^:]+:[^:]+|match:[^:]+)$/u.test(key) || typeof entry !== 'object' || entry === null) continue;
    const { out: o, bull: b, savedAt } = entry as Record<string, unknown>;
    if (!(o === null || (typeof o === 'string' && OUTS.has(o))) || !(b === null || (typeof b === 'string' && BULLS.has(b))) || !Number.isSafeInteger(savedAt)) continue;
    if (o === null && b === null) continue;
    out.set(key, { out: o as OutRule | null, bull: b as BullRule | null, savedAt: savedAt as number });
  }
  return out;
}

export function readStoredRules(): ReadonlyMap<string, UserRules> {
  if (memory) return memory;
  let raw: string | null = null;
  try {
    raw = storage()?.getItem(MATCH_RULES_STORAGE_KEY) ?? null;
  } catch {
    raw = null;
  }
  if (raw !== cachedRaw) {
    cachedRaw = raw;
    cached = parseStoredRules(raw);
  }
  return cached;
}

/** 指定を保存する (`out`・`bull` とも `null` なら解除)。保存できたら true。 */
export function saveUserRules(scopeKey: string, out: OutRule | null, bull: BullRule | null, now: number = Date.now()): boolean {
  const next = new Map(readStoredRules());
  if (out === null && bull === null) next.delete(scopeKey);
  else next.set(scopeKey, { out, bull, savedAt: now });
  const store = storage();
  let saved = false;
  try {
    store?.setItem(MATCH_RULES_STORAGE_KEY, JSON.stringify({ version: 1, scopes: Object.fromEntries(next) }));
    saved = store !== null;
  } catch {
    saved = false;
  }
  memory = saved ? null : next;
  for (const listener of [...listeners]) listener();
  return saved;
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
  memory = null;
  cachedRaw = undefined;
  cached = new Map();
}
