import { knownLeague } from '../../integrations/n01/leagueRegistry';
import { DIVISION_ELO_STEP, INITIAL_ELO } from './config';
import { normalizePlayerKey } from './normalize';
import type { MoneyballMatchInput } from './types';

/**
 * 上下関係を確かめた部門だけ (上位から)。ATDO の D (2026 4th から) と TDO の BD (2025/3rd まで) は、
 * 前後の季のチームの昇降格で、それぞれ C・BC の下と確かめた (2026-12-24)。ここにない部門・リーグは推測で並べない。
 */
const DIVISION_ORDER: Readonly<Record<string, readonly string[]>> = {
  ATDO: ['A', 'B', 'C', 'D'],
  TDA: ['A', 'B', 'C', 'D'],
  TDO: ['SA', 'SB', 'SC', 'AA', 'AB', 'AC', 'AD', 'AE', 'AF', 'BA', 'BB', 'BC', 'BD'],
};
/** 部門の序列が分かっているリーグ。 */
export const RANKED_LEAGUES = Object.keys(DIVISION_ORDER);

/** 「Aディビジョン」「A division」→「A」、「Division SA (木)」→「SA」。 */
const divisionCode = (title: string): string =>
  title.normalize('NFKC').trim().replace(/\s*\([月火水木金土日](?:曜日?)?\)$/u, '').replace(/^division\s+|\s*(?:division|ディビジョン)$/iu, '').toUpperCase();

/** 部門ごとの序列 (最上位が 0。添字は `titles` と同じ)。1 つでも分からない・重複する・途中の部門が抜けているなら `null`。 */
function divisionRanks(leagueId: string | null, titles: readonly string[]): number[] | null {
  const order = DIVISION_ORDER[knownLeague(leagueId ?? '')?.key ?? ''];
  if (!order) return null;
  const places = titles.map((title) => order.indexOf(divisionCode(title)));
  // 段の先頭 (A・SA・AA・BA) 以外は、すぐ上の部門も要る。
  if (new Set(places).size !== places.length || places.some((at) => at < 0 || (!order[at].endsWith('A') && !places.includes(at - 1)))) return null;
  return places.map((at) => places.filter((other) => other < at).length);
}

/** 基準レート: `count` 部門のうち、上から `rank` 番目 (最上位が 0)。全リーグ共通。 */
export const divisionBase = (count: number, rank: number): number => INITIAL_ELO + ((count - 1) / 2 - rank) * DIVISION_ELO_STEP;

/** そのシーズンの部門ごとの基準レート (添字はゲームの `division`)。序列が分からなければ空 (`playerBases` は 1500 にする)。 */
export const seasonBases = (leagueId: string | null, titles: readonly string[]): number[] => (divisionRanks(leagueId, titles) ?? []).map((rank) => divisionBase(titles.length, rank));

/** そのシーズンに出場した選手 (キー) → 所属部門の基準レート。所属が 1 つに決まらなければ 1500。`valid`: 計算に使うゲームだけ。 */
export function playerBases(valid: readonly MoneyballMatchInput[], bases: readonly number[]): Map<string, number> {
  const divisions = new Map<string, Set<number>>();
  for (const { division, teamA, teamB } of valid) {
    for (const player of [...teamA.players, ...teamB.players]) {
      const key = normalizePlayerKey(player)!;
      const seen = divisions.get(key) ?? new Set();
      divisions.set(key, division === null ? seen : seen.add(division));
    }
  }
  return new Map([...divisions].map(([key, seen]) => [key, (seen.size === 1 ? bases[[...seen][0]] : undefined) ?? INITIAL_ELO]));
}
