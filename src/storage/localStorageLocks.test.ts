import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LocalStorageBackend } from './db';
import { Repository } from './repository';
import { buildSeed } from './seed';
import { finalizedOrder } from '../test/seasonFixtures';

/** localStorage は比較して書くことができない (getItem と setItem の間に別のタブが書ける)。 */

const seed = buildSeed();
const player = seed.players[0];
const orders = [finalizedOrder(seed, 'ord_a', player.id), finalizedOrder(seed, 'ord_b', player.id)];
const items = new Map<string, string>();

/** ブラウザ全体で 1 つの順番待ち (Web Locks の代わり)。 */
function locks(): { request: <T>(name: string, task: () => Promise<T>) => Promise<T> } {
  let tail: Promise<unknown> = Promise.resolve();
  return {
    request: (_name, task) => {
      const run = tail.then(task, task);
      tail = run.catch(() => undefined);
      return run;
    },
  };
}

beforeEach(() => {
  items.clear();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
    removeItem: (key: string) => void items.delete(key),
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('localStorage での複数のタブ', () => {
  it('Web Locks があれば、2 つのタブの同時の反映がどちらも数えられる', async () => {
    vi.stubGlobal('navigator', { locks: locks() });
    const [a, b] = [new Repository(new LocalStorageBackend()), new Repository(new LocalStorageBackend())];
    await a.replaceAll({ ...seed, orders });
    await Promise.all([a.commitSeason('ord_a', orders[0].versions[0], 1), b.commitSeason('ord_b', orders[1].versions[0], 1)]);
    const after = await b.loadAll();
    expect(after.seasonCommits).toHaveLength(2);
    expect(after.players.find((entry) => entry.id === player.id)).toMatchObject({ seasonAppearances: 4, seasonAppearancesByKind: { SINGLES: 4 } });
  });

  it('Web Locks がなければ、累計の反映と復元は理由を示して断る。下書きの保存とサンプルは使える', async () => {
    vi.stubGlobal('navigator', {});
    const repository = new Repository(new LocalStorageBackend());
    await repository.replaceAll(seed, { onlyIfEmpty: true });
    await repository.saveOrder(orders[0], null);
    await expect(repository.commitSeason('ord_a', orders[0].versions[0], 1)).rejects.toMatchObject({ kind: 'unsupported' });
    await expect(repository.replaceAll(seed)).rejects.toMatchObject({ kind: 'unsupported' });
    const after = await repository.loadAll();
    expect(after.orders).toHaveLength(1);
    expect(after.seasonCommits).toEqual([]);
    expect(after.players.find((entry) => entry.id === player.id)!.seasonAppearances).toBe(player.seasonAppearances);
  });

  it('Web Locks がなければ、削除も断る (同時の削除で、消したはずのものが戻らない)', async () => {
    vi.stubGlobal('navigator', {});
    const repository = new Repository(new LocalStorageBackend());
    await repository.replaceAll({ ...seed, orders, pairs: [{ id: 'pr_1', teamId: seed.teams[0].id, a: seed.players[0].id, b: seed.players[1].id, affinity: 'GOOD', pastTogetherCount: 0 }] }, { onlyIfEmpty: true });
    const before = await repository.loadAll();
    for (const remove of [
      () => repository.deleteOrder('ord_a'),
      () => repository.deletePlayer(player.id),
      () => repository.deleteTeam(seed.teams[0].id),
      () => repository.deleteFormat(seed.formats[0].id),
      () => repository.savePair({ ...before.pairs[0], affinity: 'NEUTRAL', pastTogetherCount: 0 }, before.pairs[0]),
    ]) {
      await expect(remove()).rejects.toMatchObject({ kind: 'unsupported' });
    }
    expect(await repository.loadAll()).toEqual(before);
  });
});
