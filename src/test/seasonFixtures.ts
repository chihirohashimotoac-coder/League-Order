import type { OrderVersion, SavedOrder } from '../domain/types';
import type { Snapshot } from '../storage/repository';

/** 確定済みの版を 1 つ持つオーダー。その版は `playerId` に Singles の出場 `count` 回を与える。 */
export function finalizedOrder(snapshot: Snapshot, id: string, playerId: string, count = 2, version = 1): SavedOrder {
  const team = snapshot.teams[0];
  const players = snapshot.players.filter((player) => player.teamId === team.id);
  const format = snapshot.formats[0];
  const order: SavedOrder = {
    id,
    teamId: team.id,
    title: id,
    createdAt: 1,
    updatedAt: version,
    input: {
      teamId: team.id,
      formatId: format.id,
      games: format.games,
      players,
      participants: players.map((player) => ({ playerId: player.id, include: true, excludedGameIds: [], excludedKinds: [] })),
      pairs: [],
      locks: [],
      preset: 'BALANCED',
      weights: snapshot.settings.customWeights,
      settings: snapshot.settings.optimizer,
      discipline: 'UNSPECIFIED',
    },
    solution: {
      assignments: [],
      tallies: [],
      score: { strength: 0, gameFit: 0, pairFit: 0, fairness: 0, novelty: 0, consecutivePenalty: 0, seasonImbalance: 0, total: 0, display: 0 },
      metrics: { totalSlots: 10, participantCount: 5, appearanceSpread: 0, appearanceStdDev: 0, fairnessExcess: 0, maxConsecutive: 1, averageRating: null, hasImputedRating: false },
      explanation: { games: [], overall: [] },
      warnings: [],
      meta: { stage: 'dfs', exhaustive: true, nodesVisited: 0, elapsedMs: 0, label: 'バランス', presetKey: 'BALANCED' },
    },
    versions: [],
    seasonApplied: false,
  };
  return { ...order, versions: [versionOf(order, playerId, count, version)] };
}

export function versionOf(order: SavedOrder, playerId: string, count: number, version: number): OrderVersion {
  const games = Array.from({ length: count }, (_, i) => ({ id: `s${i + 1}`, order: i + 1, name: `Singles ${i + 1}`, kinds: ['SINGLES' as const], playerCount: 1 }));
  return {
    version,
    finalizedAt: version,
    fingerprint: `${order.id}:v${version}:${playerId}:${count}`,
    assignments: games.map((game) => ({ gameId: game.id, playerIds: [playerId] })),
    games,
    players: order.input.players,
    participants: order.input.participants,
    match: { leagueName: '', teamName: '', opponentName: '', matchDate: '' },
    tallies: [{ playerId, count, seasonBefore: 0, seasonTotal: count, effectiveRating: null, ratingImputed: false, maxConsecutive: count, countByKind: { SINGLES: count } }],
    appearances: [{ playerId, count, byKind: { SINGLES: count } }],
    label: 'バランス',
    hasImputedRating: false,
  };
}

/** `order` を改版したもの (前の版は残る)。 */
export function revised(order: SavedOrder, playerId: string, count: number): SavedOrder {
  const next = order.versions.length + 1;
  return { ...order, updatedAt: next, versions: [...order.versions, versionOf(order, playerId, count, next)] };
}
