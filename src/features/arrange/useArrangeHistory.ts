import { useCallback, useEffect, useRef } from 'react';
import type { Page } from '../../navigation';

const MARK = 'leagueOrderArrange';
const marked = (state: unknown): boolean => typeof state === 'object' && state !== null && (state as Record<string, unknown>)[MARK] === true;

/**
 * The browser / Android back button on アレンジ練習 (League Order itself keeps no history).
 *
 * Opening the screen adds one history entry. Back first walks 01 Arrangement Support's own
 * screens inside the iframe (they share the tab's history), then leaves to the screen it was
 * opened from. Left by League Order's own buttons instead, the entry stays behind as the new
 * screen's entry (its mark removed), so back never "re-opens" the practice; a marked entry
 * reached by back on another screen is skipped.
 *
 * Returns the screen the practice was opened from, for the header's back button.
 */
export function useArrangeHistory(page: Page, setPage: (page: Page) => void): () => Page {
  const current = useRef(page);
  const returnTo = useRef<Page>('home');
  current.current = page;

  useEffect(() => {
    if (page !== 'arrange') {
      returnTo.current = page;
      if (marked(window.history.state)) {
        const rest: Record<string, unknown> = { ...(window.history.state as Record<string, unknown>) };
        delete rest[MARK];
        window.history.replaceState(Object.keys(rest).length ? rest : null, '');
      }
      return;
    }
    if (!marked(window.history.state)) window.history.pushState({ ...(window.history.state ?? {}), [MARK]: true }, '');
  }, [page]);

  useEffect(() => {
    const onPop = (event: PopStateEvent): void => {
      const inArrange = marked(event.state);
      if (current.current === 'arrange' && !inArrange) setPage(returnTo.current);
      else if (current.current !== 'arrange' && inArrange) window.history.back();
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, [setPage]);

  return useCallback(() => returnTo.current, []);
}
