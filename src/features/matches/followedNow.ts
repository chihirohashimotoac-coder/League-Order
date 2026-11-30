import type { GameRow } from './parse';
import type { PlayerRef } from '../../domain/types';

/**
 * 注目選手 (登録した選手名) が出場中の試合を、n01 で進行中の試合 (`MatchesApi.nowLive`、
 * 開始の新しい 100 試合) から探す。以前の一覧「いま n01 で進行中」と観戦の「注目選手の試合」が共有する。
 *
 * 照合は名前だけ: 各側の名前と、チーム戦・ダブルスのメンバー名 (前後の空白を除く)。同姓同名は区別できない。
 */

/**
 * 注目の照合 (2026-11-30): 選手ページから ID 付きで登録した人は、同じシーズンでメンバー ID (`oid`) が
 * 分かる行では ID で照合する (同じ名前の別人を注目にしない)。別のシーズン・ID のない行 (n01 Online など)・
 * ID のない古い登録は、今まで通り名前で。
 */
export function isFollowedMember(name: string, oid: string | null, season: string | null, followed: ReadonlySet<string>, refs?: ReadonlyMap<string, PlayerRef>): boolean {
  const key = name.trim();
  // 同じシーズンで ID が一致すれば、表記が違っても (改名・表記ゆれ) 本人。
  if (oid && season && refs) for (const ref of refs.values()) if (ref.season === season && ref.oid === oid) return true;
  if (!followed.has(key)) return false;
  const ref = refs?.get(key);
  if (ref && oid && season === ref.season) return oid === ref.oid;
  return true;
}

/** この試合に出ている注目選手の名前 (試合の中で 1 回ずつ)。 */
export function followedNamesIn(row: GameRow, followed: ReadonlySet<string>, refs?: ReadonlyMap<string, PlayerRef>): string[] {
  const season = competitionOf(row);
  const out = new Set<string>();
  for (const side of row.sides) {
    for (const member of side.members) if (isFollowedMember(member.name, member.oid, season, followed, refs)) out.add(member.name.trim());
    // 側の名前 (個人戦の選手名・チーム名): 同じ名前のメンバーがいればメンバーとしての照合に任せる。
    // ID 付きの登録は、そのシーズンの行では側の名前だけで注目にしない。
    const sideName = side.name.trim();
    const ref = refs?.get(sideName);
    if (followed.has(sideName) && !side.members.some((member) => member.name.trim() === sideName) && !(ref && season === ref.season)) out.add(sideName);
  }
  return [...out];
}

export interface FollowedGame {
  row: GameRow;
  names: string[];
}

/** 注目選手が出ている試合だけを、n01 の並び (開始の新しい順) のまま。 */
export function followedGames(rows: readonly GameRow[], followed: ReadonlySet<string>, refs?: ReadonlyMap<string, PlayerRef>): FollowedGame[] {
  if (followed.size === 0) return [];
  return rows.map((row) => ({ row, names: followedNamesIn(row, followed, refs) })).filter((entry) => entry.names.length > 0);
}

export type NowKind = 'league' | 'tournament' | 'single';

/** `tmid` (`<tdid>_<ttype>_…`) から読める大会の ID。大会・リーグに属さない試合は `null`。 */
export function competitionOf(row: GameRow): string | null {
  const tdid = row.tmid?.split('_').slice(0, 3).join('_') ?? null;
  return tdid && /^t_[A-Za-z0-9]+_\d+$/u.test(tdid) ? tdid : null;
}

/** リーグ戦 (`_lg_` のカード)・大会・個別の試合 (n01 Online / Live など) のどれか。 */
export function nowKind(row: GameRow): NowKind {
  const tdid = competitionOf(row);
  if (!tdid) return 'single';
  return row.tmid!.startsWith(`${tdid}_lg_`) ? 'league' : 'tournament';
}

export const NOW_KIND_LABEL: Readonly<Record<NowKind, string>> = { league: 'リーグ', tournament: '大会', single: '個別の試合' };
