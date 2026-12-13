import { useEffect, useState } from 'react';
import { Icon } from '../../components/icons';
import { ARRANGE_APP_URL } from './config';

/** How long the app may take before the page offers a reload and the standalone app. */
export const SLOW_LOAD_MS = 12_000;

/**
 * アレンジ練習: 01 Arrangement Support's published app, embedded as it is (CHECKOUT / SETUP /
 * TRAINING / SIMULATION, its settings, learning history, glossary, sources and version history).
 * Loaded when this screen is first opened, then kept (hidden) while other screens are shown, so
 * what was typed on CHECKOUT / SETUP stays. 01 Arrangement Support keeps its own data, service
 * worker and update notice (its own scope), and saves a TRAINING / SIMULATION in progress
 * (docs/ARRANGE_INTEGRATION.md §2).
 */
export default function ArrangePage({ hidden = false }: { hidden?: boolean }): React.JSX.Element {
  const [attempt, setAttempt] = useState(0);
  const [loaded, setLoaded] = useState(false);
  // Loaded, but not the app (an error page in its place, e.g. a missing deployment).
  const [broken, setBroken] = useState(false);
  const [slow, setSlow] = useState(false);
  const [offline, setOffline] = useState(() => typeof navigator !== 'undefined' && navigator.onLine === false);

  useEffect(() => {
    setLoaded(false);
    setBroken(false);
    setSlow(false);
    const timer = window.setTimeout(() => setSlow(true), SLOW_LOAD_MS);
    return () => window.clearTimeout(timer);
  }, [attempt]);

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
    <section className="arrange-page" aria-label="アレンジ練習" hidden={hidden}>
      <div className="arrange-toolbar small-text">
        <span className="grow muted">01 Arrangement Support (公開版)</span>
        <button type="button" className="btn small ghost" onClick={() => setAttempt((n) => n + 1)}>
          <Icon name="refresh" size={16} /> 再読み込み
        </button>
        <a className="btn small ghost" href={ARRANGE_APP_URL} target="_blank" rel="noopener noreferrer">
          単体アプリで開く <Icon name="external" size={16} />
        </a>
      </div>
      {broken ? (
        <div className="notice warn arrange-notice" role="alert" data-testid="arrange-load-error">
          <Icon name="alert" size={18} />
          <span className="grow small-text">01 Arrangement Support を読み込めませんでした。再読み込みするか、単体アプリで開いてください。</span>
          <button type="button" className="btn small" onClick={() => setAttempt((n) => n + 1)}>
            再読み込み
          </button>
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
          <button type="button" className="btn small" onClick={() => setAttempt((n) => n + 1)}>
            再読み込み
          </button>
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
          onLoad={(event) => {
            setLoaded(true);
            // Same origin in production (both apps on the same GitHub Pages host): an error page
            // has no app root. Another origin cannot be looked into, and is taken as loaded.
            let doc: Document | null = null;
            try {
              doc = event.currentTarget.contentDocument;
            } catch {
              doc = null;
            }
            setBroken(doc !== null && doc.getElementById('root') === null);
          }}
          data-testid="arrange-frame"
        />
      </div>
    </section>
  );
}
