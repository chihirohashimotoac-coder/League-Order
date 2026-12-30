import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import 'fake-indexeddb/auto';
import { act, cleanup, render, waitFor } from '@testing-library/react';
import { AppStoreProvider, useAppStore, type AppStore } from './appStore';
import { ToastProvider } from '../components/ui';
import { openBackend, resetBackendCache } from '../storage/db';
import { Repository } from '../storage/repository';
import { parseBackup, serialiseBackup } from '../storage/backup';
import { buildSeed } from '../storage/seed';
import { KNOWN_LEAGUES } from '../integrations/n01/leagueRegistry';
import { finalizedOrder, revised } from '../test/seasonFixtures';

/** 2 つのタブ: 同じデータベースを、別々の接続と別々の画面の状態で開く。 */

const seed = buildSeed();
const player = seed.players[0];

beforeEach(async () => {
  resetBackendCache();
  await (await openBackend()).clearAll();
  await new Repository(await openBackend()).replaceAll({
    ...seed,
    orders: [finalizedOrder(seed, 'ord_a', player.id), finalizedOrder(seed, 'ord_b', player.id)],
  });
});

afterEach(() => {
  cleanup();
});

async function openTab(): Promise<() => AppStore> {
  resetBackendCache();
  let current: AppStore | null = null;
  function Probe(): null {
    current = useAppStore();
    return null;
  }
  render(
    <ToastProvider>
      <AppStoreProvider>
        <Probe />
      </AppStoreProvider>
    </ToastProvider>,
  );
  await waitFor(() => expect(current?.ready).toBe(true));
  return () => current!;
}

/** `run` の間、保存先への書き込みを失敗させる (容量不足)。 */
async function withoutSpace(run: () => Promise<void>): Promise<void> {
  const put = IDBObjectStore.prototype.put;
  IDBObjectStore.prototype.put = () => {
    throw new DOMException('quota', 'QuotaExceededError');
  };
  try {
    await act(run);
  } finally {
    IDBObjectStore.prototype.put = put;
  }
}

/** 次の 1 回の書き込みだけを失敗させる。 */
function failNextWrite(): void {
  const put = IDBObjectStore.prototype.put;
  IDBObjectStore.prototype.put = () => {
    IDBObjectStore.prototype.put = put;
    throw new DOMException('quota', 'QuotaExceededError');
  };
}

const stored = async () => new Repository(await openBackend()).loadAll();
const orderOf = (store: AppStore, id: string) => store.orders.find((order) => order.id === id)!;
const unsavedOf = (store: AppStore) => store.unsaved.map((change) => change.label);
const playerIn = (rows: { players: AppStore['players'] }) => rows.players.find((entry) => entry.id === player.id)!;

