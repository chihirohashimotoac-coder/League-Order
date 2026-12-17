/**
 * Normalised n01 data (docs/N01_DATA_MODEL.md).
 *
 * Every response from n01 passes through `validation.ts` before anything else reads it,
 * and comes out as one of these types. Nothing outside `validation.ts` ever touches a
 * raw response, so a change in n01's wire format is absorbed in one file.
 *
 * Field comments name the n01 field each value is read from.
 */

/** Tournament status codes as n01 reports them. */
export const N01_STATUS = {
  /** Preparing (準備中): not open to entries yet. */
  PREPARING: 10,
  /** Accepting entries (受付中). */
  OPEN: 20,
  /** Entries closed, building the bracket or league table (作成中): not fixed yet, not running. */
  BRACKET: 25,
  /** In progress. */
  RUNNING: 30,
  /** Finished. */
  FINISHED: 40,
} as const;

export interface N01LeagueSummary {
  /** `lgid` */
  leagueId: string;
  /** League title; empty when n01 did not include it. */
  title: string;
}

export interface N01TournamentSummary {
  /** `tdid` */
  tournamentId: string;
  title: string;
  /** `status` (20 / 25 / 30 / 40 …), `null` when absent or not a number. */
  status: number | null;
  /**
   * The official event date, as epoch ms: `t_date` when set (n01 writes 0 when not), else a
   * start date. `null` when the organiser has set none — `createTime` is never a date here.
   */
  startedAt: number | null;
  /**
   * When the season was created on n01 (`createTime`, epoch ms). Orders seasons that have no
   * event date; it says nothing about when the season is played.
   */
  createdAt?: number | null;
  /** Position in n01's list (0-based), used for ordering when no date is given. */
  listIndex: number;
}

export interface N01LeagueTournaments {
  league: N01LeagueSummary;
  tournaments: N01TournamentSummary[];
}

/** One team entered in a tournament (`entry_list`). */
export interface N01Entry {
  /** `tpid` — scoped to this tournament. */
  teamId: string;
  name: string;
}

/** One division of the league table (`lg_table[i]`). */
export interface N01Division {
  /** Position in `lg_table`; the key `game_setting[].round` refers to. */
  index: number;
  /** `lg_title` */
  title: string;
  /** `tpid`s of the teams in the division. */
  teamIds: string[];
}

/** One game of the match format (`lg_setting.schedule[i]`). */
export interface N01ScheduleSlot {
  schid: string;
  /** `num_part`: players per side. */
  numPart: number;
  subtitle: string | null;
  /** `match_type`, lower-cased (`01`, `cricket`, …). */
  matchType: string;
  /** `start_score` (501, 701, 1001 …) when given. */
  startScore: number | null;
  /** `limit_leg_count`: legs needed to win, when given. */
  limitLegCount: number | null;
  group: string | null;
}

/** Division-specific format override (`lg_setting.game_setting[i]`). */
export interface N01GameSetting {
  /** `round` — the division index the override applies to. */
  round: number;
  schedule: N01ScheduleSlot[];
}

/** Game result inside a finished match (`lg_result[…].games[i]`), when n01 reports it. */
export interface N01GameResult {
  schid: string;
  /** `tpid` of the winning side; `null` for a drawn / unplayed game. */
  winnerTeamId: string | null;
}

/** Result of one league match (`lg_result`). */
export interface N01MatchResult {
  /** `lsid` of the match (normalised from n01's `<division>_<lsid>` key). */
  matchId: string;
  /** Division index from the key, when n01 gives one. */
  division: number | null;
  finished: boolean;
  games: N01GameResult[];
}

export interface N01Tournament {
  tournamentId: string;
  title: string;
  leagueId: string | null;
  status: number | null;
  /** `softdarts`: 1 → true, 0 → false, missing → null. Never guessed from the title. */
  softdarts: boolean | null;
  entries: N01Entry[];
  divisions: N01Division[];
  /** `lg_setting.schedule` — the base format. */
  schedule: N01ScheduleSlot[];
  /** `lg_setting.game_setting` — per-division overrides. */
  gameSettings: N01GameSetting[];
  /** `lg_result`, keyed by match id. */
  results: Map<string, N01MatchResult>;
}

/** One player on a team's roster (`team/player/list`). */
export interface N01RosterPlayer {
  /** Stable player id across seasons; `null` when n01 omitted it. */
  opid: string | null;
  /** Tournament-scoped player id. */
  oid: string;
  /** `tpid` of the team in this tournament. */
  teamId: string;
  /** `oname` */
  name: string;
}

/**
 * Per-player tournament statistics (`tournament/stats` → `player_stats_list`).
 * Optional metrics are `null` when n01 did not report them — never 0.
 */
export interface N01PlayerStats {
  opid: string | null;
  oid: string | null;
  teamId: string | null;
  name: string | null;
  score: number;
  darts: number;
  legs: number | null;
  /** Matches (games) played, when reported. */
  matches: number | null;
  legsWon: number | null;
  first9Score: number | null;
  first9Darts: number | null;
  highOut: number | null;
  bestLeg: number | null;
  ton: number | null;
  ton40: number | null;
  ton70: number | null;
  ton80: number | null;
}

/** One league fixture (`league/schedule/get`). */
export interface N01Fixture {
  /** `lsid` */
  matchId: string;
  /** Raw title as n01 shows it. */
  title: string;
  /** The two sides; the second is `null` for a bye. */
  homeTeamId: string;
  awayTeamId: string | null;
  /** `YYYY-MM-DD` when a date could be parsed, else `null`. */
  date: string | null;
  /** Position in n01's list, used for ordering when there is no date. */
  listIndex: number;
}

/** One game a team fielded in a past match (`team/order/list`). */
export interface N01OrderEntry {
  /** The match (`tmid`, or `lsid`), when given. */
  matchId: string | null;
  /** The game's `schid`; rows may identify the game by `position` only. */
  schid: string | null;
  /** `position` of the game in the match order (1-based), when given. */
  position: number | null;
  /** The players fielded, as tournament-scoped ids (`oid`) with `opid` when present. */
  players: { oid: string | null; opid: string | null; name: string | null }[];
}

/** One side of a played game (`match/list` → `statsData[i]`). */
export interface N01GameSide {
  /** `tpid` of the team. */
  teamId: string;
  /** The players in the order n01 lists them (`order[]`: the registered throwing order). */
  players: { oid: string | null; opid: string | null; name: string | null }[];
  /** `winLegs`: legs this side won in the game. */
  legsWon: number;
  /** `allScore` / `allDarts` / `allMarks`, when reported (`null`, never 0, when not). */
  score: number | null;
  darts: number | null;
  marks: number | null;
}

/**
 * One played game of a team match (`match/list`, filtered by team): who played it in which
 * order, and how it went. The only n01 source of per-game results by role
 * (docs/THROW_ORDER_MODEL.md §4) — `lg_result` holds match totals only.
 */
export interface N01GameRecord {
  /** `mid` */
  gameId: string;
  /** `tmid`: the team match the game belongs to. */
  matchId: string | null;
  schid: string | null;
  /** `match_type` lower-cased (`01`, `cricket`); `01` when missing, as n01 documents. */
  matchType: string;
  /** `startTime`, epoch seconds, when given. */
  startTime: number | null;
  sides: [N01GameSide, N01GameSide];
}
