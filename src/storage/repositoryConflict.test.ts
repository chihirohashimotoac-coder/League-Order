import { beforeEach, describe, expect, it, vi } from 'vitest';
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
    await a.savePair(pair('pr_1', {}), pair('pr_1', { affinity: 'GOOD' }));
    expect(await backend.getAll('pairs')).toEqual([]);
  });
});

describe('ペア設定を「普通・0 回」に戻す', () => {
  const pairs = async () => (await b.loadAll()).pairs.map(({ affinity, pastTogetherCount }) => [affinity, pastTogetherCount]);

  it('回数を 0 にしても、別のタブが付けた禁止は消さない', async () => {
    const row = pair('pr_1', { pastTogetherCount: 3 });
    await a.savePair(row, null);
    await a.savePair({ ...row, affinity: 'FORBIDDEN' }, row);
    await b.savePair({ ...row, pastTogetherCount: 0 }, row);
    expect(await pairs()).toEqual([['FORBIDDEN', 0]]);
  });

  it('相性を別々に変えていたら、どちらかで上書きせずに断る', async () => {
    const row = pair('pr_1', { affinity: 'GOOD' });
    await a.savePair(row, null);
    await a.savePair({ ...row, affinity: 'FORBIDDEN' }, row);
    await expect(b.savePair({ ...row, affinity: 'NEUTRAL' }, row)).rejects.toMatchObject({ kind: 'conflict' });
    await expect(b.savePair({ ...row, affinity: 'VERY_GOOD' }, row)).rejects.toMatchObject({ kind: 'conflict' });
    expect(await pairs()).toEqual([['FORBIDDEN', 0]]);
  });

  it('何も残らなければ行を消す', async () => {
    const row = pair('pr_1', { affinity: 'GOOD' });
    await a.savePair(row, null);
    await b.savePair({ ...row, affinity: 'NEUTRAL' }, row);
    expect(await pairs()).toEqual([]);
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

describe('保存してすぐに読み込み直しても残る', () => {
  // ページが閉じると、確定前のトランザクションは中断される。読み取りを 1 件ずつ待つと、その間が長くなる。
  const order = finalizedOrder(seed, 'ord_1', first.id);
  const saves: [string, () => Promise<unknown>][] = [
    ['オーダー', () => a.saveOrder({ ...order, updatedAt: order.updatedAt + 1 }, order)],
    ['新しいオーダー', () => a.saveOrder(finalizedOrder(seed, 'ord_new', first.id), null)],
    ['設定', () => a.updateSettings((latest) => ({ ...latest, activeTeamId: team.id }))],
    ['チーム', () => a.saveTeam({ ...team, name: '改名' }, team)],
    ['選手', () => a.savePlayer({ ...first, name: '改名' }, first)],
    ['フォーマット', () => a.saveFormat({ ...seed.formats[0], name: '改名' }, seed.formats[0])],
    ['ペア設定', () => a.savePair(pair('pr_a', { affinity: 'GOOD' }), null)],
  ];
  it.each(saves)('%s: 照合の読み取りをまとめて送り、書いたらすぐに確定する', async (_name, save) => {
    const log: string[] = [];
    const spies = (['get', 'getAll', 'put'] as const).map((method) => {
      const original = IDBObjectStore.prototype[method] as (this: IDBObjectStore, ...args: unknown[]) => IDBRequest;
      return vi.spyOn(IDBObjectStore.prototype, method).mockImplementation(function (this: IDBObjectStore, ...args: unknown[]) {
        log.push(method === 'put' ? 'write' : 'read');
        const request = original.apply(this, args);
        request.addEventListener('success', () => log.push('answered'));
        return request;
      } as never);
    });
    const commit = vi.spyOn(IDBTransaction.prototype, 'commit').mockImplementation(function (this: IDBTransaction) {
      log.push('commit');
    });
    await save();
    for (const spy of [...spies, commit]) spy.mockRestore();
    expect(log.lastIndexOf('read')).toBeLessThan(log.indexOf('answered'));
    expect(log.slice(log.lastIndexOf('write'), log.lastIndexOf('write') + 2)).toEqual(['write', 'commit']);
  });

  it('全体の置き換えの後の保存は、チームが消えていても、置き換えとして断る', async () => {
    await a.replaceAll({ ...seed, teams: [], players: [], formats: [], orders: [] });
    await expect(b.saveOrder(order, order)).rejects.toMatchObject({ kind: 'stale' });
    expect((await a.loadAll()).orders).toEqual([]);
  });
});
