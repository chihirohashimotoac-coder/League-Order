/** 全部門の中央、かつ部門の序列が分からないときの基準レート。 */
export const INITIAL_ELO = 1500;
/** 隣り合う部門の基準レートの差 (全リーグ共通)。 */
export const DIVISION_ELO_STEP = 75;
export const BASE_K = 32;
export const UPSET_ELO_DIFF_THRESHOLD = 50;
export const DEFAULT_MIN_MATCHES = 5;
/** 計算式・タグの条件を変えたら上げる: 保存済みの結果は試合キャッシュから作り直す。 */
export const ALGO_VERSION = '1.1.0';

/** 自動タグの条件。どれも最低出場試合数 (`DEFAULT_MIN_MATCHES`) 以上の選手だけに付く。 */
export const TAG_RULES = {
  giantKiller: { minUpsetGames: 2, minWinRate: 0.5 },
  clutchWinner: { minDeciders: 4, minWinRate: 0.6 },
  /** `high_firepower` (3DA) と `tough_schedule` (対戦強度): 同じディビジョン内のこのパーセンタイル以上。 */
  topPercentile: 80,
} as const;

/** 通算 (直近の最大 4 季): ソフトリセットは所属部門の基準レートとの差を 95 % 残す。 */
export const CUMULATIVE_SEASONS = 4;
export const SOFT_RESET_KEEP = 0.95;
/** ディビジョン間の橋渡しとみなす最低出場ゲーム数 (両方のディビジョンで)。 */
export const BRIDGE_MIN_MATCHES = 3;
/** 通算の計算式を変えたら上げる: 保存した通算は保存した試合から作り直す。 */
export const CUMULATIVE_ALGO_VERSION = '1.2.0';
/** 通算の勝負強さの基準 3DA (実データでの比較は PR の報告)。 */
export const CUMULATIVE_BASELINE: 'weighted' | 'latest' = 'weighted';
/** 端末に保存を残すリーグの数。超えたら、保存がいちばん古いリーグから消す。 */
export const CACHED_LEAGUES = 5;