describe('2 つのタブからの保存', () => {
  it('別々のオーダーを反映しても、累計・内訳・台帳がそろう (2 回 + 2 回 = 4 回)', async () => {
    const a = await openTab();
    const b = await openTab();
    await act(async () => {
      const order = orderOf(a(), 'ord_a');
      expect((await a().commitSeason(order, order.versions[0])).ok).toBe(true);
    });
    await act(async () => {
      const order = orderOf(b(), 'ord_b');
      expect((await b().commitSeason(order, order.versions[0])).ok).toBe(true);
    });
    const after = await stored();
    expect(after.seasonCommits).toHaveLength(2);
    expect(playerIn(after).seasonAppearances).toBe(4);
    expect(playerIn(after).seasonAppearancesByKind).toEqual({ SINGLES: 4 });
    // 反映した画面も、保存した値を示す。
    expect(playerIn(b()).seasonAppearances).toBe(4);
  });

  it('同時に反映しても同じ', async () => {
    const a = await openTab();
    const b = await openTab();
    await act(async () => {
      const [first, second] = [orderOf(a(), 'ord_a'), orderOf(b(), 'ord_b')];
      await Promise.all([a().commitSeason(first, first.versions[0]), b().commitSeason(second, second.versions[0])]);
    });
    const after = await stored();
    expect(after.seasonCommits).toHaveLength(2);
    expect(playerIn(after).seasonAppearances).toBe(4);
  });

  it('古い画面でメンバーの名前を直しても、別のタブが反映した累計は戻らない', async () => {
    const a = await openTab();
    const b = await openTab();
    await act(async () => {
      const order = orderOf(a(), 'ord_a');
      await a().commitSeason(order, order.versions[0]);
    });
    await act(async () => {
      await b().savePlayer({ ...playerIn(b()), name: '改名' });
    });
    await waitFor(async () => expect(playerIn(await stored()).name).toBe('改名'));
    expect(playerIn(await stored()).seasonAppearances).toBe(2);
  });

  it('別のタブが反映したオーダーは、古い画面から削除できない', async () => {
    const a = await openTab();
    const b = await openTab();
    await act(async () => {
      const order = orderOf(a(), 'ord_a');
      await a().commitSeason(order, order.versions[0]);
    });
    await act(async () => {
      expect((await b().deleteOrder('ord_a')).reason).toBe('seasonCommitted');
    });
    expect((await stored()).orders.map((order) => order.id)).toContain('ord_a');
  });

  it('反映と削除を同時に行っても、台帳だけ・累計だけが残ることはない', async () => {
    const a = await openTab();
    const b = await openTab();
    await act(async () => {
      const order = orderOf(a(), 'ord_a');
      await Promise.all([b().deleteOrder('ord_a'), a().commitSeason(order, order.versions[0])]);
    });
    const after = await stored();
    const kept = after.orders.some((order) => order.id === 'ord_a');
    expect(after.seasonCommits).toHaveLength(kept ? 1 : 0);
    expect(playerIn(after).seasonAppearances).toBe(kept ? 2 : 0);
  });

  it('同じ版を両方のタブから反映しても 1 回分、改版は差分だけ、古い画面の版では反映しない', async () => {
    const a = await openTab();
    const b = await openTab();
    const v1 = orderOf(a(), 'ord_a');
    await act(async () => {
      const results = await Promise.all([a().commitSeason(v1, v1.versions[0]), b().commitSeason(v1, v1.versions[0])]);
      expect(results.map((result) => result.noop)).toEqual([false, true]);
    });
    expect(playerIn(await stored()).seasonAppearances).toBe(2);
    // タブ A が v2 (出場 3 回) を確定して反映する。
    const v2 = revised(v1, player.id, 3);
    await act(async () => {
      expect((await a().saveOrder(v2, v1)).status).toBe('stored');
      expect((await a().commitSeason(v2, v2.versions[1])).ok).toBe(true);
    });
    expect(playerIn(await stored()).seasonAppearances).toBe(3);
    // タブ B はまだ v1 を見ている: 反映も保存も断られ、最新の内容に替わる。
    await act(async () => {
      expect(await b().commitSeason(v1, v1.versions[0])).toMatchObject({ ok: false, changed: 0 });
      expect((await b().saveOrder({ ...v1, title: '古い画面' }, v1)).status).toBe('refused');
    });
    const after = await stored();
    expect(playerIn(after).seasonAppearances).toBe(3);
    expect(after.orders.find((order) => order.id === 'ord_a')).toMatchObject({ seasonApplied: true, versions: [{ version: 1 }, { version: 2 }] });
    expect(orderOf(b(), 'ord_a').versions).toHaveLength(2);
  });

  it('下書きの保存は、別のタブが付けた「反映済み」を外さない', async () => {
    const a = await openTab();
    const b = await openTab();
    const order = orderOf(b(), 'ord_a');
    await act(async () => {
      await a().commitSeason(order, order.versions[0]);
      expect((await b().saveOrder({ ...order, title: '改題', updatedAt: 9 }, order)).status).toBe('stored');
    });
    expect((await stored()).orders.find((entry) => entry.id === 'ord_a')).toMatchObject({ title: '改題', seasonApplied: true });
  });

  it('取り消しは、別のタブの反映を残して自分の分だけを差し戻す', async () => {
    const a = await openTab();
    const b = await openTab();
    await act(async () => {
      await a().commitSeason(orderOf(a(), 'ord_a'), orderOf(a(), 'ord_a').versions[0]);
      await b().commitSeason(orderOf(b(), 'ord_b'), orderOf(b(), 'ord_b').versions[0]);
      expect((await a().withdrawSeason('ord_a')).ok).toBe(true);
    });
    const after = await stored();
    expect(playerIn(after).seasonAppearances).toBe(2);
    expect(after.seasonCommits.map((entry) => entry.id)).toEqual(['ord_b']);
  });

  it('累計の手直しが別のタブの反映とぶつかったら、最新の値を出して断る (ぶつからなければ保存する)', async () => {
    const a = await openTab();
    const b = await openTab();
    const editing = playerIn(b());
    await act(async () => {
      await a().commitSeason(orderOf(a(), 'ord_a'), orderOf(a(), 'ord_a').versions[0]);
      expect(await b().savePlayer({ ...editing, seasonAppearances: 10 }, editing)).toBe(false);
    });
    expect(playerIn(await stored()).seasonAppearances).toBe(2);
    expect(playerIn(b()).seasonAppearances).toBe(2);
    await act(async () => {
      const latest = playerIn(b());
      expect(await b().savePlayer({ ...latest, seasonAppearances: 10 }, latest)).toBe(true);
    });
    expect(playerIn(await stored()).seasonAppearances).toBe(10);
  });

  it('n01 の同期は、計画の後に反映された累計を戻さず、先に終わった同期の選手を二重に加えない', async () => {
    const a = await openTab();
    const b = await openTab();
    const team = b().teams[0];
    const base = { team, players: b().players, syncedAt: null };
    const synced = (at: number) => ({ ...team, n01: { lastSuccessfulSyncAt: at } as unknown as NonNullable<typeof team.n01> });
    const write = { players: [{ ...playerIn(b()), name: '同期の名前' }], format: null, cache: [], base };
    await act(async () => {
      await a().commitSeason(orderOf(a(), 'ord_a'), orderOf(a(), 'ord_a').versions[0]);
      await b().applyN01Sync({ ...write, team: synced(5) });
    });
    expect(playerIn(await stored())).toMatchObject({ name: '同期の名前', seasonAppearances: 2 });
    await act(async () => {
      const added = { ...write, team: synced(6), players: [{ ...player, id: 'added_twice' }] };
      await expect(a().applyN01Sync(added)).rejects.toThrow('同期が先に終わりました');
    });
    expect((await stored()).players).toHaveLength(seed.players.length);
  });

  it('消したチーム・選手は、古い画面の編集で復活しない。見ていないオーダーごとチームを消さない', async () => {
    const a = await openTab();
    const b = await openTab();
    const team = a().teams[0];
    await act(async () => {
      expect(await a().deletePlayer(player.id)).toBe(true);
      expect(await b().savePlayer({ ...playerIn(b()), name: '復活' })).toBe(false);
      await b().saveOrder({ ...finalizedOrder(seed, 'ord_c', seed.players[1].id) }, null);
      await expect(a().deleteTeam(team.id)).rejects.toThrow('追加されています');
    });
    expect((await stored()).players.map((entry) => entry.id)).not.toContain(player.id);
    expect((await stored()).orders).toHaveLength(3);
    // 断られた画面は最新になっているので、確認してもう一度消せる。
    await act(async () => {
      await a().deleteTeam(team.id);
      expect(await b().saveTeam({ ...b().teams[0], name: '復活' })).toBe(false);
      expect((await b().saveOrder(finalizedOrder(seed, 'ord_d', player.id), null)).status).toBe('refused');
    });
    const after = await stored();
    expect([after.teams, after.players, after.orders]).toEqual([[], [], []]);
  });

  it('反映の書き込みに失敗したら何も変わらず、もう一度で 1 回分だけ反映する', async () => {
    const a = await openTab();
    const order = orderOf(a(), 'ord_a');
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (this: IDBObjectStore, ...args: Parameters<IDBObjectStore['put']>) {
      if (this.name === 'seasonCommits') throw new DOMException('quota', 'QuotaExceededError');
      return put.apply(this, args);
    };
    try {
      await act(async () => {
        expect(await a().commitSeason(order, order.versions[0])).toMatchObject({ ok: false, message: expect.stringContaining('保存に失敗') });
      });
    } finally {
      IDBObjectStore.prototype.put = put;
    }
    expect(playerIn(a()).seasonAppearances).toBe(0);
    expect(playerIn(await stored()).seasonAppearances).toBe(0);
    await act(async () => {
      expect((await a().commitSeason(order, order.versions[0])).ok).toBe(true);
    });
    expect(playerIn(await stored()).seasonAppearances).toBe(2);
  });

  it('データ全体の置き換え前から開いている画面は、同じチーム ID でも保存できず、読み直すと使える', async () => {
    const a = await openTab();
    const b = await openTab();
    const old = b();
    await act(async () => {
      await a().replaceEverything({ ...seed, orders: [] });
    });
    await act(async () => {
      expect((await b().saveOrder(finalizedOrder(seed, 'ord_a', player.id), null)).status).toBe('refused');
      expect(await b().savePlayer({ ...player, name: '古い画面' })).toBe(false);
    });
    expect(b().outdated).toBe(true);
    const after = await stored();
    expect(after.orders).toEqual([]);
    expect(playerIn(after).name).toBe(player.name);
    await act(async () => b().reload());
    expect(b().outdated).toBe(false);
    await act(async () => {
      expect(await b().savePlayer({ ...player, name: '読み直した画面' })).toBe(true);
      // 読み直す前から続いていた処理は、断られたまま。
      expect(await old.savePlayer({ ...player, name: '古い処理' })).toBe(false);
    });
    expect(playerIn(await stored()).name).toBe('読み直した画面');
  });

  it('同じ操作の中のチーム切替と設定の保存は、互いの変更を消さない', async () => {
    const a = await openTab();
    await act(async () => {
      await a().saveTeam({ id: 'team_other', name: '別のチーム', createdAt: 9 }, null);
      a().updateSettings({ lastPreset: 'WIN_FIRST' });
      a().setActiveTeam('team_other');
    });
    await waitFor(async () => expect((await stored()).settings.activeTeamId).toBe('team_other'));
    expect((await stored()).settings.lastPreset).toBe('WIN_FIRST');
  });

  it('別のタブの反映の後に書き出しても、累計・オーダー・台帳がそろい、復元して再び反映しても二重に数えない', async () => {
    const a = await openTab();
    const b = await openTab();
    await act(async () => {
      const order = orderOf(a(), 'ord_a');
      await a().commitSeason(order, order.versions[0]);
    });
    await act(async () => {
      const order = orderOf(b(), 'ord_b');
      await b().commitSeason(order, order.versions[0]);
    });
    const file = parseBackup(serialiseBackup((await b().exportSnapshot()).snapshot));
    if (!file.ok) throw new Error(file.errors.join());
    expect(file.snapshot.seasonCommits).toHaveLength(2);
    await act(async () => b().replaceEverything(file.snapshot));
    await act(async () => {
      const order = orderOf(b(), 'ord_a');
      expect((await b().commitSeason(order, order.versions[0])).noop).toBe(true);
    });
    expect(playerIn(await stored()).seasonAppearances).toBe(4);
  });

  it('保存に失敗した変更は書き出しに混ぜず、保存済みの内容だけを書き出す', async () => {
    const a = await openTab();
    const b = await openTab();
    await act(async () => {
      const order = orderOf(a(), 'ord_a');
      await a().commitSeason(order, order.versions[0]);
    });
    await withoutSpace(async () => {
      expect(await b().savePlayer({ ...playerIn(b()), name: '保存できない改名' })).toBe(false);
    });
    expect(unsavedOf(b())).toEqual([expect.stringContaining('保存できない改名')]);
    const { snapshot, replaced } = await b().exportSnapshot();
    expect(replaced).toBe(false);
    expect(snapshot).toEqual(await stored());
    expect(parseBackup(serialiseBackup(snapshot)).ok).toBe(true);
  });

  it('保存が競合して読み直しても、この画面のチームは別のタブの切り替えに引きずられない', async () => {
    const a = await openTab();
    const b = await openTab();
    const other = { id: 'team_other', name: '別のチーム', createdAt: 9 };
    const order = orderOf(b(), 'ord_a');
    await act(async () => {
      await a().saveTeam(other, null);
      await a().saveOrder({ ...orderOf(a(), 'ord_a'), title: '先の保存', updatedAt: 50 }, orderOf(a(), 'ord_a'));
      await a().setActiveTeam(other.id);
    });
    await act(async () => {
      expect((await b().saveOrder({ ...order, updatedAt: 60 }, order)).status).toBe('refused');
    });
    expect(orderOf(b(), 'ord_a').title).toBe('先の保存');
    expect(b().activeTeamId).toBe(seed.teams[0].id);
  });

  it('使用中のチームが別のタブで削除されていたら、画面を切り替えずに読み直しを案内する', async () => {
    const a = await openTab();
    const b = await openTab();
    const order = orderOf(b(), 'ord_a');
    await act(async () => {
      await a().saveTeam({ id: 'team_other', name: '別のチーム', createdAt: 9 }, null);
      await a().deleteTeam(seed.teams[0].id);
    });
    await act(async () => {
      expect((await b().saveOrder({ ...order, updatedAt: 60 }, order)).status).toBe('refused');
    });
    expect(b().activeTeamId).toBe(seed.teams[0].id);
    expect(b().outdated).toBe(true);
    await act(async () => b().reload());
    expect(b().activeTeamId).toBe('team_other');
  });

  it('置き換えの確定後の後始末に失敗しても、画面は新しいデータになる', async () => {
    const a = await openTab();
    const before = a().dataset;
    await act(async () => {
      await a().replaceEverything({ ...seed, teams: [], players: [], orders: [] }, {
        onStored: () => {
          throw new DOMException('no', 'SecurityError');
        },
      });
    });
    expect(a().teams).toEqual([]);
    expect(a().dataset).toBe(before + 1);
  });

  it('設定は、保存先で決まった値を画面に出す (使用中のチームはこの画面のまま)', async () => {
    const a = await openTab();
    const b = await openTab();
    const add = (name: string) => (latest: AppStore['settings']) =>
      (latest.followed ?? []).length >= 1 ? {} : { followed: [{ name, team: null }] };
    await act(async () => {
      await a().saveTeam({ id: 'team_other', name: '別のチーム', createdAt: 9 }, null);
      await a().updateSettings(add('先'));
      await a().setActiveTeam('team_other');
    });
    await act(async () => {
      await b().updateSettings(add('後'));
    });
    expect((await stored()).settings.followed?.map((entry) => entry.name)).toEqual(['先']);
    expect(b().settings.followed?.map((entry) => entry.name)).toEqual(['先']);
    expect(b().activeTeamId).toBe(seed.teams[0].id);
  });

  it('データ全体を置き換えられた古い画面からは、置き換えた後の内容を書き出す (古い画面の累計や台帳を混ぜない)', async () => {
    const a = await openTab();
    const b = await openTab();
    await act(async () => {
      const order = orderOf(a(), 'ord_a');
      await a().commitSeason(order, order.versions[0]);
    });
    await act(async () => a().replaceEverything({ ...seed, orders: [] }));
    const { snapshot, replaced } = await b().exportSnapshot();
    expect(replaced).toBe(true);
    expect(snapshot).toEqual(await stored());
    // 書き出しただけでは、古い画面から保存できるようにはならない。
    await act(async () => {
      expect(await b().savePlayer({ ...playerIn(b()), name: '古い画面' })).toBe(false);
    });
    expect(playerIn(await stored()).name).toBe(player.name);
  });

  it('保存先を読めなければ、画面の内容を代わりに書き出さない', async () => {
    const a = await openTab();
    const spy = vi.spyOn(Repository.prototype, 'readSnapshot').mockRejectedValue(new Error('read'));
    await expect(a().exportSnapshot()).rejects.toThrow('read');
    spy.mockRestore();
  });

  it('削除の直後に別のタブが全体を置き換えても、書き出しに削除したオーダーは戻らない', async () => {
    const a = await openTab();
    const other = new Repository(await openBackend());
    const all = await other.loadAll();
    // 削除が確定した後、画面が次に保存先を読む前に置き換わる。
    const read = Repository.prototype.readSnapshot;
    let replaced = false;
    const spy = vi.spyOn(Repository.prototype, 'readSnapshot').mockImplementation(async function (this: Repository) {
      if (!replaced) {
        replaced = true;
        await other.replaceAll({ ...all, orders: all.orders.filter((order) => order.id === 'ord_b') });
      }
      return read.call(this);
    });
    await act(async () => {
      expect((await a().deleteOrder('ord_a')).ok).toBe(true);
    });
    const { snapshot } = await a().exportSnapshot();
    spy.mockRestore();
    expect(snapshot.orders.map((order) => order.id)).toEqual(['ord_b']);
  });

  it('別のタブが取り消して削除した選手は、保存の失敗が残る画面の書き出しに、累計つきで戻らない', async () => {
    const a = await openTab();
    const other = new Repository(await openBackend());
    await other.loadAll();
    await act(async () => {
      const order = orderOf(a(), 'ord_a');
      await a().commitSeason(order, order.versions[0]);
    });
    await other.withdrawSeason('ord_a');
    await other.deletePlayer(player.id);
    await withoutSpace(async () => {
      await a().savePlayer({ ...a().players.find((entry) => entry.id === seed.players[1].id)!, name: '保存できない改名' });
    });
    const { snapshot } = await a().exportSnapshot();
    expect(snapshot.players.map((entry) => entry.id)).not.toContain(player.id);
    expect(snapshot.seasonCommits).toEqual([]);
  });

  it('保存の失敗の後に全体が置き換わっても、読み直せば失敗は残らず、以後の書き出しは保存先のとおり', async () => {
    const a = await openTab();
    const other = new Repository(await openBackend());
    const all = await other.loadAll();
    await withoutSpace(async () => {
      await a().savePlayer({ ...playerIn(a()), name: '保存できない改名' });
    });
    await other.replaceAll(all);
    await act(async () => a().reload());
    expect(a().unsaved).toEqual([]);
    const v1 = orderOf(a(), 'ord_a');
    await other.saveOrder(revised(v1, player.id, 3), v1);
    expect((await a().exportSnapshot()).snapshot.orders.find((order) => order.id === 'ord_a')!.versions).toHaveLength(2);
  });

  it('保存できなかった版は別枠に残り、別のタブが反映した同じ番号の版と混ざらない。再試行は断る', async () => {
    const a = await openTab();
    const b = await openTab();
    const v1 = orderOf(a(), 'ord_a');
    const mine = { ...revised(v1, player.id, 1), title: '保存できない版' };
    await withoutSpace(async () => {
      expect((await b().saveOrder(mine, v1)).status).toBe('failed');
    });
    const theirs = revised(v1, player.id, 3);
    await act(async () => {
      await a().saveOrder(theirs, v1);
      expect((await a().commitSeason(theirs, theirs.versions[1])).ok).toBe(true);
    });
    const file = parseBackup(serialiseBackup((await b().exportSnapshot()).snapshot));
    if (!file.ok) throw new Error(file.errors.join());
    expect(file.warnings).toEqual([]);
    expect(file.snapshot.orders.find((order) => order.id === 'ord_a')!.versions[1].fingerprint).toBe(theirs.versions[1].fingerprint);
    await act(async () => {
      expect(await b().unsaved[0].retry()).toBe(false);
    });
    expect(unsavedOf(b())).toEqual([expect.stringContaining('保存できない版')]);
    expect(orderOf(b(), 'ord_a').versions[1].fingerprint).toBe(theirs.versions[1].fingerprint);
  });

  it('保存できなかったオーダーは、再試行で保存できる', async () => {
    const a = await openTab();
    const next = finalizedOrder(seed, 'ord_new', player.id);
    await withoutSpace(async () => {
      expect((await a().saveOrder(next, null)).status).toBe('failed');
    });
    expect(a().orders.map((order) => order.id)).not.toContain('ord_new');
    await act(async () => {
      expect(await a().unsaved[0].retry()).toBe(true);
    });
    expect(a().unsaved).toEqual([]);
    expect(orderOf(a(), 'ord_new')).toEqual((await stored()).orders.find((order) => order.id === 'ord_new'));
  });

  it('保存に失敗した変更は別枠に残り、画面は保存済みの値のまま。別の項目の保存に混ざらず、再試行で保存できる', async () => {
    const a = await openTab();
    await withoutSpace(async () => {
      expect(await a().savePlayer({ ...playerIn(a()), name: '改名' })).toBe(false);
    });
    expect(playerIn(a()).name).toBe(player.name);
    await act(async () => {
      expect(await a().savePlayer({ ...playerIn(a()), rating: 9 })).toBe(true);
    });
    expect(playerIn(await stored())).toMatchObject({ name: player.name, rating: 9 });
    await act(async () => {
      expect(await a().unsaved[0].retry()).toBe(true);
    });
    expect(a().unsaved).toEqual([]);
    for (const row of [playerIn(a()), playerIn(await stored())]) expect(row).toMatchObject({ name: '改名', rating: 9 });
  });

  it('同じ選手でまた失敗したら 1 件にまとめ、取り消すと保存先は変わらない', async () => {
    const a = await openTab();
    await withoutSpace(async () => {
      await a().savePlayer({ ...playerIn(a()), name: '改名' });
      await a().savePlayer({ ...playerIn(a()), rating: 9 });
      await a().savePlayer({ id: 'pl_new', teamId: player.teamId, name: '新人', rating: null, ppr: null, skills: {}, seasonAppearances: 0, seasonAppearancesByKind: {}, archived: false, createdAt: 1 }, null);
    });
    expect(a().unsaved).toHaveLength(2);
    expect(a().players.map((entry) => entry.id)).not.toContain('pl_new');
    await act(async () => a().unsaved[1].discard());
    await act(async () => {
      expect(await a().unsaved[0].retry()).toBe(true);
    });
    expect(playerIn(await stored())).toMatchObject({ name: '改名', rating: 9 });
    expect((await stored()).players.map((entry) => entry.id)).not.toContain('pl_new');
  });

  it('再試行は、同じ項目が別のタブで変わっていれば断って残し、消された選手を復活させない', async () => {
    const a = await openTab();
    const other = new Repository(await openBackend());
    await other.loadAll();
    await withoutSpace(async () => {
      await a().savePlayer({ ...playerIn(a()), name: '改名' });
    });
    await other.savePlayer({ ...player, name: '別のタブ' }, player);
    await act(async () => {
      expect(await a().unsaved[0].retry()).toBe(false);
    });
    expect(a().unsaved).toHaveLength(1);
    expect([playerIn(a()).name, playerIn(await stored()).name]).toEqual(['別のタブ', '別のタブ']);
    await other.deletePlayer(player.id);
    await act(async () => {
      expect(await a().unsaved[0].retry()).toBe(false);
    });
    expect((await stored()).players.map((entry) => entry.id)).not.toContain(player.id);
  });

  it('続けた 2 つの編集の先だけが失敗しても、後の保存が正しい値になり、元の値に戻す保存も効く', async () => {
    const a = await openTab();
    await act(async () => {
      failNextWrite();
      const [store, row] = [a(), playerIn(a())];
      expect(await Promise.all([store.savePlayer({ ...row, name: 'B' }), store.savePlayer({ ...row, name: 'C' })])).toEqual([false, true]);
    });
    // 同じ項目を後から保存できたので、古い「B」は残さない。
    expect(a().unsaved).toEqual([]);
    expect(playerIn(a()).name).toBe('C');
    await act(async () => {
      expect(await a().savePlayer({ ...playerIn(a()), name: player.name })).toBe(true);
    });
    expect([playerIn(a()).name, playerIn(await stored()).name]).toEqual([player.name, player.name]);
  });

  it('保存できなかった改名は、その選手のシーズン反映の後も失われない', async () => {
    const a = await openTab();
    await withoutSpace(async () => {
      await a().savePlayer({ ...playerIn(a()), name: '改名' });
    });
    await act(async () => {
      const order = orderOf(a(), 'ord_a');
      expect((await a().commitSeason(order, order.versions[0])).ok).toBe(true);
    });
    expect(unsavedOf(a())).toEqual([expect.stringContaining('改名')]);
    await act(async () => {
      expect(await a().unsaved[0].retry()).toBe(true);
    });
    expect(playerIn(await stored())).toMatchObject({ name: '改名', seasonAppearances: 2 });
  });

  it('保存の失敗が残っていても、続けて断られたペアの変更は画面に残らず、別のタブの禁止が見える', async () => {
    const b = await openTab();
    const other = new Repository(await openBackend());
    await other.loadAll();
    const [x, y] = [seed.players[0], seed.players[4]];
    const row = { id: 'pr_z', teamId: x.teamId, a: x.id, b: y.id, affinity: 'NEUTRAL' as const, pastTogetherCount: 1 };
    await other.savePair(row, null);
    await act(async () => b().reload());
    await withoutSpace(async () => {
      await b().savePlayer({ ...playerIn(b()), name: '保存できない改名' });
    });
    await other.savePair({ ...row, affinity: 'FORBIDDEN' }, row);
    await act(async () => {
      const first = b().savePair({ ...row, affinity: 'GOOD' });
      await new Promise((done) => setTimeout(done, 0));
      const second = b().savePair({ ...b().pairs.find((pair) => pair.id === 'pr_z')!, affinity: 'VERY_GOOD' });
      expect(await Promise.all([first, second])).toEqual([false, false]);
    });
    for (const pairs of [b().pairs, (await stored()).pairs]) expect(pairs.find((pair) => pair.id === 'pr_z')?.affinity).toBe('FORBIDDEN');
    expect(b().unsaved).toHaveLength(1);
  });

  it('続けたペアの変更は、先が失敗すれば一緒に別枠へ移し、再試行で最後の値を保存する', async () => {
    const a = await openTab();
    const row = { id: 'pr_z', teamId: player.teamId, a: player.id, b: seed.players[4].id, affinity: 'GOOD' as const, pastTogetherCount: 0 };
    await act(async () => {
      failNextWrite();
      expect(await Promise.all([a().savePair(row), a().savePair({ ...row, pastTogetherCount: 1 })])).toEqual([false, false]);
    });
    expect(a().pairs.map((pair) => pair.id)).not.toContain('pr_z');
    await act(async () => {
      expect(await a().unsaved[0].retry()).toBe(true);
    });
    expect((await stored()).pairs.find((pair) => pair.id === 'pr_z')).toMatchObject({ affinity: 'GOOD', pastTogetherCount: 1 });
  });

  it('保存できなかった新しいペア設定は、同じ 2 人を後から保存できたら別枠に残らない', async () => {
    const a = await openTab();
    const row = { id: 'pr_y', teamId: player.teamId, a: player.id, b: seed.players[4].id, affinity: 'GOOD' as const, pastTogetherCount: 0 };
    await withoutSpace(async () => {
      await a().savePair(row);
    });
    expect(a().unsaved).toHaveLength(1);
    await act(async () => {
      expect(await a().savePair({ ...row, id: 'pr_z', affinity: 'FORBIDDEN' })).toBe(true);
    });
    expect(a().unsaved).toEqual([]);
  });

  it('消した選手への未保存の変更は、一緒に消す', async () => {
    const a = await openTab();
    await withoutSpace(async () => {
      await a().savePlayer({ ...playerIn(a()), name: '改名' });
    });
    await act(async () => {
      expect(await a().deletePlayer(player.id)).toBe(true);
    });
    expect(a().unsaved).toEqual([]);
  });

  it('保存できなかったチームの切り替えは、その後に作ったチームの上に重ねない', async () => {
    const a = await openTab();
    await act(async () => {
      await a().saveTeam({ id: 'team_other', name: '別のチーム', createdAt: 9 }, null);
    });
    await withoutSpace(async () => {
      await a().setActiveTeam('team_other');
    });
    expect(a().activeTeamId).toBe(seed.teams[0].id);
    expect(unsavedOf(a())).toEqual(['チーム「別のチーム」への切り替え']);
    await act(async () => a().createTeamSetup({ id: 'team_new', name: '新しいチーム', createdAt: 10 }, [], { ...seed.formats[0], id: 'fmt_new', teamId: 'team_new' }));
    expect(a().activeTeamId).toBe('team_new');
    expect(a().unsaved).toEqual([]);
  });

  it('設定は、保存に失敗してもこの画面では使え、次に保存できたときに一緒に保存する。取り消すと戻る', async () => {
    const a = await openTab();
    await withoutSpace(async () => {
      expect(await a().updateSettings({ lastPreset: 'WIN_FIRST' })).toBe(false);
    });
    expect(a().settings.lastPreset).toBe('WIN_FIRST');
    expect(a().unsaved).toHaveLength(1);
    await act(async () => a().unsaved[0].discard());
    expect(a().settings.lastPreset).toBe('BALANCED');
    await withoutSpace(async () => {
      await a().updateSettings({ lastPreset: 'WIN_FIRST' });
    });
    await act(async () => {
      expect(await a().updateSettings({ followed: [{ name: '選手', team: null }] })).toBe(true);
    });
    expect(a().unsaved).toEqual([]);
    for (const settings of [a().settings, (await stored()).settings]) expect(settings).toMatchObject({ lastPreset: 'WIN_FIRST', followed: [{ name: '選手' }] });
  });

  it('共有フォーマットだけが残る保存先でサンプルを読み込んでも、共有フォーマットは消えない', async () => {
    const shared = { ...seed.formats[0], id: 'fmt_shared', teamId: null };
    const other = new Repository(await openBackend());
    await other.loadAll();
    await other.replaceAll({ teams: [], players: [], pairs: [], orders: [], seasonCommits: [], formats: [shared], settings: { ...seed.settings, activeTeamId: null } });
    const a = await openTab();
    await act(async () => a().loadSample());
    for (const formats of [a().formats, (await stored()).formats]) expect(formats).toContainEqual(shared);
    expect(a().teams).toHaveLength(1);
  });

  it('サンプルを読み込んでも、観戦と自分の設定は残る', async () => {
    const a = await openTab();
    await act(async () => {
      for (const team of a().teams) await a().deleteTeam(team.id);
      await a().updateSettings({ watch: { kind: 'league', id: KNOWN_LEAGUES[0].leagueId, title: 'L' }, followed: [{ name: '選手', team: null }] });
    });
    await act(async () => a().loadSample());
    for (const settings of [a().settings, (await stored()).settings]) {
      expect(settings).toMatchObject({ watch: { id: KNOWN_LEAGUES[0].leagueId }, followed: [{ name: '選手' }], activeTeamId: a().teams[0].id });
    }
  });
});

