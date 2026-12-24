import { ALGO_VERSION, BASE_K, DEFAULT_MIN_MATCHES, TAG_RULES, UPSET_ELO_DIFF_THRESHOLD } from './config';
import { playerBases } from './divisionBase';
import { normalizePlayerKey, resolveFormatAndWeight, validateMatch } from './normalize';
import type { MoneyballLeagueResult, MoneyballMatchInput, MoneyballTag, PlayerBaseStats, PlayerMoneyballMetrics } from './types';

const EPSILON = 1e-9;

export interface State extends Omit<PlayerMoneyballMetrics, 'sos' | 'statsValue' | 'overperformance' | 'tags'> {
  faced: { weight: number; rating: number }[];
}

/** 対戦前の平均 Elo が基準以上高い相手を格上とする。 */
export const isUpsetChance = (own: number, opponent: number): boolean => opponent - own >= UPSET_ELO_DIFF_THRESHOLD - EPSILON;

/** 対戦相手の対戦前 Elo の、人数の重み付き平均。 */
export function strengthOfSchedule(faced: readonly { weight: number; rating: number }[]): number {
  return faced.reduce((sum, f) => sum + f.weight * f.rating, 0) / faced.reduce((sum, f) => sum + f.weight, 0);
}

/** 同率は中点順位。0 (最下位)〜100 (最上位)。母集団が 1 人以下なら `null`。 */
export function percentiles(values: readonly number[]): (number | null)[] {
  if (values.length <= 1) return values.map(() => null);
  return values.map((value) => {
    const below = values.filter((other) => other < value - EPSILON).length;
    const equal = values.filter((other) => Math.abs(other - value) <= EPSILON).length;
    return ((below + (equal - 1) / 2) / (values.length - 1)) * 100;
  });
}

/** 計算に使えるゲームだけを、開始時刻 → matchId の順に並べる (理由別の除外数は `skipped` に足す)。 */
export function sortedValid(matches: readonly MoneyballMatchInput[], skipped: MoneyballLeagueResult['skipped']): MoneyballMatchInput[] {
  const valid = matches.filter((match) => {
    const reason = validateMatch(match);
    if (reason) skipped[reason] = (skipped[reason] ?? 0) + 1;
    return !reason;
  });
  return valid.sort((a, b) => a.startTimeMs! - b.startTimeMs! || (a.matchId < b.matchId ? -1 : a.matchId > b.matchId ? 1 : 0));
}

/** 1 ゲームを `states` に反映する (初出場の選手は `bases` の基準レートから)。ゼロサム。 */
export function applyMatch(states: Map<string, State>, match: MoneyballMatchInput, bases: ReadonlyMap<string, number>): void {
  const stateOf = (playerId: string | null, name: string, key: string): State => {
    let state = states.get(key);
    if (!state) {
      const elo = bases.get(key)!;
      state = { key, playerId: playerId?.trim() || null, name, teamId: '', division: null, matches: 0, wins: 0, draws: 0, losses: 0, elo, lastDelta: 0, history: [elo], upsetGames: 0, upsetWins: 0, upsetPoints: 0, deciderGames: 0, deciderWins: 0, faced: [] };
      states.set(key, state);
    }
    return state;
  };
  const teams = [match.teamA, match.teamB].map((team) => {
    const members = team.players.map((p) => stateOf(p.playerId, p.name, normalizePlayerKey(p)!));
    team.players.forEach((p, i) => Object.assign(members[i], { name: p.name || members[i].name, teamId: team.teamId, division: match.division ?? members[i].division }));
    return { members, legs: team.legs!, rating: members.reduce((sum, m) => sum + m.elo, 0) / members.length };
  });
  const [a, b] = teams;
  const { weight } = resolveFormatAndWeight(a.members.length)!;
  const expectedA = 1 / (1 + 10 ** ((b.rating - a.rating) / 400));
  const scoreA = a.legs > b.legs ? 1 : a.legs < b.legs ? 0 : 0.5;
  const deltaA = BASE_K * weight * (scoreA - expectedA);
  const decider = Math.abs(a.legs - b.legs) === 1 && Math.max(a.legs, b.legs) >= 2;

  teams.forEach((team, index) => {
    const opponent = teams[1 - index];
    const score = index === 0 ? scoreA : 1 - scoreA;
    const expected = index === 0 ? expectedA : 1 - expectedA;
    const delta = index === 0 ? deltaA : -deltaA;
    const underdog = isUpsetChance(team.rating, opponent.rating);
    for (const m of team.members) {
      m.matches += 1;
      if (score === 1) m.wins += 1;
      else if (score === 0) m.losses += 1;
      else m.draws += 1;
      m.elo += delta;
      m.lastDelta = delta;
      m.history.push(m.elo);
      m.faced.push({ weight, rating: opponent.rating });
      if (underdog) {
        m.upsetGames += 1;
        if (score === 1) {
          m.upsetWins += 1;
          m.upsetPoints += weight * (1 - expected);
        }
      }
      if (decider) {
        m.deciderGames += 1;
        if (score === 1) m.deciderWins += 1;
      }
    }
  });
}

