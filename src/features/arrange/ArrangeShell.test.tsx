import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { IDBFactory } from 'fake-indexeddb';
import 'fake-indexeddb/auto';
import { App } from '../../App';
import { AppStoreProvider } from '../../state/appStore';
import { ToastProvider } from '../../components/ui';
import { openBackend, resetBackendCache } from '../../storage/db';
import { DEFAULT_SETTINGS, Repository } from '../../storage/repository';

vi.mock('../../pwa', () => ({ onUpdateAvailable: () => () => undefined, initServiceWorker: () => undefined }));

/**
 * アレンジ練習 is loaded once and kept: switching League Order's shells (watching without a team,
 * registering a team) never loads 01 Arrangement Support again, and while it is shown nothing of
 * League Order is but the back button.
 */

beforeEach(async () => {
  window.scrollTo = vi.fn() as never;
  globalThis.indexedDB = new IDBFactory();
  resetBackendCache();
  await new Repository(await openBackend()).replaceAll({
    teams: [],
    players: [],
    formats: [],
    pairs: [],
    orders: [],
    seasonCommits: [],
    settings: { ...DEFAULT_SETTINGS, watch: { kind: 'league', id: 'lg_test_1', title: 'テストリーグ' } },
  });
  resetBackendCache();
  window.history.replaceState(null, '', '/');
});
afterEach(cleanup);

const frame = (): HTMLIFrameElement => screen.getByTestId('arrange-frame');
const arrangeShown = (): boolean => !(frame().closest('section') as HTMLElement).hidden;

/** The browser's back button (League Order's own buttons are hidden while the practice is shown). */
/** A teamless app opens on 観戦 once its data is read; アレンジ練習 is opened from ホーム after that. */
async function openArrange(user: ReturnType<typeof userEvent.setup>): Promise<void> {
  await waitFor(() => expect(screen.getByRole('button', { name: /観戦/, current: 'page' })).toBeTruthy());
  await user.click(screen.getByRole('button', { name: /ホーム/ }));
  await user.click(await screen.findByTestId('viewer-arrange'));
}

async function browserBack(): Promise<void> {
  await act(async () => {
    window.history.back();
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
}

describe('アレンジ練習 beside every shell', () => {
  it('keeps the same iframe through registering a team and back', async () => {
    const user = userEvent.setup();
    render(
      <ToastProvider>
        <AppStoreProvider>
          <App />
        </AppStoreProvider>
      </ToastProvider>,
    );
    await openArrange(user);
    const first = await screen.findByTestId<HTMLIFrameElement>('arrange-frame', {}, { timeout: 5_000 });
    expect(arrangeShown()).toBe(true);

    await browserBack();
    await waitFor(() => expect(arrangeShown()).toBe(false));
    await user.click(screen.getAllByRole('button', { name: 'チームを登録' })[0]);
    await screen.findByRole('button', { name: '観戦に戻る' });
    // Registering is another shell: the practice stays loaded (hidden).
    expect(frame()).toBe(first);

    await user.click(screen.getByRole('button', { name: '観戦に戻る' }));
    await user.click(await screen.findByTestId('viewer-arrange'));
    await waitFor(() => expect(arrangeShown()).toBe(true));
    expect(frame()).toBe(first);
    expect(first.isConnected).toBe(true);
  });

  it('shows nothing of League Order but the back button, which returns to where it was opened', async () => {
    const user = userEvent.setup();
    const { container } = render(
      <ToastProvider>
        <AppStoreProvider>
          <App />
        </AppStoreProvider>
      </ToastProvider>,
    );
    await openArrange(user);
    await screen.findByTestId('arrange-frame', {}, { timeout: 5_000 });
    expect(arrangeShown()).toBe(true);
    // The shell (header, tab bar, breadcrumbs, menus, ハリマル) is hidden as a whole.
    expect(container.querySelector('.app')?.classList.contains('is-arrange')).toBe(true);
    const page = screen.getByTestId('arrange-page');
    expect([...page.querySelectorAll('button, a')].map((element) => element.textContent?.trim())).toEqual(['◂ League Orderに戻る']);

    await user.click(screen.getByTestId('arrange-back'));
    await waitFor(() => expect(arrangeShown()).toBe(false));
    expect(container.querySelector('.app')?.classList.contains('is-arrange')).toBe(false);
    expect(screen.getByTestId('viewer-arrange')).toBeTruthy();
  });
});
