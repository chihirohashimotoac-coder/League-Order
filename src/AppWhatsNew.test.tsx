import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { IDBFactory } from 'fake-indexeddb';
import 'fake-indexeddb/auto';
import '@testing-library/jest-dom/vitest';
import { resetBackendCache } from './storage/db';
import { renderApp, seed } from './test/appHarness';
import { releaseNotes } from './data/changelog';
import { resetWhatsNewForTest, WHATS_NEW_STORAGE_KEY } from './components/whatsNew';
import { Sheet } from './components/ui';

// 旧版のまま新しい版が待機している状態を、テストから起こせるようにする。
const pwa = vi.hoisted(() => ({ announce: null as ((apply: () => void) => void) | null }));
vi.mock('./pwa', () => ({
  onUpdateAvailable: (listener: (apply: () => void) => void) => {
    pwa.announce = listener;
    return () => {
      pwa.announce = null;
    };
  },
  initServiceWorker: () => undefined,
}));

/** 更新後の初回の「今回のアップデート」: 前に確認した版より新しい利用者向け項目を 1 回だけ案内する。 */

afterEach(cleanup);

beforeEach(() => {
  window.scrollTo = vi.fn() as never;
  globalThis.indexedDB = new IDBFactory();
  resetBackendCache();
  resetWhatsNewForTest();
  // 共通の setup は確認済みにしている。ここでは記録のない端末 (更新直後・初めての端末) から始める。
  window.localStorage.removeItem(WHATS_NEW_STORAGE_KEY);
});

const dialog = (): Promise<HTMLElement> => screen.findByRole('dialog', { name: '今回のアップデート' });

/** 再読み込み: 画面を作り直し、起動中の記録も消す (保存された記録だけが残る)。 */
function reload(): void {
  cleanup();
  resetBackendCache();
  resetWhatsNewForTest();
  renderApp();
}

