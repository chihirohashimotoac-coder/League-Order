import type { GameList } from './api';
import { gameWinner, slotStructure } from './cards';
import type { GameRow, SeasonDocument } from './parse';
import { slotOf, teamDivision } from './parse';

/**
 * 選手ページの「直近の出場」と履歴: 1 シーズンの中で、本人 (シーズンのメンバー ID `oid`) が出場した
 * 終了済みゲームを新しい順に。名前では照合しない (同姓同名・同じ名前の別所属を取り違えない)。
 *
 * 行は 2 つの一覧から集める: 観戦が読んだシーズンの一覧 (古い順・上限あり) と、選手ページが読んだ
 * チームの一覧 (新しい順、`MatchesApi.teamGamesNewest`)。「最新」を確定と言えるのは、新しい順の一覧が
 * そのゲームより新しい行をすべて読めたとき (最後まで読めた、またはそのゲームが読んだ範囲の中にある)。
 */

export type AppearanceKind = 'SINGLES' | 'DOUBLES' | 'TRIOS' | 'GALLON' | 'TEAM' | 'UNKNOWN';

export interface Appearance {
  mid: string;
  title: string;
  /** UNIX 秒。`null` = n01 に開始時刻がない (並べられない)。 */
  startTime: number | null;
  matchType: '01' | 'cricket';
  kind: AppearanceKind;
  side: 0 | 1;
  opponent: string;
  /** 本人側から見た勝敗。引き分け・Leg 数不明は `null`。 */
  result: 'win' | 'loss' | null;
  legs: [number, number] | null;
  /** 本人だけの値が分かるのはシングルス 01 だけ (ダブルス等の側の合計は個人成績にしない)。 */
  singlesAverage: number | null;
}

export type LatestState =
  /** 新しい順の一覧で、これより新しい行をすべて確認した。 */
  | 'confirmed'
  /** 一部の行だけ (上限・同時刻の境目・取得失敗・日付欠損): 確認できた範囲での最新。 */
  | 'partial'
  /** 出場が 1 件も見つからない。 */
  | 'none';

export interface PlayerHistory {
  /** 終了済みの出場、新しい順 (開始時刻のないものは最後)。 */
  appearances: Appearance[];
  latest: Appearance | null;
  state: LatestState;
  /** `partial` の理由 (画面にそのまま出す)。 */
  reasons: string[];
  /** 進行中のゲーム (まだ数えない)。 */
  inProgress: number;
}

function appearanceOf(season: SeasonDocument, game: GameRow, oid: string): { appearance: Appearance | null; live: boolean } {
  const side = game.sides.findIndex((entry) => entry.members.some((member) => member.oid === oid));
  if (side !== 0 && side !== 1) return { appearance: null, live: false };
  if (!game.finished) return { appearance: null, live: true };
  const own = game.sides[side];
  const slot = slotOf(season, game.schid, teamDivision(season, own.teamId));
  const kind: AppearanceKind = slot ? slotStructure(slot) : own.members.length === 1 ? 'SINGLES' : 'UNKNOWN';
  const winner = gameWinner(game);
  const legs = own.legsWon !== null && game.sides[1 - side].legsWon !== null ? ([own.legsWon, game.sides[1 - side].legsWon!] as [number, number]) : null;
  const singles = own.members.length === 1 && game.matchType === '01';
  return {
    appearance: {
      mid: game.mid,
      title: game.title,
      startTime: game.startTime,
      matchType: game.matchType,
      kind,
      side,
      opponent: season.teams.get(game.sides[1 - side].teamId) ?? game.sides[1 - side].name,
      result: winner === null ? null : winner === side ? 'win' : 'loss',
      legs,
      singlesAverage: singles && own.darts && own.score !== null ? (own.score / own.darts) * 3 : null,
    },
    live: false,
  };
}

/** 新しい順。同じ開始時刻は `mid` の降順 (表示を毎回同じにするため。n01 は同時刻の順序を決めていない)。 */
function newestFirst(a: Appearance, b: Appearance): number {
  if (a.startTime === null || b.startTime === null) return a.startTime === null ? (b.startTime === null ? 0 : 1) : -1;
  return b.startTime - a.startTime || (a.mid < b.mid ? 1 : a.mid > b.mid ? -1 : 0);
}

/**
 * 本人の所属側にあるのに、本人が出たかを ID で照合できない終了ゲーム (投順 `order` がない、名前だけで `oid` がない)。
 * 本人の `oid` が見つかった行は数えない。
 */
