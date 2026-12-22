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

/** 空にすると機能全体が無効になる (ロールバック用)。 */
export const MONEYBALL_ENABLED_LEAGUES: ReadonlySet<string> = new Set(['ATDO']);

/** `league`: 既知リーグのキー ("ATDO") か n01 のリーグ ID。 */
export function isMoneyballEnabled(league: string | null | undefined): boolean {
  if (!league) return false;
  return MONEYBALL_ENABLED_LEAGUES.has(knownLeague(league)?.key ?? league);
}
