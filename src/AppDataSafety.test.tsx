import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { IDBFactory } from 'fake-indexeddb';
import 'fake-indexeddb/auto';
import '@testing-library/jest-dom/vitest';
import { openBackend, resetBackendCache } from './storage/db';
import { Repository } from './storage/repository';
import { TEAM_A, openScreen, renderApp, seed } from './test/appHarness';

vi.mock('./pwa', () => ({ onUpdateAvailable: () => () => undefined, initServiceWorker: () => undefined }));

/**
 * 画面から見た保存の安全性: 保存済みの不明なプリセット名で画面が落ちないこと、保存に失敗したら
 * 「保存に失敗しました」と知らせ、保存済みのデータは元のまま残ること。
 */

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

beforeEach(() => {
  window.scrollTo = vi.fn() as never;
  globalThis.indexedDB = new IDBFactory();
  resetBackendCache();
});

/** これ以降の書き込み (readwrite のトランザクション) をすべて失敗させる。 */
function failWrites(): void {
  const original = IDBDatabase.prototype.transaction;
  vi.spyOn(IDBDatabase.prototype, 'transaction').mockImplementation(function transaction(
    this: IDBDatabase,
    ...args: Parameters<IDBDatabase['transaction']>
  ) {
    if (args[1] === 'readwrite') throw new DOMException('quota', 'QuotaExceededError');
    return original.apply(this, args);
  });
}

async function stored(): Promise<Awaited<ReturnType<Repository['loadAll']>>> {
  resetBackendCache();
  return new Repository(await openBackend()).loadAll();
}

describe('data safety in the app', () => {
  it('opens オーダー設定 when the stored settings name an unknown preset', async () => {
    await seed();
    const backend = await openBackend();
    const settings = await backend.get<{ id: string; lastPreset: string }>('settings', 'app');
    await backend.put('settings', { ...settings!, lastPreset: 'SPEED' });
    resetBackendCache();

    const user = userEvent.setup();
    renderApp();
    await user.click(await screen.findByRole('button', { name: 'オーダーを作る' }));
    await screen.findByRole('heading', { name: 'オーダー設定' });
    await waitFor(() => expect(screen.getByRole('button', { name: /オーダーを生成/ })).toBeEnabled());
  });

  it('reports a failed 全データ削除, keeps the dialog open and the stored data intact', async () => {
    await seed();
    const user = userEvent.setup();
    renderApp();
    await screen.findByRole('button', { name: 'オーダーを作る' });
    await openScreen(user, '設定 / バックアップ');
    await user.click(await screen.findByRole('button', { name: '全データ削除' }));
    const dialog = await screen.findByRole('dialog', { name: '全データを削除' });

    failWrites();
    await user.click(within(dialog).getByRole('button', { name: '削除する' }));

    await screen.findByText(/保存に失敗しました/);
    expect(screen.getByRole('dialog', { name: '全データを削除' })).toBeInTheDocument();
    vi.restoreAllMocks();
    const after = await stored();
    expect(after.teams.length).toBe(2);
    expect(after.players.length).toBe(8);
    expect(after.settings.activeTeamId).toBe(TEAM_A);
  });
});
