import { rosterCoverage } from '../../domain/n01/identity';
import type { N01RosterPlayer } from '../../integrations/n01/types';
import type { PlayerStatsRow } from '../analytics/types';
import type { MatchesApi } from '../matches/api';
import { N01_STATUS } from '../../integrations/n01/types';
import type { N01TournamentSummary } from '../../integrations/n01/types';
import { toBaseStats, toMatchInputs } from './adapter';
import { badLegs, validateMatch } from './normalize';
import { SEASON_RECORD_VERSION, seasonKey } from './cache';
import type { SeasonRecord } from './cache';
import { incomplete, latestRows } from './completeness';
import { isIdentified } from './cumulative';
import type { SeasonMember } from './cumulative';
import type { SeasonGames } from './completeness';

/** 取得していない過去シーズンを読む間隔: n01 へ一度に何シーズンも送らない (HTTP 429 を避ける)。 */
export const PAST_SEASON_WAIT_MS = 300;
/** 通算に入れるシーズンを探すときに調べる、過去シーズンの最大数 (年間王者決定戦など、通算に入れないものがあるため)。 */
export const PAST_SEASON_SCAN = 12;

export type LoaderApi = Pick<MatchesApi, 'season' | 'seasonGames' | 'playerStats' | 'roster'>;
export interface LoaderStore {
  load: (tournamentId: string) => Promise<SeasonRecord | null>;
  save: (record: SeasonRecord) => Promise<void>;
}

export interface PastSeasons {
  seasons: LoadedSeason[];
  /** 探索の上限まで調べても、必要な数のリーグ戦が見つからなかった (短い通算になる)。 */
  capped: boolean;
}

export interface LoadedSeason {
  record: SeasonRecord;
  /** 試合一覧・3DA・名簿が欠けなくそろっている (通算を保存してよい)。 */
  complete: boolean;
}

/**
 * 読んだシーズンを通算の入力にする。`rows`: 個人成績、`roster`: 名簿 (取得に失敗したら `null`)。`listComplete`: 全試合を読めた。
 * 終了したシーズンを欠けなく読めたときだけ `final`: 以後は n01 に取りに行かない。
 */
export function buildRecord(leagueId: string, input: SeasonGames & { listComplete: boolean }, rows: readonly PlayerStatsRow[] | null, roster: readonly N01RosterPlayer[] | null, savedAt: number): LoadedSeason {
  const { season } = input;
  const matches = toMatchInputs(season, latestRows(season, input.games));
  // リーグ戦でないと言えるのは、部門・公式結果・ゲーム・読めない行がどれもなく、一覧を読み切れたときだけ。ほかは欠けとして扱う。
  const league = season.divisions.length > 0 || season.results.size > 0 || input.games.length > 0 || input.unreadableGames > 0 || !!input.unsureGames || !input.listComplete;
  // 終了したゲームに欠け (開始時刻・参加者・勝敗、部門表にない部門) がある、または 3DA が空なら、欠けとして扱う。
  const damaged = matches.some(
    (match) =>
      (match.division !== null && match.division >= season.divisions.length) ||
      // 勝ちレッグ数の欠けや不正は別に調べる: 人数の不一致もあると、`validateMatch` はそちらを先に返す。
      (match.finished && [match.teamA.legs, match.teamB.legs].some(badLegs)) ||
      (match.finished && (!isIdentified(match) || ['invalid_time', 'unidentified_player', 'empty_team', 'no_result'].includes(validateMatch(match) ?? ''))),
  );
  // 人数の合わないゲーム (不戦の入力など) は集計から除くだけ: 通算の保存は止めず、確定はしない (次も n01 から読み直す)。
  const mismatched = matches.some((match) => validateMatch(match) === 'size_mismatch');
  // 名簿は、出場したチーム (成績か試合がある) がすべて含まれるときだけ照合に使う。登録だけの空の枠は数えない。
  const inPlay = new Set([...(rows ?? []).map((row) => row.teamId ?? ''), ...matches.flatMap((match) => [match.teamA.teamId, match.teamB.teamId])].filter(Boolean));
  const proven = roster !== null && rosterCoverage(roster, inPlay).complete;
  // `oid` ごとに 1 行: 成績を先にし、欠けた項目は名簿で補う。登録にも出場にもないチームの名簿行は使わない。
  const byOid = new Map<string, SeasonMember>();
  for (const row of [...(rows ?? []), ...(roster ?? []).filter((r) => season.teams.has(r.teamId) || inPlay.has(r.teamId))]) {
    const held = byOid.get(row.oid);
    byOid.set(row.oid, { oid: row.oid, opid: held?.opid || row.opid, name: held?.name || (row.name ?? ''), teamId: held?.teamId || (row.teamId ?? '') });
  }
  const members = proven ? [...byOid.values()] : null;
  const complete = league ? season.divisions.length > 0 && input.listComplete && !incomplete(input) && rows !== null && rows.length > 0 && members !== null && matches.length > 0 && !damaged : input.listComplete;
  return {
    complete,
    record: {
      key: seasonKey(leagueId, season.tournamentId),
      leagueId,
      tournamentId: season.tournamentId,
      title: season.title,
      league,
      complete,
      final: season.status === N01_STATUS.FINISHED && complete && !mismatched,
      savedAt,
      version: SEASON_RECORD_VERSION,
      teams: [...season.teams.entries()],
      divisions: season.divisions.map((d) => d.title),
      matches,
      players: rows ? toBaseStats(rows) : [],
      members,
    },
  };
}

