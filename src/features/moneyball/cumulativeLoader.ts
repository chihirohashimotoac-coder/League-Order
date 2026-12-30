import { rosterCoverage } from '../../domain/n01/identity';
import type { N01RosterPlayer } from '../../integrations/n01/types';
import type { PlayerStatsRow } from '../analytics/types';
import { MatchBudgetError } from '../matches/api';
import type { MatchesApi } from '../matches/api';
import { N01_STATUS } from '../../integrations/n01/types';
import type { N01TournamentSummary } from '../../integrations/n01/types';
import { cardKey, countableRows, toBaseStats, toMatchInputs } from './adapter';
import { badLegs, validateMatch } from './normalize';
import { SEASON_RECORD_VERSION, seasonKey } from './cache';
import type { SeasonRecord } from './cache';
import { checkCards, hasTeamGame } from './completeness';
import { isIdentified } from './cumulative';
import type { SeasonMember } from './cumulative';
import type { SeasonGames } from './completeness';

/** 取得していない過去シーズンを読む間隔: n01 へ一度に何シーズンも送らない (HTTP 429 を避ける)。 */
export const PAST_SEASON_WAIT_MS = 300;
/** 通算に入れるシーズンを探すときに調べる、過去シーズンの最大数 (年間王者決定戦など、通算に入れないものがあるため)。 */
export const PAST_SEASON_SCAN = 12;

/** 読めなければ `null`。通信回数の上限は欠けとして進めず、そこで止める (再試行で続きから読める)。 */
export const orNull = (error: unknown): null => {
  if (error instanceof MatchBudgetError) throw error;
  return null;
};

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
 * 終了したシーズンに残る未終了の行・片側空・不戦・公式結果との差は、読み直しても変わらない n01 側の内容なので、
 * 欠けとは数えない (集計から除いた件数は `skipped` と `cardGaps` で示す)。進行中なら、応答の欠けかもしれないので確定しない。
 */
export function buildRecord(leagueId: string, input: SeasonGames & { listComplete: boolean }, rows: readonly PlayerStatsRow[] | null, roster: readonly N01RosterPlayer[] | null, savedAt: number): LoadedSeason {
  const { season } = input;
  const { rows: counted, passed } = countableRows(season, input.games, isIdentified);
  const matches = toMatchInputs(season, counted);
  const finished = season.status === N01_STATUS.FINISHED;
  const cards = checkCards(input);
  const listed = input.listComplete && !input.unsureGames && input.unreadableGames === 0;
  // 通算に入れないシーズン (個人戦・リーグ戦でない大会・未開催) と言えるのは、一覧を読み切れて、チーム戦のゲームも
  // チーム戦の結果も成績もないときだけ。ほかは欠けとして扱う。
  // 結果か成績があるのに一覧が空なら、チーム戦の設定も欠けた応答かもしれない。
  const played = season.results.size > 0 || !rows || rows.length > 0;
  // どのカードか分からない終了ゲームは応答の欠け: 対象外とも言わず (言えば確定して二度と読まない)、確定もしない。
  const unknownCards = input.games.filter((game) => game.finished && cardKey(game.tmid, season.tournamentId) === null);
  // 個人戦 (`order` が空) の壊れた行では、通算の枠を使わない: 出場順がある行だけ (`oid` も欠けうる)。
  const league = !listed || unknownCards.some((game) => game.sides.some((side) => side.members.length > 0)) || hasTeamGame(input) || (input.games.length === 0 && played) || (season.teamGames && (played || input.games.some((game) => game.finished)));
  // 終了したゲームに欠け (開始時刻・参加者・勝敗、部門表にない部門) があれば、応答の欠けとして扱う。
  const broken = finished ? ['invalid_time', 'unidentified_player'] : ['invalid_time', 'unidentified_player', 'empty_team', 'no_result'];
  // どのカードか分からない終了ゲームも同じ (部門が決まらず、再試合の行とも区別できない)。
  // 有効な古い行があるので飛ばした行 (`passed`) も、欠けは欠けとして調べる。
  const damaged = unknownCards.length > 0 || [...matches, ...toMatchInputs(season, passed)].some(
    (match) =>
      (match.division !== null && match.division >= season.divisions.length) ||
      // 勝ちレッグ数の欠けや不正は別に調べる: 人数の不一致もあると、`validateMatch` はそちらを先に返す。
      (match.finished && ([match.teamA.legs, match.teamB.legs].some(badLegs) || !isIdentified(match) || broken.includes(validateMatch(match) ?? ''))),
  );
  // 軽微な不備だけを許す: 終了したシーズンのゲーム (行か、公式結果の合計の多いほう) の半分以上が使えないなら、応答の欠けとして扱う。
  const official = [...season.results.values()].flatMap((sides) => [...sides.values()]).reduce((sum, side) => sum + side.r, 0);
  const usable = finished ? matches.filter((match) => !validateMatch(match)).length * 2 > Math.max(matches.length, official) : matches.length > 0 && !cards.gap;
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
  const complete = league ? listed && usable && !damaged && season.divisions.length > 0 && rows !== null && rows.length > 0 && members !== null : true;
  return {
    complete,
    record: {
      key: seasonKey(leagueId, season.tournamentId),
      leagueId,
      tournamentId: season.tournamentId,
      title: season.title,
      league,
      complete,
      final: finished && complete,
      savedAt,
      version: SEASON_RECORD_VERSION,
      teams: [...season.teams.entries()],
      divisions: season.divisions.map((d) => d.title),
      matches,
      players: rows ? toBaseStats(rows) : [],
      members,
      // 実際に数えた行で調べる (飛ばした未終了の行を、行の不足と数えない)。
      cardGaps: checkCards({ ...input, games: counted }).missing,
    },
  };
}

