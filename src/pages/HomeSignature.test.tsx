import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { IDBFactory } from 'fake-indexeddb';
import 'fake-indexeddb/auto';
import '@testing-library/jest-dom/vitest';
import { resetBackendCache } from '../storage/db';
import { renderApp, seed, openScreen } from '../test/appHarness';

vi.mock('../pwa', () => ({ onUpdateAvailable: () => () => undefined, initServiceWorker: () => undefined }));

/**
 * HOME のシグネチャー (オキ・ライン) は、アプリを開いて最初の HOME で 1 回だけ流れる。
 * 画面の行き来・HOME の出し直しでは流れない (data-signature が付かない)。
 */

afterEach(cleanup);

beforeEach(() => {
  window.scrollTo = vi.fn() as never;
  globalThis.indexedDB = new IDBFactory();
  resetBackendCache();
});

const lead = (): Element | null => document.querySelector('.home-lead');
const nav = (): HTMLElement => screen.getByRole('navigation', { name: 'メインナビゲーション' });

describe('HOME signature', () => {
  it('plays on the first HOME of the session only', async () => {
    await seed();
    const user = userEvent.setup();
    const first = renderApp();
    await screen.findByRole('heading', { name: 'チームA', level: 1 });
    expect(lead()).toHaveAttribute('data-signature', 'play');

    // 別の画面から戻っても流さない。
    await openScreen(user, '分析');
    await user.click(within(nav()).getByRole('button', { name: 'ホーム' }));
    expect(lead()).not.toHaveAttribute('data-signature');

    // HOME を出し直しても (同じ起動のうちは) 流さない。
    first.unmount();
    renderApp();
    await screen.findByRole('heading', { name: 'チームA', level: 1 });
    expect(lead()).not.toHaveAttribute('data-signature');
  });
});
