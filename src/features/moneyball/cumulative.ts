import { ALGO_VERSION, BRIDGE_MIN_MATCHES, CUMULATIVE_ALGO_VERSION, CUMULATIVE_BASELINE, DEFAULT_MIN_MATCHES, SOFT_RESET_KEEP } from './config';
import { playerBases, seasonBases } from './divisionBase';
import { applyMatch, finalizePlayers, sortedValid } from './eloEngine';
import type { State } from './eloEngine';
import { normalizePlayerKey, validateMatch } from './normalize';
import { samePersonOids } from './samePerson';
import type { CumulativeInfo, MoneyballLeagueResult, MoneyballMatchInput, PlayerBaseStats, PlayerRef } from './types';

/** 名簿と個人成績の 1 行 (シーズンをまたぐ同一人物の照合に使う)。 */
export interface SeasonMember {
  oid: string;
  opid: string | null;
  name: string;
  teamId: string;
}

/** 1 シーズン分の入力 (`teams` は n01 の ID → 名前、`divisions` は添字がゲームの `division`)。 */
export interface CumulativeSeasonInput {
  leagueId: string;
  tournamentId: string;
  title: string;
  teams: readonly (readonly [string, string])[];
  divisions: readonly string[];
  matches: readonly MoneyballMatchInput[];
  players: readonly PlayerBaseStats[];
  /** `null`: 出場チームの名簿を読めていないので、このシーズンは照合しない。 */
  members: readonly SeasonMember[] | null;
  /** 公式結果よりゲームの行が少ないカードの数 (手入力・不戦など)。 */
  cardGaps?: number;
}

/** 通算の結果の版: 通算の式と、1 試合の式 (`ALGO_VERSION`) のどちらを変えても上がる。 */
export const CUMULATIVE_RESULT_VERSION = `${CUMULATIVE_ALGO_VERSION}/${ALGO_VERSION}`;

/** 通算に使えるゲーム: 全参加者に `oid` がある (名前だけでは、別シーズンの同名の別人と混ざる)。 */
export const isIdentified = (match: MoneyballMatchInput): boolean => [...match.teamA.players, ...match.teamB.players].every((p) => !!p.playerId?.trim());

/** 計算に使えるゲームの延べ出場数。 */
export const appearances = (matches: readonly MoneyballMatchInput[]): number =>
  matches.reduce((sum, match) => sum + (isIdentified(match) && !validateMatch(match) ? match.teamA.players.length + match.teamB.players.length : 0), 0);

/** 通算の結果が数えた、`index` 番目 (古い順、全 `count` 季) の季の延べ出場数。選手の `history` を季の切れ目で分けて数える。 */
export const countedAppearances = (result: MoneyballLeagueResult, index: number, count: number): number =>
  result.players.reduce((sum, { history, seasonBreaks = [] }) => {
    // 切れ目は初出場の次の季から 1 つずつある。各季の最初の点は、ゲームではなく開始時の Elo。
    const at = index - (count - 1 - seasonBreaks.length);
    return at < 0 ? sum : sum + (seasonBreaks[at] ?? history.length) - (at > 0 ? seasonBreaks[at - 1] : 0) - 1;
  }, 0);

const divisionKey = (title: string): string => title.normalize('NFKC').trim().replace(/\s+/gu, ' ');

/** シーズン前のソフトリセット: 基準レート `base` との差を一定の割合だけ残す。 */
export const softReset = (elo: number, base: number): number => base + SOFT_RESET_KEEP * (elo - base);

/** ディビジョンを頂点、橋渡しの選手がいることを辺とみなしたときの連結成分の数。 */
function components(nodes: readonly number[], edges: readonly [number, number][]): number {
  const parent = new Map(nodes.map((n) => [n, n]));
  const find = (n: number): number => (parent.get(n) === n ? n : find(parent.get(n)!));
  for (const [a, b] of edges) parent.set(find(a), find(b));
  return new Set(nodes.map(find)).size;
}

/**
 * 純粋関数。`seasons`: 古い順。Elo はシーズンをまたいで持ち越し、シーズンの切れ目で全選手 (休会中も)
 * ソフトリセットする (新しい季の所属部門の基準レートへ。休会中は最後に出た季のもの)。選手は n01 の `oid` (シーズンで変わった人は `samePersonOids`) で同じ人とみなす。
 * 通し順位は、ディビジョン間で選手が行き来して Elo がつながっているとき (`cumulative.connected`) だけ総合順位。
 */
