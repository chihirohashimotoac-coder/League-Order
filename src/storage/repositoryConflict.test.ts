import { beforeEach, describe, expect, it } from 'vitest';
import 'fake-indexeddb/auto';
import { buildPairLookup } from '../domain/games/pairKey';
import type { PairSetting } from '../domain/types';
import { finalizedOrder } from '../test/seasonFixtures';
import { openBackend, resetBackendCache } from './db';
import { Repository } from './repository';
import { buildSeed } from './seed';

/** 2 つのタブからの保存のうち、1 件の照合だけでは防げないもの。 */

const seed = { ...buildSeed(), pairs: [] };
const team = seed.teams[0];
const [first, second, third] = seed.players;
const pair = (id: string, change: Partial<PairSetting>): PairSetting => ({ id, teamId: team.id, a: first.id, b: second.id, affinity: 'NEUTRAL', pastTogetherCount: 0, ...change });

let a: Repository;
let b: Repository;

beforeEach(async () => {
  resetBackendCache();
  await new Repository(await openBackend()).replaceAll({ ...seed, orders: [finalizedOrder(seed, 'ord_1', first.id)] });
  [a, b] = [new Repository(await openBackend()), new Repository(await openBackend())];
  await a.loadAll();
  await b.loadAll();
});

describe('ペア設定', () => {
  it('同じ 2 人の設定は 1 件だけ: 別のタブが先に作った禁止を、別の行で上書きしない', async () => {
    await a.savePair(pair('pr_a', { affinity: 'FORBIDDEN' }), null);
    await expect(b.savePair(pair('pr_b', { a: second.id, b: first.id, pastTogetherCount: 3 }), null)).rejects.toMatchObject({ kind: 'conflict' });
    const { pairs } = await b.loadAll();
    expect(pairs.map((entry) => entry.id)).toEqual(['pr_a']);
    expect(buildPairLookup(pairs).isForbidden(first.id, second.id)).toBe(true);
  });

  it('削除された選手・別のチームの選手の組は保存しない', async () => {
    await a.deletePlayer(second.id);
    await expect(b.savePair(pair('pr_b', { affinity: 'GOOD' }), null)).rejects.toMatchObject({ kind: 'conflict' });
    await a.saveTeam({ id: 'team_x', name: 'X', createdAt: 9 }, null);
    await a.savePlayer({ ...third, teamId: 'team_x' }, third);
    await expect(b.savePair(pair('pr_c', { b: third.id }), null)).rejects.toMatchObject({ kind: 'conflict' });
    expect((await b.loadAll()).pairs).toEqual([]);
  });

  it('すでに重なっている行は禁止を優先して 1 件に読み、保存と削除は両方の行に効く', async () => {
    const backend = await openBackend();
    await backend.putMany('pairs', [pair('pr_1', { affinity: 'FORBIDDEN' }), pair('pr_2', { a: second.id, b: first.id, affinity: 'GOOD' })]);
    const [row] = (await a.loadAll()).pairs;
    expect(row).toMatchObject({ id: 'pr_1', affinity: 'FORBIDDEN' });
    await a.savePair({ ...row, affinity: 'GOOD' }, row);
    expect((await backend.getAll<PairSetting>('pairs')).map((entry) => [entry.id, entry.affinity])).toEqual([['pr_1', 'GOOD']]);
    await backend.put('pairs', pair('pr_2', { affinity: 'FORBIDDEN' }));
    await a.deletePair('pr_1');
    expect(await backend.getAll('pairs')).toEqual([]);
  });
});

describe('データ全体の置き換え', () => {
  it('確かめた後に別のタブが保存していたら、置き換えずに断る', async () => {
    const seen = await a.readSnapshot();
    await b.saveOrder(finalizedOrder(seed, 'ord_2', first.id), null);
    await expect(a.replaceAll(seed, { seen })).rejects.toMatchObject({ kind: 'conflict' });
    expect((await b.loadAll()).orders).toHaveLength(2);
    await a.replaceAll(seed, { seen: await a.readSnapshot() });
    expect((await b.loadAll()).orders).toHaveLength(0);
  });
});

describe('シーズン反映の取り消し', () => {
  it('台帳の選手がいまは別のチームなら、そのチームの累計を減らさずに断る', async () => {
    const order = finalizedOrder(seed, 'ord_1', first.id);
    await a.commitSeason('ord_1', order.versions[0], 1);
    const backend = await openBackend();
    await backend.put('teams', { id: 'team_x' });
    await backend.put('players', { ...first, teamId: 'team_x', seasonAppearances: 7 });
    await expect(a.withdrawSeason('ord_1')).rejects.toMatchObject({ kind: 'conflict' });
    expect((await a.loadAll()).players.find((player) => player.id === first.id)!.seasonAppearances).toBe(7);
  });
});