/**
 * 通算に入れる過去シーズン (新しい順に `want` 件まで)。保存済みの終了シーズンは n01 に問い合わせない。
 * 取得は 1 シーズンずつ・1 通信ずつ、シーズンの間に `wait` を挟む。読めなかったら例外 (それまでに読めた
 * シーズンは保存済みで、次はそこから続ける)。`cancelled` なら `null`。
 */
export async function loadPastSeasons(o: {
  leagueId: string;
  candidates: readonly N01TournamentSummary[];
  want: number;
  api: LoaderApi;
  store: LoaderStore;
  wait: (ms: number) => Promise<void>;
  now: () => number;
  onProgress: (loaded: number) => void;
  cancelled: () => boolean;
}): Promise<PastSeasons | null> {
  const found: LoadedSeason[] = [];
  let fetched = false;
  const scanned = o.candidates.slice(0, PAST_SEASON_SCAN);
  for (const candidate of scanned) {
    if (found.length >= o.want) break;
    const held = await o.store.load(candidate.tournamentId);
    if (o.cancelled()) return null;
    if (held?.final) {
      if (held.league) found.push({ record: held, complete: true });
      o.onProgress(found.length);
      continue;
    }
    if (fetched) await o.wait(PAST_SEASON_WAIT_MS);
    fetched = true;
    if (o.cancelled()) return null;
    const season = await o.api.season(candidate.tournamentId);
    let list: Awaited<ReturnType<LoaderApi['seasonGames']>> = { games: [], truncated: false, unreadable: 0, unsure: false };
    let rows: PlayerStatsRow[] | null = [];
    let roster: N01RosterPlayer[] | null = [];
    // リーグ戦でないと確かめるため、ディビジョンがなくてもゲームの有無を読む (確かめたら二度と読まない)。
    list = await o.api.seasonGames(candidate.tournamentId);
    if (season.divisions.length > 0) {
      rows = await o.api.playerStats(candidate.tournamentId).catch(() => null);
      if (o.cancelled()) return null;
      roster = await o.api.roster(candidate.tournamentId).catch(() => null);
    }
    if (o.cancelled()) return null;
    const loaded = buildRecord(o.leagueId, { season, games: list.games, unreadableGames: list.unreadable, unsureGames: list.unsure, listComplete: !list.truncated }, rows, roster, o.now());
    await o.store.save(loaded.record);
    if (loaded.record.league) found.push(loaded);
    o.onProgress(found.length);
  }
  return { seasons: found, capped: found.length < o.want && o.candidates.length > scanned.length };
}