/**
 * 通算に入れる過去シーズン (新しい順に `want` 件まで)。保存済みの終了シーズンは n01 に問い合わせない。
 * 取得は 1 シーズンずつ・1 通信ずつ、シーズンの間に `wait` を挟む。読めなかったら例外 (それまでに読めた
 * シーズンは保存済みで、次はそこから続ける)。`signal` で取りやめたら `null` (残りは読みに行かない)。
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
  signal: AbortSignal;
}): Promise<PastSeasons | null> {
  const found: LoadedSeason[] = [];
  let fetched = false;
  const scanned = o.candidates.slice(0, PAST_SEASON_SCAN);
  for (const candidate of scanned) {
    if (found.length >= o.want) break;
    const held = await o.store.load(candidate.tournamentId);
    if (o.signal.aborted) return null;
    if (held?.final) {
      if (held.league) found.push({ record: held, complete: true });
      o.onProgress(found.length);
      continue;
    }
    if (fetched) await o.wait(PAST_SEASON_WAIT_MS);
    fetched = true;
    if (o.signal.aborted) return null;
    const season = await o.api.season(candidate.tournamentId);
    let rows: PlayerStatsRow[] | null = [];
    let roster: N01RosterPlayer[] | null = [];
    // リーグ戦でないと確かめるため、ディビジョンがなくてもゲームの有無を読む (確かめたら二度と読まない)。
    const list = await o.api.seasonGames(candidate.tournamentId, { signal: o.signal });
    if (o.signal.aborted) return null;
    if (list.budget) throw list.budget;
    if (season.divisions.length > 0) {
      rows = await o.api.playerStats(candidate.tournamentId).catch(orNull);
      if (o.signal.aborted) return null;
      roster = await o.api.roster(candidate.tournamentId).catch(orNull);
    }
    if (o.signal.aborted) return null;
    const loaded = buildRecord(o.leagueId, { season, games: list.games, unreadableGames: list.unreadable, unsureGames: list.unsure, listComplete: !list.truncated }, rows, roster, o.now());
    await o.store.save(loaded.record);
    if (loaded.record.league) found.push(loaded);
    o.onProgress(found.length);
  }
  return { seasons: found, capped: found.length < o.want && o.candidates.length > scanned.length };
}
