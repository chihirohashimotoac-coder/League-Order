import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { IDBFactory } from 'fake-indexeddb';
import 'fake-indexeddb/auto';
import '@testing-library/jest-dom/vitest';
import { openBackend, resetBackendCache } from './storage/db';
import { Repository } from './storage/repository';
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

describe('保存できなかったチームの切り替えを取り消す', () => {
  async function workInOtherTeam(user: User, work: boolean): Promise<HTMLElement> {
    await seed();
    renderApp();
    await screen.findByRole('heading', { name: 'チームA', level: 1 });
    vi.spyOn(Repository.prototype, 'updateSettings').mockRejectedValue(new DOMException('quota', 'QuotaExceededError'));
    await user.click(screen.getByRole('button', { name: '切替・管理' }));
    await user.click(within(await screen.findByRole('dialog', { name: 'チーム' })).getByRole('button', { name: /^チームB/ }));
    await screen.findByRole('heading', { name: 'チームB', level: 1 });
    if (work) {
      await pressGenerate(user);
      await screen.findByRole('heading', { name: 'オーダー結果' });
      expect(runner.inputs.at(-1)!.teamId).toBe(TEAM_B);
    }
    return within(await screen.findByTestId('unsaved-changes')).getByRole('button', { name: /設定を取り消す/ });
  }

  it('作業中のオーダーが消えるなら先に確かめる。取りやめれば設定も作業も残り、破棄を選べば元のチームに戻る', async () => {
    const user = userEvent.setup();
    const discard = await workInOtherTeam(user, true);
    await user.click(discard);
    const dialog = await screen.findByRole('dialog', { name: 'チームを切り替える' });
    expect(dialog).toHaveTextContent('チームA');
    await user.click(within(dialog).getByRole('button', { name: 'キャンセル' }));
    expect(screen.getByRole('heading', { name: 'オーダー結果' })).toBeInTheDocument();
    expect(screen.getByTestId('unsaved-changes')).toBeInTheDocument();
    expect(document.querySelector('.app-header')).toHaveTextContent('チームB');

    await user.click(screen.getByRole('button', { name: /設定を取り消す/ }));
    await user.click(within(await screen.findByRole('dialog', { name: 'チームを切り替える' })).getByRole('button', { name: '破棄して切り替える' }));
    await waitFor(() => expect(document.querySelector('.app-header')).toHaveTextContent('チームA'));
    expect(screen.queryByTestId('unsaved-changes')).toBeNull();
  }, 20_000);

  it('失う作業がなければ、確かめずに戻る', async () => {
    const user = userEvent.setup();
    await user.click(await workInOtherTeam(user, false));
    expect(await screen.findByRole('heading', { name: 'チームA', level: 1 })).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
