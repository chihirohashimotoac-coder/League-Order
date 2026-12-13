/**
 * 試合のルール (上がり方・ブル・入り方) を、アレンジ評価の前に決める (docs/ARRANGE_INTEGRATION.md §4.1)。
 *
 * アレンジ評価のスコア履歴は、すべて n01 の公開 API (`match/get`・`match/throws`) から読む。n01 の記録には
 * 上がり方・ブル・入り方の項目が無い。そこで、上がり方とブルは次の順に決める (上が優先)。
 * 1. 試合に紐づく明示的な情報と記録の矛盾 (ゲーム枠が 01 でない・Leg の開始点がゲーム枠と違う) → 判定不能。
 * 2. 試合の情報を読み込み中 → 保留 (枠が分かるまで、利用者の指定も使わない)。
 * 3. 利用者による指定 (その試合だけ。例外のための手段)。取得に失敗したとき (保留・再取得) もこれは使う。
 * 4. 主催団体のルールとしてオーナーが確認したリーグ (`OWNER_CONFIRMED`、ダブルアウト・セパレートブル)。
 * 5. 標準評価条件: n01 の 01 ゲームはダブルアウト・セパレートブルとして評価する (League Order の製品仕様。
 *    n01 の公式仕様ではない)。大会がソフトダーツ (`softdarts`) なら使わない (ファットブルなどがありうる)。
 * 6. どれにも当たらない (スコア履歴の取得元が分からない・ソフトダーツ) → 判定不能。
 *
 * 入り方は上がり方・ブルと別に決める (`inRuleOf`)。文書で確かめた範囲 (TDO の 7 シーズン・3 形式) だけを
 * 使い、それ以外は「不明」。入り方が分からなくても、入った後のラウンドは評価する (`review.ts`)。
 */
import { useMemo, useSyncExternalStore } from 'react';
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
  /** 試合の情報 (大会・シーズン) を読み込み中 (`'loading'`) か、取得に失敗した (`'failed'`)。どちらも評価を保留する。 */
  held?: 'loading' | 'failed' | null;
  /** 取得に失敗したときの再取得。 */
  retry?: () => void;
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

/** `rules`: this game's own choice (a partial one is shown in the picker and not used). */
export type RuleVerdict = (
  | { kind: 'owner'; organization: string }
  | { kind: 'user' }
  | { kind: 'standard' }
  | { kind: 'unsupported' }
  /** `choosable`: the user may settle it (not when the record contradicts the game's own information). */
  | { kind: 'unknown'; note: string; choosable: boolean }
) & { rules: UserRules | null };

const HELD_NOTES = {
  loading: '試合の情報 (大会・シーズン) を読み込み中です。',
  failed: '試合の情報 (大会・シーズン) を取得できなかったため、評価を保留しています。',
} as const;

/**
 * The rules this leg is evaluated under. `own`: this game's choice (`useStoredRule`). `start`: the leg's
 * starts — a leg that does not start at its game slot's score is not that slot's game (the record and the
 * schedule disagree), so nothing is evaluated.
 */
export function resolveRules(context: GameRuleContext | null, own: UserRules | null, start: [number, number] | null = null): RuleVerdict {
  if (!context) return { kind: 'unknown', note: 'この試合の情報が無く、ルールを確定できません。', choosable: false, rules: null };
  const slot = context.slot;
  if (slot && slot.matchType !== '01') {
    return { kind: 'unknown', note: 'n01 の日程ではこのゲームが 01 ではないため、記録と矛盾します。', choosable: false, rules: null };
  }
  if (slot?.startScore != null && start && start.some((score) => score !== slot.startScore)) {
    return { kind: 'unknown', note: `この Leg の開始点 (${start.join('・')}) が、日程のゲーム枠の開始点 (${slot.startScore}) と合わないため、記録と矛盾します。`, choosable: false, rules: null };
  }
  const rules = context.mid ? own : null;
  // While the competition is read its slot is not known yet: a choice waits for it (the start check above).
  if (context.held === 'loading') return { kind: 'unknown', note: HELD_NOTES.loading, choosable: context.mid !== null, rules };
  if (rules && ((rules.out !== null && rules.out !== 'double') || (rules.bull !== null && rules.bull !== 'separate'))) return { kind: 'unsupported', rules };
  if (rules?.out && rules.bull) return { kind: 'user', rules };
  const choosable = context.mid !== null;
  if (context.held) return { kind: 'unknown', note: HELD_NOTES[context.held], choosable, rules };
  const organization = context.leagueId ? OWNER_CONFIRMED[context.leagueId] : undefined;
  if (organization && context.softdarts !== true) return { kind: 'owner', organization, rules };
  if (context.softdarts === true) {
    return { kind: 'unknown', note: 'ソフトダーツの大会 (n01 の設定) のため、標準のルール (ダブルアウト・セパレートブル) を当てはめられません。', choosable, rules };
  }
  if (context.source === 'n01') return { kind: 'standard', rules };
  return { kind: 'unknown', note: 'スコア履歴の取得元を確認できないため、ルールを確定できません。', choosable, rules };
}

