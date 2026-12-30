import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { IDBFactory } from 'fake-indexeddb';
import 'fake-indexeddb/auto';
import '@testing-library/jest-dom/vitest';
import { resetBackendCache } from './storage/db';
import { Repository } from './storage/repository';
import { TEAM_B, openScreen, renderApp, seed } from './test/appHarness';
import { generateOrder } from './optimizer/generateOrder';
import type { OrderInput } from './domain/types';

vi.mock('./pwa', () => ({ onUpdateAvailable: () => () => undefined, initServiceWorker: () => undefined }));
vi.mock('./optimizer/runner', () => ({
  createRunner: () => ({ mode: 'sync' as const, generate: async (input: OrderInput) => generateOrder(input), dispose: () => undefined }),
}));
// 観戦の選手カードの「次戦オーダーを作る」だけを置き換える (カードそのものは e2e/matches.spec.ts)。
vi.mock('./features/matches/ui/MatchesEntry', () => ({
  default: ({ onOrder }: { onOrder: (teamId: string) => void }) => (
    <button type="button" onClick={() => onOrder('team_b')}>
      B の次戦オーダー
    </button>
  ),
}));

beforeEach(() => {
  window.scrollTo = vi.fn() as never;
  globalThis.indexedDB = new IDBFactory();
  resetBackendCache();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it('観戦から別のチームの次戦オーダーへ: 未保存の作業を失うなら確かめ、切り替えを保存できてから設定を開く', async () => {
  expect(TEAM_B).toBe('team_b');
  const user = userEvent.setup();
  await seed();
  renderApp();
  await user.click(await screen.findByRole('button', { name: 'オーダーを作る' }));
  const generate = await screen.findByRole('button', { name: /オーダーを生成/ });
  await waitFor(() => expect(generate).toBeEnabled());
  await user.click(generate);
  await screen.findByRole('button', { name: '下書きを保存' });
  const order = async (): Promise<HTMLElement> => {
    await openScreen(user, '観戦');
    await user.click(await screen.findByRole('button', { name: 'B の次戦オーダー' }));
    return screen.findByRole('dialog', { name: 'チームを切り替える' });
  };
  const header = document.querySelector('.app-header')!;

  await user.click(within(await order()).getByRole('button', { name: 'キャンセル' }));
  expect(header).toHaveTextContent('チームA');

  // 保存できなければ、観戦の画面のまま。作業も残る。
  const save = vi.spyOn(Repository.prototype, 'updateSettings').mockRejectedValueOnce(new DOMException('quota', 'QuotaExceededError'));
  await user.click(within(await order()).getByRole('button', { name: '破棄して切り替える' }));
  await screen.findByTestId('unsaved-changes');
  expect(screen.queryByRole('heading', { name: 'オーダー設定' })).toBeNull();
  expect(header).toHaveTextContent('チームA');

  save.mockRestore();
  await user.click(within(await order()).getByRole('button', { name: '破棄して切り替える' }));
  await screen.findByRole('heading', { name: 'オーダー設定' });
  expect(header).toHaveTextContent('チームB');
}, 30_000);