/** docs/UNSAVED_CHANGES.md: 未保存の変更は項目ごとに、変える直前の保存値と一緒に持つ。 */
describe('未保存の変更と、その間に保存できた変更', () => {
  /** 次の書き込みだけが失敗する操作。 */
  const failing = async (run: () => Promise<boolean>): Promise<void> => {
    failNextWrite();
    await act(async () => {
      expect(await run()).toBe(false);
    });
  };
  const storing = async (run: () => Promise<boolean>): Promise<void> => {
    await act(async () => {
      expect(await run()).toBe(true);
    });
  };
  const PAIR = { teamId: player.teamId, a: player.id, b: seed.players[4].id, affinity: 'NEUTRAL' as const, pastTogetherCount: 0 };
  const pairIn = (rows: { pairs: AppStore['pairs'] }) => rows.pairs.filter((pair) => [pair.a, pair.b].includes(PAIR.a) && [pair.a, pair.b].includes(PAIR.b));

  it.each([
    ['名前', { name: '新しい名前' }, { name: player.name }],
    ['累計', { seasonAppearances: 5 }, { seasonAppearances: player.seasonAppearances }],
  ])('別の項目の失敗が残る間に保存した%sを、元の値に戻す保存に失敗しても、再試行で戻る', async (_label, changed, original) => {
    const a = await openTab();
    await failing(() => a().savePlayer({ ...playerIn(a()), note: 'メモ' }));
    await storing(() => a().savePlayer({ ...playerIn(a()), ...changed }));
    await failing(() => a().savePlayer({ ...playerIn(a()), ...original }));
    expect(a().unsaved).toHaveLength(1);
    await storing(() => a().unsaved[0].retry());
    expect(a().unsaved).toEqual([]);
    for (const rows of [a(), await stored()]) expect(playerIn(rows)).toMatchObject({ ...original, note: 'メモ' });
  });

  it('新しいペアの禁止を保存できないまま回数だけ保存しても、禁止は未保存で残り、再試行で同じ行に入る', async () => {
    const a = await openTab();
    await failing(() => a().savePair({ ...PAIR, id: 'pr_1', affinity: 'FORBIDDEN' }));
    await storing(() => a().savePair({ ...PAIR, id: 'pr_2', pastTogetherCount: 1 }));
    expect(a().unsaved).toHaveLength(1);
    expect(pairIn(await stored())).toMatchObject([{ affinity: 'NEUTRAL', pastTogetherCount: 1 }]);
    await storing(() => a().unsaved[0].retry());
    for (const rows of [a(), await stored()]) expect(pairIn(rows)).toMatchObject([{ id: 'pr_2', affinity: 'FORBIDDEN', pastTogetherCount: 1 }]);
    expect(a().unsaved).toEqual([]);
  });

  it('禁止が未保存のまま行が消えても (回数を 0 に戻す)、禁止だけを再試行で保存できる', async () => {
    const a = await openTab();
    await storing(() => a().savePair({ ...PAIR, id: 'pr_1', pastTogetherCount: 1 }));
    await failing(() => a().savePair({ ...pairIn(a())[0], affinity: 'FORBIDDEN' }));
    await storing(() => a().savePair({ ...pairIn(a())[0], pastTogetherCount: 0 }));
    expect(pairIn(await stored())).toEqual([]);
    expect(a().unsaved).toHaveLength(1);
    await storing(() => a().unsaved[0].retry());
    expect(pairIn(await stored())).toMatchObject([{ affinity: 'FORBIDDEN', pastTogetherCount: 0 }]);
  });

  it('押した後に別のタブの禁止を読み直していても、保存できなかった相性の再試行は、禁止を上書きせずに断る', async () => {
    const a = await openTab();
    await storing(() => a().savePair({ ...PAIR, id: 'pr_1', pastTogetherCount: 1 }));
    const row = pairIn(a())[0];
    let fail: () => void = () => undefined;
    const spy = vi.spyOn(Repository.prototype, 'savePair').mockImplementationOnce(() => new Promise((_, reject) => (fail = () => reject(new DOMException('quota', 'QuotaExceededError')))));
    let saving: Promise<boolean> | undefined;
    await act(async () => void (saving = a().savePair({ ...row, affinity: 'GOOD' })));
    const other = new Repository(await openBackend());
    await other.loadAll();
    await other.savePair({ ...row, affinity: 'FORBIDDEN' }, row);
    await refusedDeletion(a);
    await act(async () => {
      fail();
      expect(await saving).toBe(false);
    });
    spy.mockRestore();
    await act(async () => {
      expect(await a().unsaved[0].retry()).toBe(false);
    });
    expect(pairIn(await stored())).toMatchObject([{ affinity: 'FORBIDDEN' }]);
    expect(a().unsaved).toHaveLength(1);
  });

  it.each([
    ['保存', false],
    ['再試行', true],
  ])('設定の%sは、変えた下位の項目だけを保存し、別のタブが変えた項目を古い値に戻さない', async (_label, retried) => {
    const a = await openTab();
    const b = await openTab();
    const beam = () => a().updateSettings({ optimizer: { ...a().settings.optimizer, beamWidth: 51 } });
    if (retried) await failing(beam);
    await storing(() => b().updateSettings({ optimizer: { ...b().settings.optimizer, timeLimitMs: 1600 }, customWeights: { ...b().settings.customWeights, strength: 0.9 } }));
    await storing(retried ? () => a().unsaved[0].retry() : beam);
    for (const settings of [a().settings, (await stored()).settings]) {
      expect(settings).toMatchObject({ optimizer: { beamWidth: 51, timeLimitMs: 1600 }, customWeights: { strength: 0.9 } });
    }
    await storing(() => a().updateSettings({ n01: { ...a().settings.n01!, historyDepth: 1 } }));
    await storing(() => b().updateSettings({ n01: { ...b().settings.n01!, showPredictions: false } }));
    expect((await stored()).settings.n01).toMatchObject({ historyDepth: 1, showPredictions: false });
  });

  /** 別のタブが反映したオーダーを削除して断られる (= 画面が読み直す)。 */
  async function refusedDeletion(tab: () => AppStore): Promise<void> {
    const other = new Repository(await openBackend());
    const { orders } = await other.loadAll();
    await other.commitSeason('ord_a', orders.find((order) => order.id === 'ord_a')!.versions[0], 1);
    await act(async () => {
      expect((await tab().deleteOrder('ord_a')).reason).toBe('seasonCommitted');
    });
  }

  it('断られた後の読み直しの最後の確認の間に保存できた変更を、画面で巻き戻さない', async () => {
    const a = await openTab();
    const check = Repository.prototype.isCurrent;
    let saving: Promise<boolean> | null = null;
    const spy = vi.spyOn(Repository.prototype, 'isCurrent').mockImplementation(async function (this: Repository) {
      saving ??= a().savePlayer({ ...playerIn(a()), name: '間に保存' });
      expect(await saving).toBe(true);
      return check.call(this);
    });
    await refusedDeletion(a);
    spy.mockRestore();
    expect(playerIn(await stored()).name).toBe('間に保存');
    expect(playerIn(a()).name).toBe('間に保存');
    expect(playerIn(a()).seasonAppearances).toBe(2);
  });

  const OTHER = { id: 'team_other', name: '別のチーム', createdAt: 9 };

  it('保存できなかったチームの切り替えは、画面にも正本の写しにも混ざらず、断られた後の読み直しでも残る', async () => {
    const a = await openTab();
    await storing(() => a().saveTeam(OTHER, null));
    await failing(() => a().setActiveTeam(OTHER.id));
    expect([a().activeTeamId, a().settings.activeTeamId]).toEqual([seed.teams[0].id, seed.teams[0].id]);
    await refusedDeletion(a);
    expect(unsavedOf(a())).toEqual(['チーム「別のチーム」への切り替え']);
    await act(async () => a().unsaved[0].discard());
    expect([a().activeTeamId, a().unsaved]).toEqual([seed.teams[0].id, []]);
    expect((await stored()).settings.activeTeamId).toBe(seed.teams[0].id);
  });

  it('保存できなかった切り替え先のチームを消したら、切り替えも消える (ほかの設定の変更は残る)', async () => {
    const a = await openTab();
    await storing(() => a().saveTeam(OTHER, null));
    await failing(() => a().setActiveTeam(OTHER.id));
    await failing(() => a().updateSettings({ lastPreset: 'WIN_FIRST' }));
    expect(a().unsaved).toHaveLength(2);
    await act(async () => a().deleteTeam(OTHER.id));
    expect(a().unsaved).toHaveLength(1);
    await storing(() => a().unsaved[0].retry());
    expect((await stored()).settings).toMatchObject({ activeTeamId: seed.teams[0].id, lastPreset: 'WIN_FIRST' });
  });

  /** 切り替えは保存先に書けたが、その応答だけを待たせる。 */
  function lateSwitch(): { written: Promise<void>; answer(): void } {
    const write = Repository.prototype.updateSettings;
    let answer = (): void => undefined;
    let wrote = (): void => undefined;
    const written = new Promise<void>((resolve) => (wrote = resolve));
    const held = new Promise<void>((resolve) => (answer = resolve));
    vi.spyOn(Repository.prototype, 'updateSettings').mockImplementationOnce(async function (this: Repository, ...args) {
      const result = await write.apply(this, args);
      wrote();
      await held;
      return result;
    });
    return { written, answer: () => answer() };
  }

  it('切り替えの遅い応答が復元の後に届いても、復元したデータの表示を変えない', async () => {
    const a = await openTab();
    await storing(() => a().saveTeam(OTHER, null));
    const late = lateSwitch();
    let switching: Promise<boolean> | null = null;
    await act(async () => {
      switching = a().setActiveTeam(OTHER.id);
      await late.written;
    });
    expect([a().activeTeamId, a().switching]).toEqual([seed.teams[0].id, expect.stringContaining('別のチーム')]);
    const restored = { ...seed, teams: [...seed.teams, OTHER] };
    await act(async () => a().replaceEverything(restored));
    expect(a().switching).toBeNull();
    await act(async () => {
      late.answer();
      await switching;
    });
    expect(a().activeTeamId).toBe(seed.teams[0].id);
    expect((await stored()).settings.activeTeamId).toBe(seed.teams[0].id);
  });

  it('切り替えの遅い失敗が復元の後に届いても、復元したデータの未保存の変更にしない', async () => {
    const a = await openTab();
    await storing(() => a().saveTeam(OTHER, null));
    let fail = (_error: Error): void => undefined;
    vi.spyOn(Repository.prototype, 'updateSettings').mockImplementationOnce(() => new Promise<never>((_resolve, reject) => (fail = reject)));
    let switching: Promise<boolean> | null = null;
    await act(async () => {
      switching = a().setActiveTeam(OTHER.id);
    });
    await act(async () => a().replaceEverything({ ...seed, teams: [...seed.teams, OTHER] }));
    await act(async () => {
      fail(new DOMException('quota', 'QuotaExceededError'));
      expect(await switching).toBe(false);
    });
    expect([a().activeTeamId, a().unsaved]).toEqual([seed.teams[0].id, []]);
  });

  it.each([
    ['知らせが届いていなくても', false],
    ['知らせが届いた後でも', true],
  ])('別のタブの復元の後に届いた、復元前の切り替えの成功応答は画面に入れない (%s)', async (_name, told) => {
    const a = await openTab();
    await storing(() => a().saveTeam(OTHER, null));
    const late = lateSwitch();
    let switching: Promise<boolean> | null = null;
    await act(async () => {
      switching = a().setActiveTeam(OTHER.id);
      await late.written;
    });
    const other = new Repository(await openBackend());
    await other.loadAll();
    await other.replaceAll({ ...seed, teams: [...seed.teams, OTHER] });
    if (told) {
      const channel = new BroadcastChannel('darts-league-order:replaced');
      channel.postMessage('replaced');
      await waitFor(() => expect(a().outdated).toBe(true));
      channel.close();
    }
    await act(async () => {
      late.answer();
      expect(await switching).toBe(false);
    });
    expect([a().activeTeamId, a().outdated, a().unsaved, a().switching]).toEqual([seed.teams[0].id, true, [], null]);
    expect((await stored()).settings.activeTeamId).toBe(seed.teams[0].id);
  });

  describe.each([
    ['知らせが届いた後', true],
    ['知らせが届いていない', false],
  ])('別のタブの復元の後に届いた、復元前の保存の失敗 (%s)', (_name, told) => {
    const THIRD = { id: 'team_third', name: 'チームC', createdAt: 10 };
    /** `method` の書き込みを始め、別のタブが復元してから、容量不足で失敗させる。 */
    async function lateFailure<T>(a: () => AppStore, method: 'updateSettings' | 'saveOrder' | 'savePlayer', run: () => Promise<T>): Promise<T> {
      let fail = (): void => undefined;
      vi.spyOn(Repository.prototype, method).mockImplementationOnce(() => new Promise<never>((_resolve, reject) => (fail = () => reject(new DOMException('quota', 'QuotaExceededError')))));
      let running: Promise<T>;
      await act(async () => {
        running = run();
      });
      await new Repository(await openBackend()).replaceAll({ ...seed, teams: [...seed.teams, OTHER, THIRD] });
      if (told) {
        const channel = new BroadcastChannel('darts-league-order:replaced');
        channel.postMessage('replaced');
        await waitFor(() => expect(a().outdated).toBe(true));
        channel.close();
      }
      let result: T;
      await act(async () => {
        fail();
        result = await running;
      });
      return result!;
    }

    it('チームの切り替え: 先にあった別の切り替えを置き換えない', async () => {
      const a = await openTab();
      await storing(() => a().saveTeam(OTHER, null));
      await storing(() => a().saveTeam(THIRD, null));
      await failing(() => a().setActiveTeam(THIRD.id));
      expect(unsavedOf(a())).toEqual(['チーム「チームC」への切り替え']);
      expect(await lateFailure(a, 'updateSettings', () => a().setActiveTeam(OTHER.id))).toBe(false);
      expect([unsavedOf(a()), a().activeTeamId, a().outdated, a().switching]).toEqual([['チーム「チームC」への切り替え'], seed.teams[0].id, true, null]);
    });

    it('設定・選手: 未保存の変更に積まず、画面の値も変えない', async () => {
      const a = await openTab();
      expect(await lateFailure(a, 'updateSettings', () => a().updateSettings({ lastPreset: 'WIN_FIRST' }))).toBe(false);
      expect([a().unsaved, a().settings.lastPreset, a().outdated]).toEqual([[], 'BALANCED', true]);
      cleanup();
      const b = await openTab();
      expect(await lateFailure(b, 'savePlayer', () => b().savePlayer({ ...playerIn(b()), name: '変更' }))).toBe(false);
      expect([b().unsaved, playerIn(b()).name, b().outdated]).toEqual([[], player.name, true]);
    });

    it('オーダー: 断った理由を呼び出し側に返す', async () => {
      const a = await openTab();
      const order = orderOf(a(), 'ord_a');
      const result = await lateFailure(a, 'saveOrder', () => a().saveOrder({ ...order, title: '変更' }, order));
      expect(result).toMatchObject({ status: 'refused', message: expect.stringContaining('データ全体が置き換えられました') });
      expect([a().unsaved, a().outdated]).toEqual([[], true]);
    });
  });

  it('復元を知った時点で、反映しないと決まった切り替えを待つ表示 (画面の操作止め) をやめる', async () => {
    const a = await openTab();
    await storing(() => a().saveTeam(OTHER, null));
    const late = lateSwitch();
    let switching: Promise<boolean> | null = null;
    await act(async () => {
      switching = a().setActiveTeam(OTHER.id);
      await late.written;
    });
    await new Repository(await openBackend()).replaceAll(seed);
    const channel = new BroadcastChannel('darts-league-order:replaced');
    channel.postMessage('replaced');
    await waitFor(() => expect(a().outdated).toBe(true));
    channel.close();
    expect(a().switching).toBeNull();
    await act(async () => {
      late.answer();
      await switching;
    });
  });

  it('使用中のチームを変えるほかの操作 (n01 からの作成・チーム作成・削除) も、復元の後に届いた成功応答を画面に入れず、成功と答えない', async () => {
    const created = { id: 'team_new', name: '新しいチーム', createdAt: 20 };
    const operations: [keyof Repository, (store: AppStore) => Promise<unknown>][] = [
      ['applyN01Sync', (store) => store.applyN01Sync({ team: created, players: [], format: null, cache: [], base: null }, { activate: true })],
      ['saveTeamSetup', (store) => store.createTeamSetup(created, [], { ...seed.formats[0], id: 'fmt_new', teamId: created.id })],
      ['deleteTeam', (store) => store.deleteTeam(seed.teams[0].id)],
    ];
    for (const [method, run] of operations) {
      cleanup();
      await new Repository(await openBackend()).replaceAll({ ...seed, teams: [...seed.teams, OTHER] });
      const a = await openTab();
      const write = Repository.prototype[method] as (...args: unknown[]) => Promise<unknown>;
      let answer = (): void => undefined;
      let wrote = (): void => undefined;
      const written = new Promise<void>((resolve) => (wrote = resolve));
      vi.spyOn(Repository.prototype, method as 'deleteTeam').mockImplementationOnce(async function (this: Repository, ...args: unknown[]) {
        const result = await write.apply(this, args);
        wrote();
        await new Promise<void>((resolve) => (answer = resolve));
        return result as never;
      });
      let outcome = '';
      await act(async () => {
        void run(a()).then(() => (outcome = 'ok'), () => (outcome = 'refused'));
        await written;
      });
      const other = new Repository(await openBackend());
      await other.loadAll();
      await other.replaceAll({ ...seed, teams: [...seed.teams, OTHER] });
      await act(async () => answer());
      await waitFor(() => expect(outcome).not.toBe(''));
      expect([method, outcome, a().activeTeamId, a().outdated]).toEqual([method, 'refused', seed.teams[0].id, true]);
    }
  });

  it('同じデータを読み直しただけなら、その後に届いた保存の結果も画面に入れる', async () => {
    const a = await openTab();
    const write = Repository.prototype.savePlayer;
    let answer = (): void => undefined;
    const held = new Promise<void>((resolve) => (answer = resolve));
    vi.spyOn(Repository.prototype, 'savePlayer').mockImplementationOnce(async function (this: Repository, ...args) {
      const result = await write.apply(this, args);
      await held;
      return result;
    });
    let saving: Promise<boolean> | null = null;
    await act(async () => {
      saving = a().savePlayer({ ...playerIn(a()), name: '後で保存' });
    });
    await act(async () => a().reload());
    await act(async () => {
      answer();
      expect(await saving).toBe(true);
    });
    expect([playerIn(await stored()).name, playerIn(a()).name]).toEqual(['後で保存', '後で保存']);
  });

  it('続けて頼んだ切り替えは、頼んだ順に 1 つずつ保存し、正本と画面が最後の 1 つにそろう', async () => {
    const a = await openTab();
    await storing(() => a().saveTeam(OTHER, null));
    await storing(() => a().saveTeam({ id: 'team_third', name: '3 つ目', createdAt: 10 }, null));
    const late = lateSwitch();
    const writes = vi.mocked(Repository.prototype.updateSettings);
    await act(async () => {
      const both = [a().setActiveTeam(OTHER.id), a().setActiveTeam('team_third')];
      await late.written;
      expect(writes).toHaveBeenCalledTimes(1);
      late.answer();
      expect(await Promise.all(both)).toEqual([true, true]);
    });
    vi.restoreAllMocks();
    expect([a().activeTeamId, (await stored()).settings.activeTeamId, a().switching]).toEqual(['team_third', 'team_third', null]);
  });

  it('切り替えの保存中に、同じチームをもう一度頼んでも、書くのは 1 回だけ', async () => {
    const a = await openTab();
    await storing(() => a().saveTeam(OTHER, null));
    const write = vi.spyOn(Repository.prototype, 'updateSettings');
    await act(async () => {
      expect(await Promise.all([a().setActiveTeam(OTHER.id), a().setActiveTeam(OTHER.id)])).toEqual([true, true]);
    });
    expect(write).toHaveBeenCalledTimes(1);
    vi.restoreAllMocks();
    expect(a().activeTeamId).toBe(OTHER.id);
  });

  it('別のタブが消したチームへの切り替えは、断って保存しない', async () => {
    const a = await openTab();
    await storing(() => a().saveTeam(OTHER, null));
    const other = new Repository(await openBackend());
    await other.loadAll();
    await other.deleteTeam(OTHER.id);
    await act(async () => {
      expect(await a().setActiveTeam(OTHER.id)).toBe(false);
    });
    expect((await stored()).settings.activeTeamId).toBe(seed.teams[0].id);
    expect([a().activeTeamId, a().outdated]).toEqual([seed.teams[0].id, false]);
  });
});
