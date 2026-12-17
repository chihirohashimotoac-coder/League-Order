import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { IDBFactory } from 'fake-indexeddb';
import 'fake-indexeddb/auto';
import '@testing-library/jest-dom/vitest';
import { resetBackendCache } from '../storage/db';
import { renderApp, seed, openScreen } from '../test/appHarness';
import { resetWhatsNewForTest, WHATS_NEW_STORAGE_KEY } from '../components/whatsNew';
import { resetHomeSignature } from './HomePage';

vi.mock('../pwa', () => ({ onUpdateAvailable: () => () => undefined, initServiceWorker: () => undefined }));

/**
 * HOME のシグネチャー (オキ・ライン) は、起動して最初に HOME が見える状態になったときに 1 回だけ流れる。
 * 「今回のアップデート」などのシートの下・画面が非表示の間は流さず (使い切らない)、閉じてから流す。
 * 画面の行き来・HOME の出し直しでは流れない (data-signature が付かない)。
 */

afterEach(cleanup);

beforeEach(() => {
  window.scrollTo = vi.fn() as never;
  globalThis.indexedDB = new IDBFactory();
  resetBackendCache();
  resetHomeSignature();
});

const lead = (): Element | null => document.querySelector('.home-lead');
const nav = (): HTMLElement => screen.getByRole('navigation', { name: 'メインナビゲーション' });
const visibility = (state: DocumentVisibilityState): void => {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
  document.dispatchEvent(new Event('visibilitychange'));
};

describe('HOME signature', () => {
  afterEach(() => visibility('visible'));

  it('plays on the first HOME of the session only', async () => {
    await seed();
    const user = userEvent.setup();
    const first = renderApp();
    await screen.findByRole('heading', { name: 'チームA', level: 1 });
    await waitFor(() => expect(lead()).toHaveAttribute('data-signature', 'play'));

    // 別の画面から戻っても流さない。
    await openScreen(user, '分析');
    await user.click(within(nav()).getByRole('button', { name: 'ホーム' }));
    expect(lead()).not.toHaveAttribute('data-signature');

    // HOME を出し直しても (同じ起動のうちは) 流さない。
    first.unmount();
    renderApp();
    await screen.findByRole('heading', { name: 'チームA', level: 1 });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(lead()).not.toHaveAttribute('data-signature');
  });

  it('waits under the update notice, and plays once it is closed', async () => {
    resetWhatsNewForTest();
    window.localStorage.removeItem(WHATS_NEW_STORAGE_KEY);
    await seed();
    const user = userEvent.setup();
    renderApp();
    const notice = await screen.findByRole('dialog', { name: '今回のアップデート' });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(lead()).toHaveAttribute('data-signature', 'wait');
    await user.click(within(notice).getAllByRole('button', { name: '閉じる' })[0]);
    await waitFor(() => expect(lead()).toHaveAttribute('data-signature', 'play'));
  });

  it('waits while the page is hidden (a PWA launched in the background), and plays when shown', async () => {
    visibility('hidden');
    await seed();
    renderApp();
    await screen.findByRole('heading', { name: 'チームA', level: 1 });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(lead()).toHaveAttribute('data-signature', 'wait');
    visibility('visible');
    await waitFor(() => expect(lead()).toHaveAttribute('data-signature', 'play'));
  });
});
