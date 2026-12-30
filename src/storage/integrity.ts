import type { AppearanceRecord, SeasonCommit } from '../domain/types';
import { distinctPairs } from '../domain/games/pairKey';
import { createId } from '../utils/id';
import { sameValue } from '../utils/merge';
import type { Snapshot } from './repository';

type SeasonData = Pick<Snapshot, 'teams' | 'players' | 'orders' | 'seasonCommits'>;

function problemOf(commit: SeasonCommit, { orders, players }: SeasonData): string | null {
  const order = orders.find((entry) => entry.id === commit.id);
  if (!order) return '反映元のオーダーがありません';
  if (order.teamId !== commit.teamId || order.input.teamId !== commit.teamId) return 'オーダーとチームが一致しません';
  // 名簿から削除された選手は問わない (取り消しても、動かす累計がない)。
  const counted = new Set(commit.appearances.map((record) => record.playerId));
  if (players.some((player) => counted.has(player.id) && player.teamId !== commit.teamId)) return '反映した選手が、名簿では別のチームにいます';
  const version = order.versions.find((entry) => entry.version === commit.committedVersion);
  if (!version) return `反映した確定版 v${commit.committedVersion} がオーダーにありません`;
  const guests = new Set(version.players.filter((player) => player.guest).map((player) => player.id));
  const find = (list: readonly AppearanceRecord[], id: string): AppearanceRecord | undefined => list.find((record) => record.playerId === id);
  // 助っ人は累計に数えない。助っ人を除くようになる前の台帳には残っていることがあるので、その分は問わない。
  const expected = version.appearances.filter((record) => !guests.has(record.playerId));
  const same = (a: AppearanceRecord, b: AppearanceRecord | undefined): boolean => a.count === b?.count && sameValue(a.byKind, b.byKind);
  if (!expected.every((record) => same(record, find(commit.appearances, record.playerId))) || !commit.appearances.every((record) => same(record, find(version.appearances, record.playerId)))) {
    return `反映した回数が確定版 v${commit.committedVersion} と一致しません`;
  }
  return null;
}

/** シーズン台帳の矛盾: 反映の取り消しや再反映で、累計を正しい値にできない。 */
export function ledgerProblems(data: SeasonData): string[] {
  return data.seasonCommits.flatMap((commit) => {
    const problem = problemOf(commit, data);
    if (!problem) return [];
    const title = data.orders.find((order) => order.id === commit.id)?.title ?? commit.id;
    return [`シーズン台帳「${title}」: ${problem}。`];
  });
}

/**
 * 累計が台帳の合計より少ない選手。累計は手で直せるので、誤りとは決めず、値も直さない。
 * 累計のほうが多いのは、台帳の外の基準値 (手入力) がありうるので、矛盾として扱わない。
 */
export function totalsBelowLedger(data: SeasonData): string[] {
  const sums = new Map<string, number>();
  for (const record of data.seasonCommits.flatMap((commit) => commit.appearances)) sums.set(record.playerId, (sums.get(record.playerId) ?? 0) + record.count);
  return data.players
    .filter((player) => player.seasonAppearances < (sums.get(player.id) ?? 0))
    .map((player) => `${player.name} のシーズン累計 ${player.seasonAppearances} 回が、台帳の合計 ${sums.get(player.id)} 回より少なくなっています。手で直した値でなければ、累計を確認してください。`);
}

const missingFrom = <T extends { id: string }>(rows: readonly T[], stored: readonly T[]): T[] => {
  const ids = new Set(rows.map((row) => row.id));
  return stored.filter((row) => !ids.has(row.id));
};

/**
 * 保存できていない変更が残る画面の控え。編集の内容は画面のものを使い、別のタブも動かす累計・台帳と、
 * 台帳の元の版は保存先の値にそろえる (混ざると、復元した後に同じ出場をもう一度数えてしまう)。台帳の元の版が
 * 画面と違うオーダーは保存先のものを使い、画面の内容は別の下書きとして残す。保存先だけにあるものも落とさない。
 */
export function rescueSnapshot(screen: Snapshot, stored: Snapshot): Snapshot {
  const totals = new Map(stored.players.map((player) => [player.id, player]));
  const committed = new Map(stored.seasonCommits.map((commit) => [commit.id, commit.committedVersion]));
  const saved = new Map(stored.orders.map((order) => [order.id, order]));
  const orders = screen.orders.flatMap((order) => {
    const source = saved.get(order.id);
    if (!source || !committed.has(order.id)) return [order];
    const [mine, theirs] = [order, source].map((entry) => entry.versions.find((version) => version.version === committed.get(order.id)));
    if (mine && theirs && mine.fingerprint === theirs.fingerprint && sameValue(mine.appearances, theirs.appearances)) return [order];
    return [source, { ...order, id: createId('ord'), title: `${order.title} (この画面の内容)`, versions: [] }];
  });
  return {
    teams: [...screen.teams, ...missingFrom(screen.teams, stored.teams)],
    players: [
      ...screen.players.map((player) => {
        const known = totals.get(player.id);
        return known ? { ...player, seasonAppearances: known.seasonAppearances, seasonAppearancesByKind: known.seasonAppearancesByKind } : player;
      }),
      ...missingFrom(screen.players, stored.players),
    ],
    formats: [...screen.formats, ...missingFrom(screen.formats, stored.formats)],
    pairs: distinctPairs([...screen.pairs, ...missingFrom(screen.pairs, stored.pairs)]),
    orders: [...orders, ...missingFrom(orders, stored.orders)].map((order) => ({ ...order, seasonApplied: committed.has(order.id) })),
    seasonCommits: stored.seasonCommits,
    settings: screen.settings,
  };
}
