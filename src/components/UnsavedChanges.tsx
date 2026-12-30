import { useState } from 'react';
import { useAppStore, type UnsavedChange } from '../state/appStore';
import { useToast } from './ui';

/** 保存できなかった変更の一覧 (docs/UNSAVED_CHANGES.md §3.4)。どの画面でも上部に出す。`onSwitch`: チームの切り替えの再試行 (作業を失うなら確かめる)。 */
export function UnsavedChanges({ onSwitch }: { onSwitch: (teamId: string) => void }): React.JSX.Element | null {
  const { unsaved, switching } = useAppStore();
  const toast = useToast();
  const [retrying, setRetrying] = useState(false);
  const busy = retrying || switching !== null;
  if (unsaved.length === 0) return null;
  const retry = async (change: UnsavedChange): Promise<void> => {
    if (change.switchesTo) return onSwitch(change.switchesTo);
    setRetrying(true);
    try {
      // 失敗と拒否の理由は、ストアが知らせる。
      if (await change.retry()) toast.show(`${change.label}を保存しました`, 'ok');
    } finally {
      setRetrying(false);
    }
  };
  return (
    <section className="notice warn unsaved-changes" aria-labelledby="unsaved-title" data-testid="unsaved-changes">
      <strong className="small-text" id="unsaved-title">
        未保存の変更 {unsaved.length} 件
      </strong>
      <p className="tiny" style={{ margin: 0 }}>
        保存に失敗した変更です。JSON の書き出しには含まれず、このタブを閉じると失われます。
      </p>
      <ul>
        {unsaved.map((change) => (
          <li key={change.key} className="row between">
            <span className="small-text">{change.label}</span>
            <span className="row">
              <button type="button" className="btn small" disabled={busy} aria-label={`${change.label}を再試行`} onClick={() => void retry(change)}>
                再試行
              </button>
              <button type="button" className="btn small ghost" disabled={busy} aria-label={`${change.label}を取り消す`} onClick={change.discard}>
                取り消す
              </button>
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
