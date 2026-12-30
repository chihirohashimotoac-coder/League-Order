import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { IDBFactory } from 'fake-indexeddb';
import 'fake-indexeddb/auto';
import '@testing-library/jest-dom/vitest';
import { openBackend, resetBackendCache } from './storage/db';
import { Repository } from './storage/repository';
import { parseBackup, serialiseBackup } from './storage/backup';
import { TEAM_A, TEAM_B, openScreen, renderApp, seed } from './test/appHarness';
import { generateOrder } from './optimizer/generateOrder';
import type { GenerateResult, OrderInput } from './domain/types';

/** 保存を待っている変更・保存できなかった変更と、作業中のオーダー (docs/UNSAVED_CHANGES.md)。 */

vi.mock('./pwa', () => ({ onUpdateAvailable: () => () => undefined, initServiceWorker: () => undefined }));

const runner = vi.hoisted(() => ({ inputs: [] as OrderInput[] }));
vi.mock('./optimizer/runner', () => ({
  createRunner: () => ({
    generate: async (input: OrderInput): Promise<GenerateResult> => {
      runner.inputs.push(input);
      return generateOrder(input);
    },
    dispose: () => undefined,
  }),
}));

type User = ReturnType<typeof userEvent.setup>;

beforeEach(() => {
  window.scrollTo = vi.fn() as never;
  globalThis.indexedDB = new IDBFactory();
  resetBackendCache();
  runner.inputs.length = 0;
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const repository = async (): Promise<Repository> => {
  resetBackendCache();
  return new Repository(await openBackend());
};
const stored = async () => (await repository()).loadAll();

async function pressGenerate(user: User): Promise<void> {
  await openScreen(user, 'ホーム');
  await user.click(await screen.findByRole('button', { name: 'オーダーを作る' }));
  const generate = await screen.findByRole('button', { name: /オーダーを生成/ });
  await waitFor(() => expect(generate).toBeEnabled());
  await user.click(generate);
}

describe('ペア設定の保存を待っている間の生成', () => {
  const pair = { id: 'pr_1', teamId: TEAM_A, a: `${TEAM_A}_p1`, b: `${TEAM_A}_p2`, affinity: 'FORBIDDEN' as const, pastTogetherCount: 0 };

  /** 禁止を「普通」にして、その保存を待たせたまま生成を押す。返り値は、保存の結果を決める関数。 */
  async function generateWhileLifting(user: User): Promise<{ finish(failure?: Error): Promise<void> }> {
    await seed();
    await (await repository()).savePair(pair);
    resetBackendCache();
    renderApp();
    await screen.findByRole('heading', { name: 'チームA', level: 1 });
    await openScreen(user, 'ペア相性');
    const save = Repository.prototype.savePair;
    let settle: (failure?: Error) => void = () => undefined;
    const spy = vi.spyOn(Repository.prototype, 'savePair').mockImplementation(async function (this: Repository, ...args) {
      const failure = await new Promise<Error | undefined>((resolve) => (settle = resolve));
      if (failure) throw failure;
      return save.apply(this, args);
    });
    await user.click(await screen.findByRole('button', { name: '普通' }));
    await waitFor(() => expect(spy).toHaveBeenCalled());
    await pressGenerate(user);
    return { finish: (failure) => act(async () => settle(failure)) };
  }

  it('禁止の解除を保存できなければ、禁止のまま生成する (保存されていない解除で、禁止の 2 人を組ませない)', async () => {
    const user = userEvent.setup();
    const { finish } = await generateWhileLifting(user);
    await finish(new DOMException('quota', 'QuotaExceededError'));
    await screen.findByRole('heading', { name: 'オーダー結果' });
    expect(runner.inputs).toHaveLength(1);
    expect(runner.inputs[0].pairs).toMatchObject([{ a: pair.a, b: pair.b, affinity: 'FORBIDDEN' }]);
    await user.click(screen.getByRole('button', { name: /オーダーを確定/ }));
    await waitFor(async () => expect((await stored()).orders[0]?.versions).toHaveLength(1));
    const [order] = (await stored()).orders;
    expect(order.versions[0].assignments.filter(({ playerIds }) => playerIds.includes(pair.a) && playerIds.includes(pair.b))).toEqual([]);
    expect(order.input.pairs).toEqual((await stored()).pairs);
  }, 20_000);

  it('解除を保存できたら、解除した条件で生成する', async () => {
    const user = userEvent.setup();
    const { finish } = await generateWhileLifting(user);
    await finish();
    await screen.findByRole('heading', { name: 'オーダー結果' });
    expect(runner.inputs.map((input) => input.pairs)).toEqual([[]]);
  }, 20_000);
});

/** 作業中のオーダーが画面に残っている (見出し「オーダー結果」は、オーダーがなくても出る)。 */
const expectWorkKept = (): HTMLElement => screen.getByRole('button', { name: '下書きを保存' });
const headerEl = (): Element => document.querySelector('.app-header')!;
const teamSheet = (): Promise<HTMLElement> => screen.findByRole('dialog', { name: 'チーム' });
async function pickTeam(user: User, name: RegExp): Promise<void> {
  await user.click(screen.getByRole('button', { name: 'チーム切替 / 管理' }));
  await user.click(within(await teamSheet()).getByRole('button', { name }));
}
const confirmSwitch = (): Promise<HTMLElement> => screen.findByRole('dialog', { name: 'チームを切り替える' });
const approve = async (user: User): Promise<void> => user.click(within(await confirmSwitch()).getByRole('button', { name: '破棄して切り替える' }));

/** A で作った、保存していないオーダーがある画面。 */
async function workInA(user: User): Promise<void> {
  await seed();
  renderApp();
  await screen.findByRole('heading', { name: 'チームA', level: 1 });
  await pressGenerate(user);
  await screen.findByRole('heading', { name: 'オーダー結果' });
}

/** これ以降の切り替えの保存を待たせる。返り値は、保存を進める (`failure` なら失敗させる) 関数と、保存の呼び出し。 */
function holdSwitch(): { finish(failure?: Error): Promise<void>; calls(): number } {
  const write = Repository.prototype.updateSettings;
  let settle: (failure?: Error) => void = () => undefined;
  const spy = vi.spyOn(Repository.prototype, 'updateSettings').mockImplementation(async function (this: Repository, ...args) {
    const failure = await new Promise<Error | undefined>((resolve) => (settle = resolve));
    if (failure) throw failure;
    return write.apply(this, args);
  });
  return {
    finish: async (failure) => {
      await act(async () => settle(failure));
      await waitFor(() => expect(screen.queryByTestId('team-switching')).toBeNull());
    },
    calls: () => spy.mock.calls.length,
  };
}
const full = new DOMException('quota', 'QuotaExceededError');
const generatedFor = (): string[] => runner.inputs.map((input) => input.teamId);

describe('チームの切り替えの結果を待つ間', () => {
  it('保存が決まるまで A のまま待ち、生成の入口を開かない。別のタブが B を消していたら、A の未保存の作業が残る', async () => {
    const user = userEvent.setup();
    await workInA(user);
    const held = holdSwitch();
    await pickTeam(user, /^チームB/);
    await approve(user);
    await waitFor(() => expect(held.calls()).toBe(1));
    expect(headerEl()).toHaveTextContent('チームA');
    expect(await screen.findByTestId('team-switching')).toHaveTextContent('チームB');
    expect(document.querySelector('.page-view')).toHaveAttribute('inert');

    // jsdom は inert を操作に反映しないので、押しても何も始まらないことまで確かめる。
    await user.click(screen.getByRole('button', { name: /再生成|もう一度|作り直/ }));
    expect(generatedFor()).toEqual([TEAM_A]);

    const other = await repository();
    await other.loadAll();
    await other.deleteTeam(TEAM_B);
    await held.finish();
    expect(await screen.findByText(/切り替え先のチームは別のタブで削除されている/)).toBeInTheDocument();
    expect(headerEl()).toHaveTextContent('チームA');
    expectWorkKept();
    expect(screen.queryByTestId('unsaved-changes')).toBeNull();
    await user.click(screen.getByRole('button', { name: '下書きを保存' }));
    await waitFor(async () => expect((await stored()).orders.map((order) => order.teamId)).toEqual([TEAM_A]));
    expect((await stored()).teams.map((team) => team.id)).toEqual([TEAM_A]);
  }, 30_000);

  it('待つ間のチームのシートでは、ほかの操作を始められない (結果とともに閉じても、入力中の内容を失わない)', async () => {
    const user = userEvent.setup();
    await seed();
    renderApp();
    await screen.findByRole('heading', { name: 'チームA', level: 1 });
    const held = holdSwitch();
    await pickTeam(user, /^チームB/);
    await waitFor(() => expect(held.calls()).toBe(1));
    const actions = within(await teamSheet()).getAllByRole('button', { name: /チームA|チームB|編集|追加|作成/ });
    expect(actions).toHaveLength(6);
    for (const action of actions) expect(action).toBeDisabled();
    await held.finish();
    await waitFor(() => expect(headerEl()).toHaveTextContent('チームB'));
    expect(screen.queryByRole('dialog')).toBeNull();
  }, 30_000);

  it('観戦の画面は待つ間も使え、続けて押しても、保存と切り替えは 1 回だけ', async () => {
    const user = userEvent.setup();
    await seed();
    renderApp();
    await screen.findByRole('heading', { name: 'チームA', level: 1 });
    const held = holdSwitch();
    await user.click(screen.getByRole('button', { name: 'チーム切替 / 管理' }));
    const target = within(await teamSheet()).getByRole('button', { name: /^チームB/ });
    await user.dblClick(target);
    await waitFor(() => expect(held.calls()).toBe(1));
    await user.keyboard('{Escape}');
    await openScreen(user, '観戦');
    expect(document.querySelector('.page-view')).not.toHaveAttribute('inert');
    await held.finish();
    await openScreen(user, 'ホーム');
    expect(await screen.findByRole('heading', { name: 'チームB', level: 1 })).toBeInTheDocument();
    expect(held.calls()).toBe(1);
    expect((await stored()).settings.activeTeamId).toBe(TEAM_B);
  }, 30_000);

  it('保存できなければ A の選択と作業が残り、一覧から再試行できる (同じ確認を通る)。取り消しても A のまま', async () => {
    const user = userEvent.setup();
    await workInA(user);
    const held = holdSwitch();
    await pickTeam(user, /^チームB/);
    await approve(user);
    await waitFor(() => expect(held.calls()).toBe(1));
    await held.finish(full);
    expect(headerEl()).toHaveTextContent('チームA');
    expectWorkKept();
    const list = await screen.findByTestId('unsaved-changes');
    expect(list).toHaveTextContent('チーム「チームB」への切り替え');

    // 再試行: 取りやめれば何も変わらない。
    await user.click(within(list).getByRole('button', { name: /再試行/ }));
    await user.click(within(await confirmSwitch()).getByRole('button', { name: 'キャンセル' }));
    expect(held.calls()).toBe(1);
    expect(screen.getByTestId('unsaved-changes')).toBeInTheDocument();
    // 取り消し: 使用中のチームも作業も変わらないので、確認は出ない。
    await user.click(within(list).getByRole('button', { name: /取り消す/ }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByTestId('unsaved-changes')).toBeNull();
    expectWorkKept();
    expect(headerEl()).toHaveTextContent('チームA');
  }, 30_000);

  it('再試行は最新の状態を確かめる: 消えた B は正本に戻らず、A の作業が残る。残っていれば切り替わる', async () => {
    const user = userEvent.setup();
    await workInA(user);
    let held = holdSwitch();
    await pickTeam(user, /^チームB/);
    await approve(user);
    await waitFor(() => expect(held.calls()).toBe(1));
    await held.finish(full);
    vi.restoreAllMocks();
    const other = await repository();
    const all = await other.loadAll();
    await other.deleteTeam(TEAM_B);
    await user.click(within(await screen.findByTestId('unsaved-changes')).getByRole('button', { name: /再試行/ }));
    await approve(user);
    expect(await screen.findByText(/切り替え先のチームは別のタブで削除されている/)).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByTestId('unsaved-changes')).toBeNull());
    expectWorkKept();
    expect((await stored()).teams.map((team) => team.id)).toEqual([TEAM_A]);
    expect(all.teams).toHaveLength(2);

    cleanup();
    globalThis.indexedDB = new IDBFactory();
    resetBackendCache();
    await workInA(user);
    held = holdSwitch();
    await pickTeam(user, /^チームB/);
    await approve(user);
    await waitFor(() => expect(held.calls()).toBe(1));
    await held.finish(full);
    vi.restoreAllMocks();
    await user.click(within(await screen.findByTestId('unsaved-changes')).getByRole('button', { name: /再試行/ }));
    await approve(user);
    await waitFor(() => expect(headerEl()).toHaveTextContent('チームB'));
    expect(screen.queryByTestId('unsaved-changes')).toBeNull();
    expect((await stored()).settings.activeTeamId).toBe(TEAM_B);
  }, 60_000);

  it('別のタブの復元を知って読み直しを取りやめた後に、復元前の切り替えの成功応答が届いても、A の作業が残る', async () => {
    const user = userEvent.setup();
    await workInA(user);
    // 保存先には書けたが、その応答だけを待たせる。
    const write = Repository.prototype.updateSettings;
    let answer = (): void => undefined;
    let wrote = false;
    vi.spyOn(Repository.prototype, 'updateSettings').mockImplementationOnce(async function (this: Repository, ...args) {
      const result = await write.apply(this, args);
      wrote = true;
      await new Promise<void>((resolve) => (answer = resolve));
      return result;
    });
    await pickTeam(user, /^チームB/);
    await approve(user);
    await waitFor(() => expect(wrote).toBe(true));

    const other = await repository();
    const now = await other.loadAll();
    await other.replaceAll({ ...now, settings: { ...now.settings, activeTeamId: TEAM_A } });
    const channel = new BroadcastChannel('darts-league-order:replaced');
    channel.postMessage('replaced');
    const notice = await screen.findByRole('dialog', { name: 'データが置き換えられました' });
    channel.close();
    await user.click(within(notice).getByRole('button', { name: 'キャンセル' }));
    await act(async () => answer());
    await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(headerEl()).toHaveTextContent('チームA');
    expectWorkKept();
    expect(screen.queryByText(/に切り替えました/)).toBeNull();
    expect((await stored()).settings.activeTeamId).toBe(TEAM_A);
  }, 30_000);

  it('保存できなかったほかの設定を取り消すときは、使用中のチームが変わらないので確かめない', async () => {
    const user = userEvent.setup();
    vi.spyOn(Repository.prototype, 'updateSettings').mockRejectedValue(full);
    await workInA(user);
    await user.click(within(await screen.findByTestId('unsaved-changes')).getByRole('button', { name: /設定を取り消す/ }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByTestId('unsaved-changes')).toBeNull();
    expectWorkKept();
  }, 30_000);
});

describe('名前のないチーム (旧バックアップ) が関わる切り替え', () => {
  it.each(['', '　 '])('名前が「%s」のチームへ移るときも、未保存の作業を失うなら確かめる', async (name) => {
    const user = userEvent.setup();
    await seed();
    const before = await stored();
    const file = JSON.parse(serialiseBackup(before));
    file.data.teams.find((team: { id: string }) => team.id === TEAM_B).name = name;
    const parsed = parseBackup(JSON.stringify(file));
    if (!parsed.ok) throw new Error(parsed.errors.join());
    expect(parsed.snapshot.teams.find((team) => team.id === TEAM_B)!.name).toBe(name);
    await (await repository()).replaceAll(parsed.snapshot);
    resetBackendCache();
    renderApp();
    await screen.findByRole('heading', { name: 'チームA', level: 1 });
    await pressGenerate(user);
    await screen.findByRole('heading', { name: 'オーダー結果' });

    await pickTeam(user, /名称未設定/);
    expect(await confirmSwitch()).toHaveTextContent('名称未設定');
    await user.click(within(await confirmSwitch()).getByRole('button', { name: 'キャンセル' }));
    await user.keyboard('{Escape}');
    expectWorkKept();
    expect((await stored()).settings.activeTeamId).toBe(TEAM_A);

    await pickTeam(user, /名称未設定/);
    await approve(user);
    await waitFor(async () => expect((await stored()).settings.activeTeamId).toBe(TEAM_B));
    await waitFor(() => expect(screen.queryByRole('button', { name: '下書きを保存' })).toBeNull());
  }, 30_000);
});