/** The key the leg is evaluated under (`null`: not evaluated). A new choice or in rule is a new key: earlier answers are dropped. */
export function evaluationKey(verdict: RuleVerdict, inRule: InRule | null): string | null {
  if (verdict.kind === 'unknown' || verdict.kind === 'unsupported') return null;
  return `${verdict.kind === 'user' ? `u${verdict.rules!.rev}` : 'std'}-${inRule ?? 'in?'}`;
}

// --------------------------------------------------------------------------- the user's choices

/**
 * 利用者による指定 (例外の試合だけ)。この端末の localStorage に、試合ごとに別のキー
 * (`league-order:arrange-rules:<mid>` = `{version: 3, out, bull, rev}`) で保存し、チームのデータ・JSON
 * バックアップには含めない。読み取り・変更・書き込みの手順が無い (その試合のキーを書くだけ) ので、ほかの
 * 試合・ほかのタブの指定を消すことはない。保存できなければ何も反映しない (保存されていない指定で評価しない)。
 */
export const MATCH_RULES_STORAGE_PREFIX = 'league-order:arrange-rules:';
export const ruleStorageKey = (mid: string): string => `${MATCH_RULES_STORAGE_PREFIX}${mid}`;

const OUTS = new Set<string>(['double', 'master', 'single']);
const BULLS = new Set<string>(['separate', 'fat']);
const REV = /^[0-9a-f]{16}$/u;
const listeners = new Set<() => void>();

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

/** A stored choice, or `null` (nothing, another format, or a value that does not read). */
export function parseStoredRule(raw: string | null): UserRules | null {
  if (!raw) return null;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof value !== 'object' || value === null || (value as { version?: unknown }).version !== 3) return null;
  const { out: o, bull: b, rev } = value as Record<string, unknown>;
  if (!(o === null || (typeof o === 'string' && OUTS.has(o))) || !(b === null || (typeof b === 'string' && BULLS.has(b))) || typeof rev !== 'string' || !REV.test(rev)) return null;
  if (o === null && b === null) return null;
  return { out: o as OutRule | null, bull: b as BullRule | null, rev };
}

function readRaw(mid: string): string | null {
  try {
    return storage()?.getItem(ruleStorageKey(mid)) ?? null;
  } catch {
    return null;
  }
}

export const readStoredRule = (mid: string): UserRules | null => parseStoredRule(readRaw(mid));

/** この試合の指定を保存する (`null`、または両方 `null` なら解除)。保存できたら true。できなければ何も変えない。 */
export function saveUserRules(mid: string, rules: { out: OutRule | null; bull: BullRule | null } | null): boolean {
  const store = storage();
  if (!store) return false;
  try {
    if (rules && (rules.out !== null || rules.bull !== null)) store.setItem(ruleStorageKey(mid), JSON.stringify({ version: 3, out: rules.out, bull: rules.bull, rev: newRev() }));
    else store.removeItem(ruleStorageKey(mid));
  } catch {
    return false;
  }
  for (const listener of [...listeners]) listener();
  return true;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  const onStorage = (event: StorageEvent): void => {
    if (event.key === null || event.key.startsWith(MATCH_RULES_STORAGE_PREFIX)) listener();
  };
  window.addEventListener('storage', onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', onStorage);
  };
}

/** This game's choice, following saves in this tab and in the others. */
export function useStoredRule(mid: string | null): UserRules | null {
  const raw = useSyncExternalStore(
    subscribe,
    () => (mid ? readRaw(mid) : null),
    () => null,
  );
  return useMemo(() => parseStoredRule(raw), [raw]);
}
