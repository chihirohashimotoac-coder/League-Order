import { afterEach, beforeEach, describe, expect, it } from 'vitest';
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

const stored = async () => new Repository(await openBackend()).loadAll();
const orderOf = (store: AppStore, id: string) => store.orders.find((order) => order.id === id)!;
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

  it('保存に失敗した変更は書き出しに残し、累計と台帳は保存済みの値でそろえる', async () => {
    const a = await openTab();
    const b = await openTab();
    await act(async () => {
      const order = orderOf(a(), 'ord_a');
      await a().commitSeason(order, order.versions[0]);
    });
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = () => {
      throw new DOMException('quota', 'QuotaExceededError');
    };
    try {
      await act(async () => {
        expect(await b().savePlayer({ ...playerIn(b()), name: '保存できない改名' })).toBe(false);
      });
    } finally {
      IDBObjectStore.prototype.put = put;
    }
    const { snapshot, unsaved } = await b().exportSnapshot();
    expect(unsaved).toBe(true);
    expect(playerIn(snapshot)).toMatchObject({ name: '保存できない改名', seasonAppearances: 2 });
    expect(snapshot.seasonCommits.map((commit) => commit.id)).toEqual(['ord_a']);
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
      await a().updateSettings(add('先'));
      await a().updateSettings({ activeTeamId: 'team_other' });
    });
    await act(async () => {
      await b().updateSettings(add('後'));
    });
    expect((await stored()).settings.followed?.map((entry) => entry.name)).toEqual(['先']);
    expect(b().settings.followed?.map((entry) => entry.name)).toEqual(['先']);
    expect(b().activeTeamId).toBe(seed.teams[0].id);
  });

  it('データ全体を置き換えられた古い画面からの書き出しも、累計と台帳がそろう (別のタブの反映を台帳なしで数えない)', async () => {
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
    await act(async () => a().replaceEverything({ ...seed, orders: [] }));
    const { snapshot, unsaved } = await b().exportSnapshot();
    expect(unsaved).toBe(true);
    const file = parseBackup(serialiseBackup(snapshot));
    if (!file.ok) throw new Error(file.errors.join());
    await act(async () => a().replaceEverything(file.snapshot));
    for (const id of ['ord_a', 'ord_b']) {
      await act(async () => {
        const order = orderOf(a(), id);
        await a().commitSeason(order, order.versions[0]);
      });
    }
    expect(playerIn(await stored()).seasonAppearances).toBe(4);
  });

  it('古い画面の書き出しに、その画面で削除したものは戻らない', async () => {
    const a = await openTab();
    const b = await openTab();
    await act(async () => {
      expect((await b().deleteOrder('ord_b')).ok).toBe(true);
      await b().deletePlayer(seed.players[1].id);
    });
    await act(async () => a().replaceEverything({ ...seed, orders: [] }));
    const { snapshot } = await b().exportSnapshot();
    expect(snapshot.orders.map((order) => order.id)).toEqual(['ord_a']);
    expect(snapshot.players.map((entry) => entry.id)).not.toContain(seed.players[1].id);
  });

  it('保存できなかった版と、別のタブが反映した同じ番号の版が違っても、控えは復元でき、両方の内容が残る', async () => {
    const a = await openTab();
    const b = await openTab();
    const v1 = orderOf(a(), 'ord_a');
    const mine = { ...revised(v1, player.id, 1), title: '保存できない版' };
    await withoutSpace(async () => {
      expect((await b().saveOrder(mine, v1)).status).toBe('failed');
    });
    const theirs = revised(v1, player.id, 3);
    await act(async () => {
      await a().saveTeam({ id: 'team_other', name: '別のチーム', createdAt: 9 }, null);
      await a().saveOrder(theirs, v1);
      expect((await a().commitSeason(theirs, theirs.versions[1])).ok).toBe(true);
    });
    const file = parseBackup(serialiseBackup((await b().exportSnapshot()).snapshot));
    if (!file.ok) throw new Error(file.errors.join());
    expect(file.warnings).toEqual([]);
    const { orders, seasonCommits, teams } = file.snapshot;
    expect(orders.find((order) => order.id === 'ord_a')!.versions[1].fingerprint).toBe(theirs.versions[1].fingerprint);
    expect(orders.find((order) => order.id !== 'ord_a' && order.title.includes('保存できない版'))).toMatchObject({ versions: [], seasonApplied: false });
    expect(seasonCommits).toHaveLength(1);
    // 別のタブだけにあるものも落とさない。
    expect(teams.map((team) => team.id)).toContain('team_other');
  });

  it('保存に失敗した変更は、次の保存が成功したときに一緒に保存する', async () => {
    const a = await openTab();
    await withoutSpace(async () => {
      expect(await a().savePlayer({ ...playerIn(a()), name: '改名' })).toBe(false);
    });
    await act(async () => {
      expect(await a().savePlayer({ ...playerIn(a()), rating: 9 })).toBe(true);
    });
    expect(playerIn(await stored())).toMatchObject({ name: '改名', rating: 9 });
    expect(playerIn(a())).toMatchObject({ name: '改名', rating: 9 });
  });

  it('続けて行った 2 つの編集の先だけが失敗しても、画面から消さず、次の保存で保存する', async () => {
    const a = await openTab();
    const put = IDBObjectStore.prototype.put;
    let failures = 1;
    IDBObjectStore.prototype.put = function (this: IDBObjectStore, ...args: Parameters<typeof put>) {
      if (failures-- > 0) throw new DOMException('quota', 'QuotaExceededError');
      return put.apply(this, args);
    };
    try {
      await act(async () => {
        const first = a().savePlayer({ ...playerIn(a()), name: '改名' });
        await Promise.resolve();
        const second = a().savePlayer({ ...playerIn(a()), name: '改名', rating: 9 }, { ...playerIn(a()), name: '改名' });
        expect(await Promise.all([first, second])).toEqual([false, true]);
      });
    } finally {
      IDBObjectStore.prototype.put = put;
    }
    expect(playerIn(a())).toMatchObject({ name: '改名', rating: 9 });
    await act(async () => {
      await a().savePlayer({ ...playerIn(a()), note: 'x' });
    });
    expect(playerIn(await stored())).toMatchObject({ name: '改名', rating: 9, note: 'x' });
  });

  it('保存に失敗した後でも、断られた変更だけを画面から取り消し、保存できていない変更は残す', async () => {
    const a = await openTab();
    const b = await openTab();
    const [x, y] = seed.players;
    await withoutSpace(async () => {
      await b().savePlayer({ ...playerIn(b()), name: '保存できない改名' });
    });
    const before = b().pairs;
    const row = { teamId: x.teamId, a: x.id, b: y.id, pastTogetherCount: 0 };
    await act(async () => {
      for (const old of a().pairs.filter((entry) => [entry.a, entry.b].sort().join() === [x.id, y.id].sort().join())) await a().savePair({ ...old, affinity: 'NEUTRAL', pastTogetherCount: 0 });
      await a().savePair({ ...row, id: 'pr_a', affinity: 'FORBIDDEN' });
    });
    await act(async () => {
      expect(await b().savePair({ ...row, id: 'pr_b', affinity: 'GOOD' })).toBe(false);
    });
    expect(b().pairs).toEqual(before);
    expect(playerIn(b()).name).toBe('保存できない改名');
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
