import { useEffect, useRef, useState } from 'react';
import { Icon } from '../../components/icons';
import { ARRANGE_APP_URL, ARRANGE_ORIGIN } from './config';

/** How long the app may take before the page offers a reload and the standalone app. */
export const SLOW_LOAD_MS = 12_000;

/** 01 Arrangement Support's dark background, until its own page is read (or when it cannot be). */
const DEFAULT_COLORS = { background: '#15181b', color: '#e7e9ec' };

/**
 * アレンジ練習: 01 Arrangement Support's published app, over the whole screen as it is when used
 * on its own (CHECKOUT / SETUP / TRAINING / SIMULATION, its settings, menu and history). League
 * Order adds one small "back" button above it, in the app's own colours, and nothing else: its
 * header, tab bar and decorations are hidden meanwhile (App).
 *
 * Loaded when first opened, then kept (hidden) while other screens are shown — outside every
 * League Order shell, so it is never loaded again — so what was typed stays and a TRAINING /
 * SIMULATION in progress simply waits; 01 Arrangement Support saves it itself. It keeps its own
 * data, service worker and update notice (docs/ARRANGE_INTEGRATION.md §2).
 */
export default function ArrangePage({ hidden = false, onLeave }: { hidden?: boolean; onLeave: () => void }): React.JSX.Element {
  const [attempt, setAttempt] = useState(0);
  const [loaded, setLoaded] = useState(false);
  // Loaded, but the app did not start (an error page in its place, or its scripts failed).
  const [broken, setBroken] = useState(false);
  const startWatch = useRef<number | undefined>(undefined);
  const [slow, setSlow] = useState(false);
  const [offline, setOffline] = useState(() => typeof navigator !== 'undefined' && navigator.onLine === false);
  const [colors, setColors] = useState(DEFAULT_COLORS);
  const themeWatch = useRef<MutationObserver | null>(null);

  useEffect(() => {
    setLoaded(false);
    setBroken(false);
    setSlow(false);
    const timer = window.setTimeout(() => setSlow(true), SLOW_LOAD_MS);
    return () => {
      window.clearTimeout(timer);
      window.clearInterval(startWatch.current);
      themeWatch.current?.disconnect();
    };
  }, [attempt]);

  // The browser's bar (Android, installed app) takes 01 Arrangement Support's colour while shown.
  useEffect(() => {
    const meta = document.querySelector('meta[name="theme-color"]');
    if (hidden || !meta) return;
    const before = meta.getAttribute('content');
    meta.setAttribute('content', colors.background);
    return () => {
      if (before !== null) meta.setAttribute('content', before);
    };
  }, [hidden, colors.background]);

  /**
   * The frame loaded: in production both apps are on the same origin, so League Order waits for
   * 01 Arrangement Support's root to fill (the app started). No root, an unreadable page (the
   * browser's own error page) or a root still empty after `SLOW_LOAD_MS` is a failure. Another
   * origin (a custom build setting) cannot be looked into and is taken as loaded.
   */
  const onFrameLoad = (frame: HTMLIFrameElement): void => {
    window.clearInterval(startWatch.current);
    let doc: Document | null = null;
    try {
      doc = frame.contentDocument;
    } catch {
      doc = null;
    }
    const fail = (): void => {
      setLoaded(true);
      setBroken(true);
    };
    if (doc === null) {
      if (ARRANGE_ORIGIN === window.location.origin) fail();
      else setLoaded(true);
      return;
    }
    const root = doc.getElementById('root');
    if (root === null) return fail();
    // The back button's strip follows the app's theme (dark / light), switched inside it too.
    const page = doc;
    const readColors = (): void => {
      const view = page.defaultView;
      if (!view || !page.body) return;
      const background = view.getComputedStyle(page.documentElement).backgroundColor;
      const color = view.getComputedStyle(page.body).color;
      if (!background || background === 'rgba(0, 0, 0, 0)') return;
      const next = { background, color: color || DEFAULT_COLORS.color };
      setColors((prev) => (prev.background === next.background && prev.color === next.color ? prev : next));
    };
    readColors();
    // The app fades its colours on a theme switch: read them again once that has finished.
    page.body?.addEventListener('transitionend', readColors);
    themeWatch.current?.disconnect();
    themeWatch.current = new MutationObserver(readColors);
    themeWatch.current.observe(doc.documentElement, { attributes: true, attributeFilter: ['data-theme', 'style', 'class'] });
    const loadedAt = Date.now();
    const check = (): void => {
      if (root.childElementCount > 0) {
        window.clearInterval(startWatch.current);
        setLoaded(true);
      } else if (Date.now() - loadedAt >= SLOW_LOAD_MS) {
        window.clearInterval(startWatch.current);
        fail();
      }
    };
    check();
    if (root.childElementCount === 0) startWatch.current = window.setInterval(check, 200);
  };

  useEffect(() => {
    const update = (): void => setOffline(navigator.onLine === false);
    window.addEventListener('online', update);
    window.addEventListener('offline', update);
    return () => {
      window.removeEventListener('online', update);
      window.removeEventListener('offline', update);
    };
  }, []);

  return (
    <section
      className="arrange-page"
      aria-label="アレンジ練習"
      hidden={hidden}
      style={{ '--arrange-bg': colors.background, '--arrange-fg': colors.color } as React.CSSProperties}
      data-testid="arrange-page"
    >
      <div className="arrange-bar">
        <button type="button" className="arrange-back" onClick={onLeave} data-testid="arrange-back">
          <span aria-hidden="true">◂</span> League Orderに戻る
        </button>
      </div>
      {broken ? (
        <div className="notice warn arrange-notice" role="alert" data-testid="arrange-load-error">
          <Icon name="alert" size={18} />
          <span className="grow small-text">01 Arrangement Support を読み込めませんでした。再読み込みするか、単体アプリで開いてください。</span>
          <ArrangeActions onReload={() => setAttempt((n) => n + 1)} />
        </div>
      ) : null}
      {!loaded && (slow || offline) ? (
        <div className="notice warn arrange-notice" role="status" data-testid="arrange-load-help">
          <Icon name="alert" size={18} />
          <span className="grow small-text">
            {offline
              ? 'オフラインです。この端末で 01 Arrangement Support を一度開いていれば、そのまま使えます。表示されない場合は、通信できる場所で再読み込みしてください。'
              : '読み込みに時間がかかっています。再読み込みするか、単体アプリで開いてください。'}
          </span>
          <ArrangeActions onReload={() => setAttempt((n) => n + 1)} />
        </div>
      ) : null}
      <div className="arrange-frame-wrap">
        {!loaded ? (
          <div className="loading arrange-loading" aria-hidden="true">
            <span className="spinner" />
          </div>
        ) : null}
        <iframe
          key={attempt}
          className="arrange-frame"
          title="01 Arrangement Support"
          src={ARRANGE_APP_URL}
          onLoad={(event) => onFrameLoad(event.currentTarget)}
          data-testid="arrange-frame"
        />
      </div>
    </section>
  );
}

/** Only when loading fails or is slow: reload, or the app on its own. */
function ArrangeActions({ onReload }: { onReload: () => void }): React.JSX.Element {
  return (
    <>
      <button type="button" className="btn small" onClick={onReload}>
        再読み込み
      </button>
      <a className="btn small ghost" href={ARRANGE_APP_URL} target="_blank" rel="noopener noreferrer">
        単体アプリで開く <Icon name="external" size={16} />
      </a>
    </>
  );
}
