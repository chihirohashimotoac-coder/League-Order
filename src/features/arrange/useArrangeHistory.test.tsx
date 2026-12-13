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
  const leave = useArrangeHistory(page, setPage);
  return { page, setPage, leave };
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
    act(() => result.current.setPage('home'));
    act(() => result.current.setPage('arrange'));
    act(() => result.current.setPage('more'));
    // The entry left behind is now the menu's: no mark to skip it by.
    expect((window.history.state as Record<string, unknown> | null)?.leagueOrderArrange).toBeUndefined();
    await back(); // to the entry before the practice: nothing to do
    expect(result.current.page).toBe('more');
    // Forward lands on the leftover entry: it is skipped, the practice does not reopen.
    await act(async () => {
      window.history.forward();
      await new Promise((resolve) => setTimeout(resolve, 60));
    });
    expect(result.current.page).toBe('more');
    expect((window.history.state as Record<string, unknown> | null)?.leagueOrderArrange).toBeUndefined();
  });

  it('the header’s back leaves like the browser’s back, the 観戦 link included', async () => {
    window.history.replaceState(null, '', '#/watch?l=lg_a_1&t=t_a_1&c=0_ls1');
    const { result } = renderHook(useShell);
    act(() => result.current.setPage('watch'));
    act(() => result.current.setPage('arrange'));
    window.history.replaceState(window.history.state, '', window.location.pathname); // App clears the link
    await act(async () => {
      result.current.leave();
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
    expect(result.current.page).toBe('watch');
    expect(window.location.hash).toContain('c=0_ls1');
  });

  it('when the embedded app added its own entries, the header’s back goes straight back and restores the link', () => {
    window.history.replaceState(null, '', '#/watch?l=lg_a_1&t=t_a_1&c=0_ls1');
    const { result } = renderHook(useShell);
    act(() => result.current.setPage('watch'));
    act(() => result.current.setPage('arrange'));
    window.history.pushState(window.history.state, '', window.location.pathname); // an older 01 Arrangement Support
    act(() => result.current.leave());
    expect(result.current.page).toBe('watch');
    expect(window.location.hash).toContain('c=0_ls1');
    window.history.replaceState(null, '', window.location.pathname);
  });
});
