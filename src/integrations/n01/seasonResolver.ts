import type { N01TournamentSummary } from './types';
import { N01_STATUS } from './types';

/**
 * Season (tournament) resolution (docs/N01_MASTER_DESIGN.md §3.2). One rule for every
 * screen that picks a season by itself (watching, team link and sync, analytics):
 *
 *   1. tournaments in progress (status 30),
 *   2. otherwise the latest finished tournament (status 40),
 *   3. only then a season not started yet: building its table (25), open for entry (20).
 *
 * Preparing (10), open (20) and building (25) are not in progress: their league table or
 * bracket is not fixed, so they never hide the latest finished season. They are still a
 * candidate when nothing newer has finished (a team that entered only the next season), and
 * a season the user chose, or a link names, is kept whatever its status.
 *
 * A status 25 / 20 tournament counts only when it is newer than the latest finished one:
 * n01 keeps stale ones around (e.g. an organiser's test tournament left at 25).
 *
 * The title is never parsed ("2026 3rd" says nothing reliable). When a priority group
 * holds more than one tournament, the caller narrows it by team membership, and only if
 * that still leaves several does the captain choose.
 */

/**
 * What orders seasons: the official event date when set, otherwise when the season was
 * created (n01 creates seasons in the order they are played). Neither is shown as a date.
 */
function orderKey(t: N01TournamentSummary): number | null {
  return t.startedAt ?? t.createdAt ?? null;
}

/** Newest first: by event date, else creation time, otherwise by n01's list order. */
export function newestFirst(list: readonly N01TournamentSummary[]): N01TournamentSummary[] {
  return [...list].sort((a, b) => {
    const ka = orderKey(a);
    const kb = orderKey(b);
    if (ka !== null && kb !== null && ka !== kb) return kb - ka;
    if (ka !== null && kb === null) return -1;
    if (ka === null && kb !== null) return 1;
    // Undated: n01's list order is all there is.
    return a.listIndex - b.listIndex;
  });
}

/** Not started: preparing, open for entry or building its table (not fixed yet). */
export function isBeforeStart(status: number | null): boolean {
  return status === N01_STATUS.PREPARING || status === N01_STATUS.OPEN || status === N01_STATUS.BRACKET;
}

/**
 * Candidate groups in priority order; empty groups are omitted. The finished group holds
 * only the latest finished tournament.
 */
export function seasonPriorityGroups(list: readonly N01TournamentSummary[]): N01TournamentSummary[][] {
  const ordered = newestFirst(list);
  const finished = ordered.filter((t) => t.status === N01_STATUS.FINISHED).slice(0, 1);
  const latestFinished = finished[0];
  // Upcoming = newer than the latest finished season. Undated on either side cannot be
  // shown to be stale, so it stays a candidate.
  const upcoming = (t: N01TournamentSummary): boolean => {
    const key = orderKey(t);
    const finishedKey = latestFinished ? orderKey(latestFinished) : null;
    return !latestFinished || key === null || finishedKey === null || key > finishedKey;
  };
  const running = ordered.filter((t) => t.status === N01_STATUS.RUNNING);
  const bracket = ordered.filter((t) => t.status === N01_STATUS.BRACKET && upcoming(t));
  const open = ordered.filter((t) => t.status === N01_STATUS.OPEN && upcoming(t));
  return [running, finished, bracket, open].filter((group) => group.length > 0);
}

/**
 * The season a screen shows when nothing chose one: the newest in progress, otherwise the
 * latest finished, otherwise the newest season listed (a league with no season played yet).
 */
export function defaultSeasonId(list: readonly N01TournamentSummary[]): string | null {
  const ordered = newestFirst(list);
  return (
    ordered.find((t) => t.status === N01_STATUS.RUNNING) ??
    ordered.find((t) => t.status === N01_STATUS.FINISHED) ??
    ordered[0]
  )?.tournamentId ?? null;
}

/**
 * Seasons before `current` in the same league, newest first, at most `depth`.
 * Only finished or running tournaments count as history.
 */
export function previousSeasons(
  list: readonly N01TournamentSummary[],
  currentId: string,
  depth: number,
): N01TournamentSummary[] {
  if (depth <= 0) return [];
  const ordered = newestFirst(list);
  const index = ordered.findIndex((t) => t.tournamentId === currentId);
  const older = index >= 0 ? ordered.slice(index + 1) : ordered.filter((t) => t.tournamentId !== currentId);
  return older
    .filter((t) => t.status === N01_STATUS.FINISHED || t.status === N01_STATUS.RUNNING)
    .slice(0, depth);
}

export type SeasonPick =
  | { kind: 'resolved'; tournamentId: string }
  | { kind: 'ambiguous'; tournamentIds: string[] }
  | { kind: 'notFound' };

/**
 * Walks the priority groups and returns the first group's tournaments that contain the
 * team. `contains` is answered by the caller from each tournament's entry list.
 */
export function pickSeasonByMembership(
  groups: readonly N01TournamentSummary[][],
  contains: (tournamentId: string) => boolean,
): SeasonPick {
  for (const group of groups) {
    const matching = group.filter((t) => contains(t.tournamentId)).map((t) => t.tournamentId);
    if (matching.length === 1) return { kind: 'resolved', tournamentId: matching[0] };
    if (matching.length > 1) return { kind: 'ambiguous', tournamentIds: matching };
  }
  return { kind: 'notFound' };
}

/** The official portal's words for a season's status (n01 リーグのポータル)。 */
const SEASON_STATUS_LABEL: Readonly<Record<number, string>> = { 10: '準備中', 20: '受付中', 25: 'リーグ表作成中', 30: '開催中', 40: '終了' };

export function seasonStatusLabel(status: number | null): string | null {
  return status === null ? null : (SEASON_STATUS_LABEL[status] ?? null);
}

/**
 * What a season list adds after a title: nothing for a finished season, `開催中`, or the
 * status of a season not started yet, with its officially published date when that is still
 * ahead (`開催予定 12/20`). A creation time is never shown as a date.
 */
export function seasonNote(season: Pick<N01TournamentSummary, 'status' | 'startedAt'>, now: number): string | null {
  if (season.status === N01_STATUS.RUNNING) return '開催中';
  if (!isBeforeStart(season.status)) return null;
  const label = seasonStatusLabel(season.status)!;
  if (season.startedAt === null || season.startedAt <= now) return label;
  const day = new Date(season.startedAt).toLocaleDateString('ja-JP', { month: 'numeric', day: 'numeric' });
  return `${label}・開催予定 ${day}`;
}
