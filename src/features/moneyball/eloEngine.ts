import { ALGO_VERSION, BASE_K, DEFAULT_MIN_MATCHES, INITIAL_ELO, TAG_RULES, UPSET_ELO_DIFF_THRESHOLD } from './config';
import { normalizePlayerKey, resolveFormatAndWeight, validateMatch } from './normalize';
import type { MoneyballLeagueResult, MoneyballMatchInput, MoneyballTag, PlayerBaseStats, PlayerMoneyballMetrics } from './types';

const EPSILON = 1e-9;

interface State extends Omit<PlayerMoneyballMetrics, 'sos' | 'statsValue' | 'overperformance' | 'tags'> {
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

/** 純粋関数 (入力は変更しない)。1 シーズン分のゲームを渡す: Elo はここで毎回初期値から始まる。 */
export function computeMoneyball(matches: readonly MoneyballMatchInput[], baseStats: readonly PlayerBaseStats[]): MoneyballLeagueResult {
  const skipped: MoneyballLeagueResult['skipped'] = {};
  const valid = matches.filter((match) => {
    const reason = validateMatch(match);
    if (reason) skipped[reason] = (skipped[reason] ?? 0) + 1;
    return !reason;
  });
  valid.sort((a, b) => a.startTimeMs! - b.startTimeMs! || (a.matchId < b.matchId ? -1 : a.matchId > b.matchId ? 1 : 0));

  const states = new Map<string, State>();
  const stateOf = (playerId: string | null, name: string, key: string): State => {
    let state = states.get(key);
    if (!state) {
      state = { key, playerId: playerId?.trim() || null, name, teamId: '', division: null, matches: 0, wins: 0, draws: 0, losses: 0, elo: INITIAL_ELO, lastDelta: 0, history: [INITIAL_ELO], upsetGames: 0, upsetWins: 0, upsetPoints: 0, deciderGames: 0, deciderWins: 0, faced: [] };
      states.set(key, state);
    }
    return state;
  };

  for (const match of valid) {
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

  const statsByKey = new Map(baseStats.map((s) => [normalizePlayerKey(s), s.compositeStatsValue]));
  const players: PlayerMoneyballMetrics[] = [...states.values()]
    .sort((a, b) => (a.key < b.key ? -1 : 1))
    .map(({ faced, ...state }) => ({ ...state, sos: strengthOfSchedule(faced), statsValue: statsByKey.get(state.key) ?? null, overperformance: null, tags: [] }));

  // ディビジョンをまたぐ対戦がないので、順位はディビジョン内で付ける (ディビジョンがなければ全体)。
  const groups = new Map<number | null, PlayerMoneyballMetrics[]>();
  for (const player of players) {
    if (player.matches < DEFAULT_MIN_MATCHES) continue;
    const group = groups.get(player.division) ?? [];
    group.push(player);
    groups.set(player.division, group);
  }
  for (const group of groups.values()) {
    const rated = group.filter((p) => p.statsValue !== null);
    const elo = percentiles(rated.map((p) => p.elo));
    const stats = percentiles(rated.map((p) => p.statsValue!));
    const sos = percentiles(group.map((p) => p.sos));
    const statsPercentile = new Map(rated.map((p, i) => [p, stats[i]]));
    rated.forEach((p, i) => {
      if (elo[i] !== null) p.overperformance = elo[i]! - stats[i]!;
    });
    group.forEach((p, i) => {
      const tags: MoneyballTag[] = [];
      if (p.upsetGames >= TAG_RULES.giantKiller.minUpsetGames && p.upsetWins / p.upsetGames >= TAG_RULES.giantKiller.minWinRate) tags.push('giant_killer');
      if (p.deciderGames >= TAG_RULES.clutchWinner.minDeciders && p.deciderWins / p.deciderGames >= TAG_RULES.clutchWinner.minWinRate) tags.push('clutch_winner');
      if ((statsPercentile.get(p) ?? -1) >= TAG_RULES.topPercentile) tags.push('high_firepower');
      if ((sos[i] ?? -1) >= TAG_RULES.topPercentile) tags.push('tough_schedule');
      p.tags = tags;
    });
  }

  return { algoVersion: ALGO_VERSION, players, matchCount: valid.length, skipped };
}