describe('今回のアップデート', () => {
  it('the running version has user-facing notes (the history and the notice share the data)', () => {
    expect(releaseNotes(__APP_VERSION__).length).toBeGreaterThan(0);
  });

  it('opens once for a registered user, shows the version and its notes, and stays closed after a reload', async () => {
    const user = userEvent.setup();
    await seed();
    renderApp();
    const sheet = await dialog();
    expect(within(sheet).getByTestId('whats-new-version')).toHaveTextContent(`v${__APP_VERSION__}`);
    for (const entry of releaseNotes(__APP_VERSION__)) {
      expect(sheet.querySelector(`[data-entry="${entry.id}"]`)).toBeTruthy();
    }
    // 他の版の項目は出さない。
    expect(sheet.querySelectorAll('[data-version]').length).toBe(releaseNotes(__APP_VERSION__).length);
    // フォーカスは表示の後の effect で移るので、表示された直後には移っていないことがある。
    await waitFor(() => expect(sheet).toHaveFocus());

    await user.click(within(sheet).getAllByRole('button', { name: '閉じる' }).at(-1)!);
    expect(screen.queryByRole('dialog', { name: '今回のアップデート' })).toBeNull();
    expect(window.localStorage.getItem(WHATS_NEW_STORAGE_KEY)).toBe(__APP_VERSION__);

    reload();
    await screen.findByRole('navigation', { name: 'メインナビゲーション' });
    expect(screen.queryByRole('dialog', { name: '今回のアップデート' })).toBeNull();
  });

  it('closes with Escape and records the version', async () => {
    const user = userEvent.setup();
    await seed();
    renderApp();
    const sheet = await dialog();
    // Escape を受け取る処理は、フォーカスの移動と同じ effect で登録される。
    await waitFor(() => expect(sheet).toHaveFocus());
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog', { name: '今回のアップデート' })).toBeNull();
    expect(window.localStorage.getItem(WHATS_NEW_STORAGE_KEY)).toBe(__APP_VERSION__);
  });

  it('「更新履歴を見る」 closes the notice first and opens the existing history', async () => {
    const user = userEvent.setup();
    await seed();
    renderApp();
    await user.click(within(await dialog()).getByRole('button', { name: '更新履歴を見る' }));
    expect(screen.queryByRole('dialog', { name: '今回のアップデート' })).toBeNull();
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    expect(screen.getByRole('dialog', { name: '更新履歴' })).toBeInTheDocument();
    expect(window.localStorage.getItem(WHATS_NEW_STORAGE_KEY)).toBe(__APP_VERSION__);

    // 履歴を閉じても、案内は戻ってこない。
    await user.click(within(screen.getByRole('dialog', { name: '更新履歴' })).getByRole('button', { name: '閉じる' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('does not open for a version already seen, nor after rolling back from a newer one', async () => {
    await seed();
    window.localStorage.setItem(WHATS_NEW_STORAGE_KEY, '99.0.0');
    renderApp();
    await screen.findByRole('navigation', { name: 'メインナビゲーション' });
    expect(screen.queryByRole('dialog', { name: '今回のアップデート' })).toBeNull();
  });

  it('opens after an update from an older recorded version, with the notes of the versions skipped in between', async () => {
    await seed();
    window.localStorage.setItem(WHATS_NEW_STORAGE_KEY, '1.20.0');
    renderApp();
    const sheet = await dialog();
    expect(sheet.querySelector('[data-entry="pr-97"]')).toBeTruthy();
    expect(sheet.querySelector('[data-entry="pr-95"]')).toBeTruthy(); // 飛ばした 1.21.0
    expect(sheet.querySelector('[data-entry="pr-90"]')).toBeNull(); // 確認済みの 1.20.0
  });

  it('waits on the first-run welcome screen and opens once the user is in the app', async () => {
    const user = userEvent.setup();
    renderApp(); // チームも観戦の選択もない、はじめての端末
    await user.click(await screen.findByRole('button', { name: 'サンプルで試す' }));
    // サンプルの保存と画面の切り替えのあとに開くので、負荷が高いと既定の 1 秒を超えることがある。
    expect(await screen.findByRole('dialog', { name: '今回のアップデート' }, { timeout: 4000 })).toBeInTheDocument();
  });

  it('still works when storage cannot be written, without reopening during the same run', async () => {
    const user = userEvent.setup();
    await seed();
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError');
    });
    try {
      renderApp();
      await user.click(within(await dialog()).getAllByRole('button', { name: '閉じる' }).at(-1)!);
      expect(screen.queryByRole('dialog', { name: '今回のアップデート' })).toBeNull();
      // 同じ起動中に画面を作り直しても開かない。
      cleanup();
      resetBackendCache();
      renderApp();
      await screen.findByRole('navigation', { name: 'メインナビゲーション' });
      expect(screen.queryByRole('dialog', { name: '今回のアップデート' })).toBeNull();
    } finally {
      setItem.mockRestore();
    }
  });

  it('PWA: a waiting new build only shows the existing update notice; the notice for it comes after the update starts the new build', async () => {
    const user = userEvent.setup();
    await seed();
    // この端末は起動中の版を確認済み (旧版で更新を検知した段階)。
    window.localStorage.setItem(WHATS_NEW_STORAGE_KEY, __APP_VERSION__);
    renderApp();
    await screen.findByRole('navigation', { name: 'メインナビゲーション' });
    const apply = vi.fn();
    act(() => pwa.announce?.(apply));
    expect(await screen.findByText('新しいバージョンがあります。')).toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: '今回のアップデート' })).toBeNull();
    // 「更新」は既存の手順 (service worker の更新) を呼ぶだけで、案内は開かない。
    await user.click(screen.getByRole('button', { name: '更新' }));
    expect(apply).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog', { name: '今回のアップデート' })).toBeNull();

    // 新しい版が起動した段階 (確認済みの記録はそれより古い版) で、初めて案内する。
    window.localStorage.setItem(WHATS_NEW_STORAGE_KEY, '1.13.0');
    reload();
    expect(await dialog()).toBeInTheDocument();
  });

  it('steps aside while another screen’s dialog is open (a linked team detail, the first-run format editor) and comes back after it closes', async () => {
    await seed();
    renderApp();
    await dialog();
    // 案内の表示後に、別の画面のシートが開く (リンク先の詳細が遅れて開く場合など)。
    const other = render(
      <Sheet title="チーム詳細" onClose={() => undefined}>
        <p>詳細</p>
      </Sheet>,
    );
    expect(screen.queryByRole('dialog', { name: '今回のアップデート' })).toBeNull();
    expect(screen.getByRole('dialog', { name: 'チーム詳細' })).toHaveFocus();
    // まだ確認していないので記録しない。
    expect(window.localStorage.getItem(WHATS_NEW_STORAGE_KEY)).toBeNull();
    other.unmount();
    expect(await dialog()).toBeInTheDocument();
  });

  it('waits when another dialog is already open at launch', async () => {
    await seed();
    const other = render(
      <Sheet title="フォーマットを編集" onClose={() => undefined}>
        <p>編集</p>
      </Sheet>,
    );
    renderApp();
    await screen.findByRole('navigation', { name: 'メインナビゲーション' });
    expect(screen.queryByRole('dialog', { name: '今回のアップデート' })).toBeNull();
    other.unmount();
    expect(await dialog()).toBeInTheDocument();
  });

  it('stepping aside never takes focus from the dialog that opened over it, even when its opener is still on the page', async () => {
    await seed();
    const opener = document.createElement('button');
    opener.textContent = '開き元';
    document.body.appendChild(opener);
    opener.focus();
    try {
      renderApp();
      await dialog();
      const other = render(
        <Sheet title="チーム詳細" onClose={() => undefined}>
          <button type="button">詳細の操作</button>
        </Sheet>,
      );
      expect(screen.queryByRole('dialog', { name: '今回のアップデート' })).toBeNull();
      expect(screen.getByRole('dialog', { name: 'チーム詳細' })).toHaveFocus();
      other.unmount();
      expect(await dialog()).toHaveFocus();
    } finally {
      opener.remove();
    }
  });
});

