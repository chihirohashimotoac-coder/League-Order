import { knownLeague } from '../../integrations/n01/leagueRegistry';

export const INITIAL_ELO = 1500;
export const BASE_K = 32;
export const UPSET_ELO_DIFF_THRESHOLD = 50;
export const DEFAULT_MIN_MATCHES = 5;
/** 計算式・タグの条件を変えたら上げる: 保存済みの結果は試合キャッシュから作り直す。 */
export const ALGO_VERSION = '1.0.1';

/** 自動タグの条件。どれも最低出場試合数 (`DEFAULT_MIN_MATCHES`) 以上の選手だけに付く。 */
export const TAG_RULES = {
  giantKiller: { minUpsetGames: 2, minWinRate: 0.5 },
  clutchWinner: { minDeciders: 4, minWinRate: 0.6 },
  /** `high_firepower` (3DA) と `tough_schedule` (対戦強度): 同じディビジョン内のこのパーセンタイル以上。 */
  topPercentile: 80,
} as const;

/** 通算 (直近 4 季): ソフトリセットは前のシーズンの Elo の差を 75 % 残す。 */
export const CUMULATIVE_SEASONS = 4;
export const SOFT_RESET_KEEP = 0.75;
/** ディビジョン間の橋渡しとみなす最低出場ゲーム数 (両方のディビジョンで)。 */
export const BRIDGE_MIN_MATCHES = 3;
/** 通算の計算式を変えたら上げる: 保存した通算は保存した試合から作り直す。 */
export const CUMULATIVE_ALGO_VERSION = '1.0.1';
/** 通算の勝負強さの基準 3DA (実データでの比較は PR の報告)。 */
export const CUMULATIVE_BASELINE: 'weighted' | 'latest' = 'weighted';

/** 空にすると機能全体が無効になる (ロールバック用)。 */
export const MONEYBALL_ENABLED_LEAGUES: ReadonlySet<string> = new Set(['ATDO']);

/** `league`: 既知リーグのキー ("ATDO") か n01 のリーグ ID。 */
export function isMoneyballEnabled(league: string | null | undefined): boolean {
  if (!league) return false;
  return MONEYBALL_ENABLED_LEAGUES.has(knownLeague(league)?.key ?? league);
}
