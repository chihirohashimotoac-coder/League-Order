import type { PlayerStatsRow } from '../analytics/types';
import type { MatchesApi } from '../matches/api';
import { N01_STATUS } from '../../integrations/n01/types';
import type { N01TournamentSummary } from '../../integrations/n01/types';
import { toBaseStats, toMatchInputs } from './adapter';
import { validateMatch } from './normalize';
import { SEASON_RECORD_VERSION, seasonKey } from './cache';
import type { SeasonRecord } from './cache';
import { incomplete, latestRows } from './completeness';
import { isIdentified } from './cumulative';
import type { SeasonGames } from './completeness';

/** 取得していない過去シーズンを読む間隔: n01 へ一度に何シーズンも送らない (HTTP 429 を避ける)。 */
export const PAST_SEASON_WAIT_MS = 300;
/** 通算に入れるシーズンを探すときに調べる、過去シーズンの最大数 (年間王者決定戦など、通算に入れないものがあるため)。 */
export const PAST_SEASON_SCAN = 12;

export type LoaderApi = Pick<MatchesApi, 'season' | 'seasonGames' | 'playerStats'>;
export interface LoaderStore {
  load: (tournamentId: string) => Promise<SeasonRecord | null>;
  save: (record: SeasonRecord) => Promise<void>;
}

export interface PastSeasons {
  seasons: LoadedSeason[];
  /** 探索の上限まで調べても、必要な数のリーグ戦が見つからなかった (短い通算になる)。 */
  capped: boolean;
  /** リーグ戦かを確かめられない候補があった (欠けた応答かもしれない): 通算を保存しない。 */
  undetermined: boolean;
}

export interface LoadedSeason {
  record: SeasonRecord;
  /** 試合一覧と 3DA が欠けなくそろっている (通算を保存してよい)。 */
  complete: boolean;
}

/**
 * 読んだシーズンを通算の入力にする。`rows`: 個人成績 (取得に失敗したら `null`)。`listComplete`: 全試合を読めた。
 * 終了したシーズンを欠けなく読めたときだけ `final`: 以後は n01 に取りに行かない。
 */
export function buildRecord(leagueId: string, input: SeasonGames & { listComplete: boolean }, rows: readonly PlayerStatsRow[] | null, savedAt: number): LoadedSeason {
  const { season } = input;
  const matches = toMatchInputs(season, latestRows(season, input.games));
  // ディビジョンの情報が欠けた (空の) 応答と、リーグ戦でない大会を区別する: ゲームがあるのに部門がなければ欠け。
  const league = season.divisions.length > 0 || input.games.length > 0;
  // 終了したゲームに開始時刻・参加者の欠けがある、または 3DA が空のときは、欠けた応答かもしれないので確定 (final) にしない。
  const damaged = matches.some((match) => match.finished && (!isIdentified(match) || ['invalid_time', 'unidentified_player', 'empty_team'].includes(validateMatch(match) ?? '')));
  // ディビジョン表にない部門をゲームや公式結果が指すのは、表が一部欠けた応答。
  const referenced = [...matches.map((match) => match.division), ...[...season.results.keys()].map((card) => (/^\d+_/u.test(card) ? parseInt(card, 10) : null))];
  const missingDivision = referenced.some((division) => division !== null && !season.divisions[division]);
  // リーグ戦でないと確かめるには、全件読めて、読めない行も公式結果もないこと。
  const complete = league
    ? season.divisions.length > 0 && !missingDivision && input.listComplete && !incomplete(input) && rows !== null && rows.length > 0 && matches.length > 0 && !damaged
    : input.listComplete && !input.unsureGames && input.unreadableGames === 0 && season.results.size === 0;
  // 人数不一致・勝ちレッグの欠けで通算から除くゲームがあるうちは確定せず、次の表示で読み直す。
  // shortcut: 不戦などで恒久にそうなるシーズンは毎回読み直す。実データで出たら除外の理由を分ける。
  const excluded = matches.some((match) => match.finished && ['size_mismatch', 'no_result'].includes(validateMatch(match) ?? ''));
  return {
    complete,
    record: {
      key: seasonKey(leagueId, season.tournamentId),
      leagueId,
      tournamentId: season.tournamentId,
      title: season.title,
      league,
      complete,
      final: season.status === N01_STATUS.FINISHED && complete && !excluded,
      savedAt,
      version: SEASON_RECORD_VERSION,
      teams: [...season.teams.entries()],
      divisions: season.divisions.map((d) => d.title),
      matches,
      players: rows ? toBaseStats(rows) : [],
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
  let undetermined = false;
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
    // リーグ戦でないと確かめるため、ディビジョンがなくてもゲームの有無を読む (確かめたら二度と読まない)。
    list = await o.api.seasonGames(candidate.tournamentId);
    if (season.divisions.length > 0) rows = await o.api.playerStats(candidate.tournamentId).catch(() => null);
    if (o.cancelled()) return null;
    const loaded = buildRecord(o.leagueId, { season, games: list.games, unreadableGames: list.unreadable, unsureGames: list.unsure, listComplete: !list.truncated }, rows, o.now());
    await o.store.save(loaded.record);
    if (loaded.record.league) found.push(loaded);
    else if (!loaded.complete) undetermined = true;
    o.onProgress(found.length);
  }
  return { seasons: found, capped: found.length < o.want && o.candidates.length > scanned.length, undetermined };
}
