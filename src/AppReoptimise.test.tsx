import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { IDBFactory } from 'fake-indexeddb';
import 'fake-indexeddb/auto';
import '@testing-library/jest-dom/vitest';
import { App } from './App';
import { ToastProvider } from './components/ui';
import { AppStoreProvider } from './state/appStore';
import { resetBackendCache } from './storage/db';
import { generateOrder } from './optimizer/generateOrder';
import { TEAM_A, seed } from './test/appHarness';
import type { GenerateResult, OrderInput } from './domain/types';

vi.mock('./pwa', () => ({ onUpdateAvailable: () => () => undefined, initServiceWorker: () => undefined }));

/** 再最適化: 1 回の操作で生成も 1 回。React は StrictMode で更新関数を 2 回呼ぶ (main.tsx と同じ包み方)。 */

const runner = vi.hoisted(() => ({ pending: [] as { input: OrderInput; resolve: (result: GenerateResult) => void }[] }));

vi.mock('./optimizer/runner', () => ({
  createRunner: () => ({
    mode: 'sync' as const,
    generate: (input: OrderInput) => new Promise<GenerateResult>((resolve) => runner.pending.push({ input, resolve })),
    dispose: () => undefined,
  }),
}));

afterEach(cleanup);
beforeEach(() => {
  window.scrollTo = vi.fn() as never;
  globalThis.indexedDB = new IDBFactory();
  resetBackendCache();
  runner.pending.length = 0;
});

const answer = (index: number): void => {
  const { input, resolve } = runner.pending[index];
  act(() => resolve(generateOrder(input, { candidateCount: 1 })));
};

async function openResult(): Promise<ReturnType<typeof userEvent.setup>> {
  await seed();
  const user = userEvent.setup();
  render(
    <StrictMode>
      <ToastProvider>
        <AppStoreProvider>
          <App />
        </AppStoreProvider>
      </ToastProvider>
    </StrictMode>,
  );
  await user.click(await screen.findByRole('button', { name: 'オーダーを作る' }));
  const generate = await screen.findByRole('button', { name: /オーダーを生成/ });
  await waitFor(() => expect(generate).toBeEnabled());
  await user.click(generate);
  await waitFor(() => expect(runner.pending).toHaveLength(1));
  answer(0);
  await screen.findByRole('heading', { name: 'オーダー結果' });
  return user;
}

const recalculate = (order: number): HTMLElement => screen.getByRole('button', { name: new RegExp(`^Game ${order} .*だけ再計算$`) });

describe('再最適化', () => {
  it('1 回の操作で生成は 1 回だけ。ほかのゲームをロックした入力で計算し、結果にもロックが残る', async () => {
    const user = await openResult();
    await user.click(recalculate(1));

    expect(runner.pending).toHaveLength(2);
    const locked = runner.pending[1].input.locks;
    expect(new Set(locked.map((lock) => lock.gameId))).toEqual(new Set([`${TEAM_A}_g2`, `${TEAM_A}_g3`]));

    answer(1);
    await waitFor(() => expect(recalculate(1)).toBeEnabled());
    await user.click(screen.getByRole('button', { name: 'ロックを保ったまま再最適化' }));
    expect(runner.pending).toHaveLength(3);
    expect(runner.pending[2].input.locks).toEqual(locked);
  });

  it('元に戻すと、再最適化の前のロックに戻る', async () => {
    const user = await openResult();
    await user.click(recalculate(1));
    answer(1);
    await waitFor(() => expect(recalculate(1)).toBeEnabled());

    const undo = screen.getByRole('button', { name: '元に戻す' });
    await user.click(undo);
    if (!undo.hasAttribute('disabled')) await user.click(undo);
    await user.click(screen.getByRole('button', { name: 'ロックを保ったまま再最適化' }));
    expect(runner.pending[runner.pending.length - 1].input.locks).toEqual([]);
  });

  it('計算の途中で新しいオーダーに移ったら、届いた結果は捨てる', async () => {
    const user = await openResult();
    await user.click(recalculate(1));
    const nav = screen.getByRole('navigation', { name: 'メインナビゲーション' });
    await user.click(within(nav).getByRole('button', { name: 'ホーム' }));
    await user.click(await screen.findByRole('button', { name: 'オーダーを作る' }));
    await screen.findByRole('heading', { name: 'オーダー設定' });
    answer(1);
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(screen.queryByRole('heading', { name: 'オーダー結果' })).toBeNull();
  });
});
