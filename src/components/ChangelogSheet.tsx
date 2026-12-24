import { CHANGELOG, type ChangelogEntry } from '../data/changelog';
import { Sheet } from './ui';

/** One change: heading, date, version / PR number badges and the user-facing items. */
function ChangelogEntryView({ entry }: { entry: ChangelogEntry }): React.JSX.Element {
  return (
    <article data-entry={entry.id} style={{ marginBottom: 24 }}>
      <div className="row between" style={{ marginBottom: 4 }}>
        <h3 className="small-text" style={{ fontWeight: 600, margin: 0 }}>
          {entry.title}
        </h3>
        <span className="tiny muted" style={{ whiteSpace: 'nowrap', flexShrink: 0 }}>
          {entry.date}
        </span>
      </div>
      <div className="row" style={{ gap: 6, marginBottom: 6, flexWrap: 'wrap' }}>
        <span className="badge" data-version={entry.version}>
          v{entry.version}
        </span>
        <span className="badge" data-pr={entry.prs.join(',')}>
          PR {entry.prs.map((pr) => `#${pr}`).join('・')}
        </span>
        {entry.internal ? <span className="badge">内部改善</span> : null}
      </div>
      <ul style={{ margin: 0, paddingLeft: 20 }}>
        {entry.items.map((item) => (
          <li key={item} className="small-text" style={{ marginBottom: 4 }}>
            {item}
          </li>
        ))}
      </ul>
    </article>
  );
}

/** Bottom sheet listing the update history, one entry per change. Works offline: the data is bundled. */
export function ChangelogSheet({ onClose }: { onClose: () => void }): React.JSX.Element {
  return (
    <Sheet title="更新履歴" onClose={onClose}>
      {/* The list is long enough to scroll; a focusable region lets keyboard users scroll it. */}
      <div
        role="region"
        aria-label="更新履歴の一覧"
        tabIndex={0}
        style={{ paddingBottom: 'env(safe-area-inset-bottom, 0px)' }}
      >
        {CHANGELOG.map((entry) => (
          <ChangelogEntryView key={entry.id} entry={entry} />
        ))}
      </div>
    </Sheet>
  );
}

/**
 * 更新後の初回に出す「今回のアップデート」。前に確認した版より新しい利用者向け項目 (更新履歴と同じデータ) を表示する。
 * 閉じる操作 (×・Escape・背景・「閉じる」) はすべて `onClose`、「更新履歴を見る」は `onShowHistory`。
 */
export function WhatsNewSheet({
  version,
  entries,
  onClose,
  onShowHistory,
}: {
  version: string;
  entries: readonly ChangelogEntry[];
  onClose: () => void;
  onShowHistory: () => void;
}): React.JSX.Element {
  return (
    <Sheet
      title="今回のアップデート"
      onClose={onClose}
      variant="modal"
      yieldToOthers
      footer={
        <>
          <button type="button" className="btn grow" onClick={onClose}>
            閉じる
          </button>
          <button type="button" className="btn primary grow" onClick={onShowHistory}>
            更新履歴を見る
          </button>
        </>
      }
    >
      <p className="small-text" style={{ marginTop: 0 }} data-testid="whats-new-version">
        League Order を v{version} に更新しました。主な変更点です。
      </p>
      <div role="region" aria-label="今回のアップデートの内容" tabIndex={0}>
        {entries.map((entry) => (
          <ChangelogEntryView key={entry.id} entry={entry} />
        ))}
      </div>
    </Sheet>
  );
}