export function unmatchedRows(rows: readonly GameRow[], oid: string, team: string | null): GameRow[] {
  if (!team) return [];
  return rows.filter((game) => game.finished && !game.sides.some((side) => side.members.some((member) => member.oid === oid)) && game.sides.some((side) => side.teamId === team && (side.members.length === 0 || side.members.some((member) => !member.oid))));
}

export function playerHistory(
  season: SeasonDocument,
  oid: string,
  sources: {
    /** 本人の所属 (確かめたもの)。照合できない行を数えるため。 */
    team?: string | null;
    /** 観戦のシーズン一覧 (古い順・上限あり)。 */
    season: { games: readonly GameRow[]; truncated: boolean; unsure?: boolean; unreadable?: number; pending?: boolean; error?: string | null };
    /** 新しい順の一覧。`null` = まだ読んでいない、`'failed'` = 読めなかった。`failedAfter`: 途中のページで止まった。 */
    newest: (GameList & { failedAfter?: string }) | null | 'failed';
  },
): PlayerHistory {
  const rows = new Map<string, GameRow>();
  // 新しい順の一覧の行を優先 (後から読んだ方が新しい状態)。
  if (sources.newest && sources.newest !== 'failed') for (const game of sources.newest.games) rows.set(game.mid, game);
  for (const game of sources.season.games) if (!rows.has(game.mid)) rows.set(game.mid, game);
  const appearances: Appearance[] = [];
  let inProgress = 0;
  for (const game of rows.values()) {
    const { appearance, live } = appearanceOf(season, game, oid);
    if (live) inProgress += 1;
    if (appearance) appearances.push(appearance);
  }
  appearances.sort(newestFirst);
  const dated = appearances.filter((entry) => entry.startTime !== null);
  const latest = dated[0] ?? appearances[0] ?? null;
  const reasons: string[] = [];
  const newest = sources.newest;
  if (newest === null) reasons.push('新しい順の一覧を読み込み中です。表示はシーズン一覧の範囲です。');
  else if (newest === 'failed') {
    // 新しい順で確かめられなかった: シーズン一覧 (古い順) の範囲での表示であることを必ず出す。
    reasons.push('新しい順の一覧を取得できませんでした。表示はシーズン一覧 (古い順) で確認できた範囲です。');
    if (sources.season.pending) reasons.push('シーズン一覧 (古い順) はまだ読み込み中です。');
    if (sources.season.error) reasons.push(`シーズン一覧 (古い順) も取得できませんでした (${sources.season.error})。`);
    // 途中のページで止まった一覧 (取得エラーあり) は、上限に届いたとは言わない。
    else if (sources.season.truncated) reasons.push('シーズン一覧は古い順の上限までしか読めていません。より新しい出場がある可能性があります。');
    if (sources.season.unsure) reasons.push('シーズン一覧のページの境目が同じ開始時刻でした。');
    if (sources.season.unreadable) reasons.push(`シーズン一覧に読めない行が ${sources.season.unreadable} 件ありました。`);
  } else {
    if (latest && latest.startTime !== null) {
      const oldestRead = Math.min(...newest.games.map((game) => game.startTime ?? Infinity));
      // 上限で止まっても、最新の出場が読んだ範囲の内側 (最後に読んだ行より新しい) なら、それより新しい行は全部読んでいる。
      if (newest.truncated && !(latest.startTime > oldestRead)) reasons.push('一覧の上限まで読みましたが、本人の出場はその範囲より前でした。より新しい出場を確認しきれていません。');
    } else if (newest.truncated) reasons.push('一覧の上限まで読みましたが、本人の出場は見つかりませんでした。');
    // 出場が見つかったかどうかに関係なく、取りこぼしの可能性は理由に出す。
    if (newest.unsure) reasons.push('ページの境目が同じ開始時刻で、その時刻のゲームを取りこぼした可能性があります。');
  }
  if (newest !== null && newest !== 'failed' && newest.failedAfter) reasons.push(`一覧の途中のページを取得できませんでした (${newest.failedAfter})。それより古い出場は確認できていません。`);
  if (newest !== null && newest !== 'failed' && newest.unreadable > 0) reasons.push(`読めない行が ${newest.unreadable} 件ありました。`);
  // 照合できない行が、最新の候補と同時刻以降 (または開始時刻不明) にあれば、それが本人の最新かもしれない。
  const unmatched = unmatchedRows([...rows.values()], oid, sources.team ?? null);
  const blocking = latest?.startTime != null ? unmatched.filter((game) => game.startTime === null || game.startTime >= latest.startTime!) : unmatched;
  if (blocking.length > 0) reasons.push(`投順の記録がなく本人が出たかを確かめられない終了ゲームが ${blocking.length} 件、${latest ? '最新の候補以降に' : ''}あります。`);
  if (appearances.length > dated.length) reasons.push(`開始時刻のないゲームが ${appearances.length - dated.length} 件あり、日付順には並べられません (履歴の最後に表示)。`);
  const state: LatestState = appearances.length === 0 && reasons.length === 0 ? 'none' : reasons.length > 0 ? 'partial' : 'confirmed';
  return { appearances, latest, state, reasons, inProgress };
}