/**
 * 集計後の指標。`leagueWide`: 勝負強さの母集団を全選手にする (別ディビジョンの Elo が橋渡しで比べられるとき)。
 * そうでなければディビジョン内 (ディビジョンがなければ全体)。タグの百分位は常にディビジョン内。
 */
export function finalizePlayers(states: ReadonlyMap<string, State>, baseStats: readonly PlayerBaseStats[], leagueWide = false, statsOverride?: ReadonlyMap<string, number | null>): PlayerMoneyballMetrics[] {
  const statsByKey = statsOverride ?? new Map(baseStats.map((s) => [normalizePlayerKey(s), s.compositeStatsValue]));
  const players: PlayerMoneyballMetrics[] = [...states.values()]
    .sort((a, b) => (a.key < b.key ? -1 : 1))
    .map(({ faced, ...state }) => ({ ...state, sos: strengthOfSchedule(faced), statsValue: statsByKey.get(state.key) ?? null, overperformance: null, tags: [] }));

  const overperformance = (pool: PlayerMoneyballMetrics[]): void => {
    const rated = pool.filter((p) => p.statsValue !== null);
    const elo = percentiles(rated.map((p) => p.elo));
    const stats = percentiles(rated.map((p) => p.statsValue!));
    rated.forEach((p, i) => {
      if (elo[i] !== null) p.overperformance = elo[i]! - stats[i]!;
    });
  };
  // ディビジョンをまたぐ対戦がないので、順位はディビジョン内で付ける (ディビジョンがなければ全体)。
  const groups = new Map<number | null, PlayerMoneyballMetrics[]>();
  for (const player of players) {
    if (player.matches < DEFAULT_MIN_MATCHES) continue;
    const group = groups.get(player.division) ?? [];
    group.push(player);
    groups.set(player.division, group);
  }
  if (leagueWide) overperformance([...groups.values()].flat());
  for (const group of groups.values()) {
    if (!leagueWide) overperformance(group);
    const rated = group.filter((p) => p.statsValue !== null);
    const stats = percentiles(rated.map((p) => p.statsValue!));
    const sos = percentiles(group.map((p) => p.sos));
    const statsPercentile = new Map(rated.map((p, i) => [p, stats[i]]));
    group.forEach((p, i) => {
      const tags: MoneyballTag[] = [];
      if (p.upsetGames >= TAG_RULES.giantKiller.minUpsetGames && p.upsetWins / p.upsetGames >= TAG_RULES.giantKiller.minWinRate) tags.push('giant_killer');
      if (p.deciderGames >= TAG_RULES.clutchWinner.minDeciders && p.deciderWins / p.deciderGames >= TAG_RULES.clutchWinner.minWinRate) tags.push('clutch_winner');
      if ((statsPercentile.get(p) ?? -1) >= TAG_RULES.topPercentile) tags.push('high_firepower');
      if ((sos[i] ?? -1) >= TAG_RULES.topPercentile) tags.push('tough_schedule');
      p.tags = tags;
    });
  }
  return players;
}

/** 純粋関数 (入力は変更しない)。1 シーズン分のゲームを渡す: Elo は毎回、所属部門の基準レートから始まる。`bases`: `seasonBases` (なければ全員 1500)。 */
export function computeMoneyball(matches: readonly MoneyballMatchInput[], baseStats: readonly PlayerBaseStats[], bases: readonly number[] = []): MoneyballLeagueResult {
  const skipped: MoneyballLeagueResult['skipped'] = {};
  const valid = sortedValid(matches, skipped);
  const states = new Map<string, State>();
  const starts = playerBases(valid, bases);
  for (const match of valid) applyMatch(states, match, starts);
  return { algoVersion: ALGO_VERSION, players: finalizePlayers(states, baseStats), matchCount: valid.length, skipped };
}
