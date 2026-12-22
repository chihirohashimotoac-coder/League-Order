/** Elo+ 指標 (内部名 moneyball): n01 のリーグ戦データから独自に算出する参考指標 (n01 公式レートではない)。 */

export interface PlayerRef {
  playerId: string | null;
  name: string;
}

export interface MoneyballTeamInput {
  teamId: string;
  players: PlayerRef[];
  legs: number | null;
}

/** 1 ゲーム (シングルス 1 枠など)。 */
export interface MoneyballMatchInput {
  matchId: string;
  startTimeMs: number | null;
  finished: boolean;
  division: number | null;
  /** 対戦カード (公式結果 `lg_result` と同じキー)。 */
  card: string | null;
  /** ゲーム枠の人数 (`num_part`)。分からなければ `null`。 */
  expectedTeamSize: number | null;
  teamA: MoneyballTeamInput;
  teamB: MoneyballTeamInput;
}

export interface PlayerBaseStats extends PlayerRef {
  /** Elo と比べる基準値: n01 のシーズン 3DA (`n01Avg3`)。 */
  compositeStatsValue: number | null;
}

export type SkipReason =
  | 'unfinished'
  | 'invalid_time'
  | 'empty_team'
  | 'size_mismatch'
  | 'unsupported_size'
  | 'unidentified_player'
  | 'duplicate_player'
  | 'no_result';

export type MoneyballTag = 'giant_killer' | 'clutch_winner' | 'high_firepower' | 'tough_schedule';

export interface PlayerMoneyballMetrics {
  key: string;
  playerId: string | null;
  name: string;
  teamId: string;
  division: number | null;
  matches: number;
  wins: number;
  draws: number;
  losses: number;
  elo: number;
  /** 直近のゲームでの変動。 */
  lastDelta: number;
  /** 初期値と、各ゲーム後の Elo (古い順)。 */
  history: number[];
  upsetGames: number;
  upsetWins: number;
  upsetPoints: number;
  deciderGames: number;
  deciderWins: number;
  sos: number;
  statsValue: number | null;
  /** Elo パーセンタイル − 3DA パーセンタイル (ディビジョン内)。母集団の外は `null`。 */
  overperformance: number | null;
  tags: MoneyballTag[];
}

export interface MoneyballLeagueResult {
  algoVersion: string;
  players: PlayerMoneyballMetrics[];
  matchCount: number;
  skipped: Partial<Record<SkipReason, number>>;
}