export const KIND_LABEL: Record<AppearanceKind, string> = { SINGLES: 'シングルス', DOUBLES: 'ダブルス', TRIOS: 'トリオス', GALLON: 'ガロン', TEAM: 'チーム戦', UNKNOWN: '種別不明' };

/**
 * 今季の全ゲームを読めたか (「最新の出場を確認できたか」とは別): 履歴と Singles 01 平均を今季全体の値と
 * 言えるのは、次のどちらかを確かめたときだけ。
 * - 新しい順の一覧を最後まで、途中の失敗・読めない行・同時刻の境目なしに読めた (本人の所属チームで絞った
 *   一覧なら、その所属が本人の所属と一致する。リーグ全体の一覧ならそれで足りる)。
 * - 古い順のシーズン一覧を上限内で、失敗・読めない行・同時刻の境目なしに読めた。
 * 確かめられなければ、分かる範囲の理由を返す (画面は「取得範囲の参考値」と出す)。
 */
export function seasonCoverage(
  season: { pending?: boolean; error?: string | null; truncated: boolean; unsure?: boolean; unreadable?: number },
  newest: (GameList & { failedAfter?: string }) | null | 'failed',
  scope: { readTeam: string | null; playerTeam: string | null },
  /** 本人の所属側の投順 (order) が欠けた終了ゲームの数 (本人が出たかを照合できない)。 */
  unattributed = 0,
): { complete: boolean; reasons: string[] } {
  const reasons: string[] = [];
  if (unattributed > 0) reasons.push(`投順の記録がなく、本人が出たかを確かめられないゲームが ${unattributed} 件あります。`);
  const sameScope = scope.readTeam === null || scope.readTeam === scope.playerTeam;
  if (newest === null) reasons.push('新しい順の一覧を読み込み中です。');
  else if (newest === 'failed') reasons.push('新しい順の一覧を取得できませんでした。');
  else {
    if (newest.failedAfter) reasons.push('新しい順の一覧の途中のページを取得できませんでした。');
    else if (newest.truncated) reasons.push('新しい順の一覧は上限までしか読めていません。');
    if (newest.unsure) reasons.push('新しい順の一覧のページの境目が同じ開始時刻でした。');
    if (newest.unreadable > 0) reasons.push(`新しい順の一覧に読めない行が ${newest.unreadable} 件ありました。`);
    if (!sameScope) reasons.push(scope.playerTeam === null ? '本人の所属を確かめられないため、所属で絞った一覧では今季全体と言えません。' : '新しい順の一覧の所属チームが、本人の所属と一致しません。');
  }
  const newestComplete = newest !== null && newest !== 'failed' && !newest.truncated && !newest.unsure && newest.unreadable === 0 && sameScope;
  if (season.pending) reasons.push('シーズン一覧 (古い順) を読み込み中です。');
  else if (season.error) reasons.push('シーズン一覧 (古い順) を取得できませんでした。');
  else {
    if (season.truncated) reasons.push('シーズン一覧 (古い順) は上限までしか読めていません。');
    if (season.unsure) reasons.push('シーズン一覧 (古い順) のページの境目が同じ開始時刻でした。');
    if (season.unreadable) reasons.push(`シーズン一覧 (古い順) に読めない行が ${season.unreadable} 件ありました。`);
  }
  const seasonComplete = !season.pending && !season.error && !season.truncated && !season.unsure && !season.unreadable;
  const complete = (newestComplete || seasonComplete) && unattributed === 0;
  return { complete, reasons: complete ? [] : reasons };
}
