import { afterEach, describe, expect, it } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';
import { useState } from 'react';
import type { Page } from '../../navigation';
import { useArrangeHistory } from './useArrangeHistory';

afterEach(cleanup);

/** jsdom fires popstate after history.back() asynchronously. */
const back = async (): Promise<void> => {
  await act(async () => {
    window.history.back();
    await new Promise((resolve) => setTimeout(resolve, 30));
  });
};

function useShell() {
  const [page, setPage] = useState<Page>('more');
  useArrangeHistory(page, setPage);
  return { page, setPage };
}

describe('アレンジ練習 and the back button', () => {
  it('back returns to the screen it was opened from', async () => {
    window.history.replaceState(null, '');
    const { result } = renderHook(useShell);
    const length = window.history.length;
    act(() => result.current.setPage('arrange'));
    expect(window.history.length).toBe(length + 1);
    await back();
    expect(result.current.page).toBe('more');
  });

  it('left by the app’s own buttons, a later back skips the leftover entry', async () => {
    window.history.replaceState(null, '');
    const { result } = renderHook(useShell);
    act(() => result.current.setPage('arrange'));
    act(() => result.current.setPage('home'));
    await back(); // to the entry before the practice: nothing to do
    expect(result.current.page).toBe('home');
    // Forward lands on the leftover entry: it is skipped, the practice does not reopen.
    await act(async () => {
      window.history.forward();
      await new Promise((resolve) => setTimeout(resolve, 60));
    });
    expect(result.current.page).toBe('home');
    expect((window.history.state as Record<string, unknown> | null)?.leagueOrderArrange).toBeUndefined();
  });
});
