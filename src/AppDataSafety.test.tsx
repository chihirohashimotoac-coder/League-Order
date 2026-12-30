import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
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

  /** オーダーを 1 つ生成して、結果画面まで進む。 */
  async function generate(user: ReturnType<typeof userEvent.setup>): Promise<void> {
    await user.click(await screen.findByRole('button', { name: 'オーダーを作る' }));
    await waitFor(() => expect(screen.getByRole('button', { name: /オーダーを生成/ })).toBeEnabled());
    const all = screen.queryByRole('button', { name: '全員を選択' });
    if (all) await user.click(all);
    await user.click(screen.getByRole('button', { name: /オーダーを生成/ }));
    await screen.findByRole('heading', { name: 'オーダー結果' }, { timeout: 10_000 });
  }

  it('保存に失敗したら成功と表示せず、やり直しても続けて押しても履歴は 1 件', async () => {
    await seed();
    const user = userEvent.setup();
    renderApp();
    await generate(user);
    failWrites();
    await user.click(screen.getByRole('button', { name: '下書きを保存' }));
    await screen.findByText(/保存に失敗しました/);
    expect(screen.queryByText('履歴に保存しました')).not.toBeInTheDocument();
    vi.restoreAllMocks();
    window.scrollTo = vi.fn() as never;
    const save = screen.getByRole('button', { name: '下書きを保存' });
    fireEvent.click(save);
    fireEvent.click(save);
    await screen.findByText('履歴に保存しました');
    expect((await stored()).orders).toHaveLength(1);
  }, 30_000);

  it('保存に失敗したオーダーは「未保存の変更」から再試行でき、作業中のオーダーも保存済みになる', async () => {
    await seed();
    const user = userEvent.setup();
    renderApp();
    await generate(user);
    failWrites();
    await user.click(screen.getByRole('button', { name: '下書きを保存' }));
    const list = await screen.findByTestId('unsaved-changes');
    vi.restoreAllMocks();
    window.scrollTo = vi.fn() as never;
    await user.click(within(list).getByRole('button', { name: /再試行/ }));
    await waitFor(() => expect(screen.queryByTestId('unsaved-changes')).not.toBeInTheDocument());
    // 結び付いているので、もう一度保存しても 2 件目を作らず、競合もしない。
    await user.click(screen.getByRole('button', { name: '下書きを保存' }));
    await screen.findByText('履歴に保存しました');
    expect((await stored()).orders).toHaveLength(1);
  }, 30_000);

  it('保存に失敗したオーダーを残して作った次のオーダーは、別のオーダーとして保存する', async () => {
    await seed();
    const user = userEvent.setup();
    renderApp();
    await generate(user);
    failWrites();
    await user.click(screen.getByRole('button', { name: '下書きを保存' }));
    await screen.findByTestId('unsaved-changes');
    vi.restoreAllMocks();
    window.scrollTo = vi.fn() as never;
    await openScreen(user, 'ホーム');
    await user.click(await screen.findByRole('button', { name: 'オーダーを作る' }));
    await waitFor(() => expect(screen.getByRole('button', { name: /オーダーを生成/ })).toBeEnabled());
    const all = screen.queryByRole('button', { name: '全員を選択' });
    if (all) await user.click(all);
    await user.click(screen.getByRole('button', { name: /オーダーを生成/ }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: /破棄/ }));
    await screen.findByRole('heading', { name: 'オーダー結果' }, { timeout: 10_000 });
    await user.click(screen.getByRole('button', { name: '下書きを保存' }));
    await screen.findByText('履歴に保存しました');
    await user.click(within(screen.getByTestId('unsaved-changes')).getByRole('button', { name: /再試行/ }));
    await waitFor(async () => expect((await stored()).orders).toHaveLength(2));
  }, 30_000);

  it('名簿の保存に失敗した当日メンバーは条件に加えず、「未保存の変更」を取り消せる', async () => {
    await seed();
    const user = userEvent.setup();
    renderApp();
    await user.click(await screen.findByRole('button', { name: 'オーダーを作る' }));
    failWrites();
    await user.click(await screen.findByRole('button', { name: '次回から参加するメンバーを追加' }));
    const sheet = await screen.findByRole('dialog', { name: '次回から参加するメンバーを追加' });
    await user.type(within(sheet).getByLabelText(/^名前/), '新人');
    await user.click(within(sheet).getByRole('button', { name: 'メンバーに追加' }));
    const list = await screen.findByTestId('unsaved-changes');
    expect(within(list).getByText('メンバー「新人」の追加')).toBeInTheDocument();
    expect(screen.queryByRole('checkbox', { name: /新人/ })).not.toBeInTheDocument();
    await user.click(within(list).getByRole('button', { name: /取り消す/ }));
    expect(screen.queryByTestId('unsaved-changes')).not.toBeInTheDocument();
    vi.restoreAllMocks();
    expect((await stored()).players).toHaveLength(8);
  }, 30_000);

  it('書き出しは保存先の内容だけで、未保存の変更が含まれないことを知らせる', async () => {
    await seed();
    const user = userEvent.setup();
    URL.createObjectURL = vi.fn(() => 'blob:x');
    URL.revokeObjectURL = vi.fn();
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    renderApp();
    await screen.findByRole('button', { name: 'オーダーを作る' });
    await openScreen(user, '設定 / バックアップ');
    failWrites();
    await user.click(await screen.findByRole('button', { name: '既定値に戻す' }).catch(() => screen.getAllByRole('button', { name: '既定値に戻す' })[0]));
    await screen.findByTestId('unsaved-changes');
    await user.click(screen.getByRole('button', { name: 'JSON エクスポート' }));
    await screen.findByText(/未保存の変更 1 件は含まれていません/);
  }, 30_000);

  it('別のタブが確定した版を上書きせず、画面の内容は新しいオーダーとして保存できる', async () => {
    await seed();
    const user = userEvent.setup();
    renderApp();
    await generate(user);
    await user.click(screen.getByRole('button', { name: '下書きを保存' }));
    await screen.findByText('履歴に保存しました');
    const [order] = (await stored()).orders;
    await new Repository(await openBackend()).saveOrder({ ...order, title: '別のタブの保存', updatedAt: order.updatedAt + 1 });

    await user.click(screen.getByRole('button', { name: '下書きを保存' }));
    await screen.findByText(/別のタブで保存または確定されています/);
    expect((await stored()).orders.map((entry) => entry.title)).toEqual(['別のタブの保存']);
    await user.click(screen.getByRole('button', { name: '下書きを保存' }));
    await waitFor(async () => expect((await stored()).orders).toHaveLength(2));
  }, 30_000);
});