export function computeCumulative(seasons: readonly CumulativeSeasonInput[], baseline: 'weighted' | 'latest' = CUMULATIVE_BASELINE): MoneyballLeagueResult {
  const skipped: MoneyballLeagueResult['skipped'] = {};
  // どのシーズンも部門が 1 つなら、名前が季ごとに違っても同じ部門とみなす (名前は新しい季のもの)。
  const single = seasons.every((season) => season.divisions.length <= 1);
  const names: string[] = [];
  for (const season of [...seasons].reverse()) for (const title of season.divisions) if (!names.some((n) => divisionKey(n) === divisionKey(title))) names.push(title);
  if (single) names.splice(1);
  names.sort((a, b) => divisionKey(a).localeCompare(divisionKey(b), 'ja'));
  const divisionOf = (title: string): number => (single ? 0 : names.findIndex((n) => divisionKey(n) === divisionKey(title)));

  const states = new Map<string, State>();
  /** 最後に出場した季の所属部門の基準レート。 */
  const bases = new Map<string, number>();
  const breaks = new Map<string, number[]>();
  const last = new Map<string, number>();
  const lastDivision = new Map<string, number | null>();
  const perDivision = new Map<string, Map<number, number>>();
  const perSeason = new Map<string, number[]>();
  let matchCount = 0;
  // ゲームの部門が部門表にない (表の欠け): つながりを確かめられない。
  let missingDivision = false;

  const alias = samePersonOids(seasons);
  const same = <T extends PlayerRef>(player: T): T => {
    const to = alias.get(player.playerId?.trim() ?? '');
    return to ? { ...player, playerId: to } : player;
  };

  seasons.forEach((season, index) => {
    // シーズンをまたぐ同一人物は `oid` だけで決める。`oid` のない参加者は名前で別シーズンの別人と混ざるので、そのゲームは使わない。
    const identified = season.matches.filter((match) => {
      const known = isIdentified(match);
      if (!known) skipped.unidentified_player = (skipped.unidentified_player ?? 0) + 1;
      return known;
    });
    missingDivision ||= identified.some((match) => match.division !== null && season.divisions[match.division] === undefined);
    const valid = sortedValid(
      identified.map((match) => ({ ...match, teamA: { ...match.teamA, players: match.teamA.players.map(same) }, teamB: { ...match.teamB, players: match.teamB.players.map(same) } })),
      skipped,
    );
    matchCount += valid.length;
    // この季の所属を先に決めてからリセットする。序列はこの季の部門表から (表示用に統合した `names` の添字は使わない)。
    for (const [key, base] of playerBases(valid, seasonBases(season.leagueId, season.divisions))) bases.set(key, base);
    for (const state of states.values()) {
      state.elo = softReset(state.elo, bases.get(state.key)!);
      state.history.push(state.elo);
      breaks.set(state.key, [...(breaks.get(state.key) ?? []), state.history.length - 1]);
    }
    for (const played of valid) {
      const match = { ...played, division: played.division === null || season.divisions[played.division] === undefined ? null : divisionOf(season.divisions[played.division]) };
      applyMatch(states, match, bases);
      for (const player of [...match.teamA.players, ...match.teamB.players]) {
        const key = normalizePlayerKey(player)!;
        last.set(key, index);
        lastDivision.set(key, match.division);
        const counts = perSeason.get(key) ?? seasons.map(() => 0);
        counts[index] += 1;
        perSeason.set(key, counts);
        if (match.division !== null) {
          const divisions = perDivision.get(key) ?? new Map<number, number>();
          divisions.set(match.division, (divisions.get(match.division) ?? 0) + 1);
          perDivision.set(key, divisions);
        }
      }
    }
  });

  const edges = new Map<string, { a: number; b: number; players: number }>();
  let bridgePlayers = 0;
  for (const divisions of perDivision.values()) {
    const joined = [...divisions].filter(([, n]) => n >= BRIDGE_MIN_MATCHES).map(([d]) => d).sort((a, b) => a - b);
    if (joined.length > 1) bridgePlayers += 1;
    for (const [i, a] of joined.entries()) {
      for (const b of joined.slice(i + 1)) {
        const edge = edges.get(`${a}-${b}`) ?? { a, b, players: 0 };
        edge.players += 1;
        edges.set(`${a}-${b}`, edge);
      }
    }
  }
  const nodes = names.map((_, i) => i);
  const parts = nodes.length === 0 ? 1 : components(nodes, [...edges.values()].map((e) => [e.a, e.b]));
  const connected = parts === 1 && !missingDivision;

  // 基準 3DA: シーズンごとの値を、そのシーズンの出場ゲーム数で重み付けする (または最新シーズンだけ)。
  const stats = new Map<string, number | null>();
  for (const key of states.keys()) {
    const counts = perSeason.get(key) ?? [];
    let sum = 0;
    let weight = 0;
    seasons.forEach((season, index) => {
      if (baseline === 'latest' && index !== seasons.length - 1) return;
      const value = season.players.find((p) => p.compositeStatsValue !== null && normalizePlayerKey(same(p)) === key)?.compositeStatsValue ?? null;
      if (value !== null && counts[index] > 0) {
        sum += value * counts[index];
        weight += counts[index];
      }
    });
    stats.set(key, weight > 0 ? sum / weight : null);
  }

  // 最後に出たゲームの部門 (不明なら不明): 非連結のときの百分位・タグも、表示と同じ所属で数える。
  for (const [key, state] of states) state.division = lastDivision.get(key) ?? null;
  const players = finalizePlayers(states, [], connected, stats).map((player) => {
    const lastIndex = last.get(player.key)!;
    const name = seasons[lastIndex].teams.find(([id]) => id === player.teamId)?.[1];
    // チームは名前で絞る (シーズンごとに ID が変わる)。`lastTeamId` はそのシーズンの ID。
    return { ...player, teamId: name ?? player.teamId, lastTeamId: player.teamId, seasonBreaks: breaks.get(player.key) ?? [], lastSeasonId: seasons[lastIndex].tournamentId, lastSeasonTitle: seasons[lastIndex].title };
  });

  const sums = new Map<number, { total: number; players: number }>();
  for (const player of players) {
    if (last.get(player.key) !== seasons.length - 1 || player.division === null || player.matches < DEFAULT_MIN_MATCHES) continue;
    const entry = sums.get(player.division) ?? { total: 0, players: 0 };
    sums.set(player.division, { total: entry.total + player.elo, players: entry.players + 1 });
  }
  const cumulative: CumulativeInfo = {
    seasons: seasons.map((s) => ({ id: s.tournamentId, title: s.title })),
    divisions: names,
    connected,
    components: parts,
    bridgePlayers,
    divisionAverages: [...sums].sort(([a], [b]) => a - b).map(([division, { total, players: n }]) => ({ division, average: total / n, players: n })),
    baseline,
    cardGaps: seasons.reduce((sum, season) => sum + (season.cardGaps ?? 0), 0),
  };
  return { algoVersion: CUMULATIVE_RESULT_VERSION, players, matchCount, skipped, cumulative };
}
