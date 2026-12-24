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
  /** 初期値 (所属部門の基準レート) と、各ゲーム後の Elo (古い順)。 */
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
  /** 通算のみ。`history` のうち、各シーズンの最初の点 (ソフトリセット後) の添字。2 季目以降のもの。 */
  seasonBreaks?: number[];
  /** 通算のみ。最後に出場したシーズンと、そのときのディビジョン (`CumulativeInfo.divisions` の添字は `division`)。チーム名は `teamId` (通算では名前)、そのシーズンのチーム ID は `lastTeamId`。 */
  lastTeamId?: string;
  lastSeasonId?: string;
  lastSeasonTitle?: string;
}

/** 通算 (直近の複数シーズン) の付随情報。 */
export interface CumulativeInfo {
  /** 古い順。 */
  seasons: { id: string; title: string }[];
  /** ディビジョン名 (添字は選手の `division`)。シーズン間は表記で突き合わせる。 */
  divisions: string[];
  /** 全ディビジョンが、移籍した選手でつながっている: 通し順位を正式な総合順位として扱える。 */
  connected: boolean;
  /** つながっていないディビジョンの塊の数 (連結なら 1)。 */
  components: number;
  /** 2 つ以上のディビジョンで一定数以上出場した選手の数。 */
  bridgePlayers: number;
  /** 最新シーズンに出場した (規定試合数以上の) 選手の、所属ディビジョン別の平均 Elo。 */
  divisionAverages: { division: number; average: number; players: number }[];
  /** 勝負強さの基準 3DA: シーズン試合数の加重平均か、最新シーズンのみ。 */
  baseline: 'weighted' | 'latest';
  /** 公式結果よりゲームの行が少ないカードの数 (古い保存にはない)。 */
  cardGaps?: number;
}

export interface MoneyballLeagueResult {
  algoVersion: string;
  players: PlayerMoneyballMetrics[];
  matchCount: number;
  skipped: Partial<Record<SkipReason, number>>;
  /** 通算のときだけ。 */
  cumulative?: CumulativeInfo;
}
