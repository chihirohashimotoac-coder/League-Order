import { useState } from 'react';
import { Card, EmptyState, useToast } from '../components/ui';
import { Icon } from '../components/icons';
import { useAppStore } from '../state/appStore';
import type { Page } from '../navigation';
import { openStatsOf, pushWatchLink } from '../features/matches/watchLink';

/**
 * The screens a viewer without a team reaches from the bottom bar (the same five tabs as with a
 * team, in the same places). Watching and settings work as they are; what needs a team says so
 * once and offers the next step there — register a team, or try the sample — never a dead end.
 */

/** Registers a team (the start screen's flows) or loads the sample. */
export interface ViewerActions {
  onRegister: () => void;
  onNavigate: (page: Page) => void;
}

function SampleButton(): React.JSX.Element {
  const store = useAppStore();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  return (
    <button
      type="button"
      className="btn"
      disabled={busy}
      onClick={() => {
        setBusy(true);
        void store
          .loadSample()
          .then(() => toast.show('サンプルデータを読み込みました', 'ok'))
          // 失敗はストアが通知済み。
          .catch(() => undefined)
          .finally(() => setBusy(false));
      }}
    >
      <Icon name="spark" size={18} />
      サンプルで試す
    </button>
  );
}

/** ホーム: what is being watched, and what a team adds. */
export function ViewerHome({ onRegister, onNavigate }: ViewerActions): React.JSX.Element {
  const store = useAppStore();
  const watch = store.settings.watch;
  return (
    <div className="viewer-home" data-testid="viewer-home">
      <MyStatsCard hint />
      <Card kicker="STATS" title="選手の成績を見る">
        <p className="small-text" style={{ marginTop: 0 }}>
          {watch ? `${watch.title} の選手を名前で検索し、今季の成績・直近の試合・推移を見られます。` : 'リーグを選び、選手を名前で検索して、今季の成績・直近の試合・推移を見られます。'}
        </p>
        <button type="button" className="btn primary" onClick={() => openStatsOf(watch ?? null, onNavigate)} data-testid="viewer-stats">
          <Icon name="chart" size={18} />
          選手の成績を見る
        </button>
      </Card>
      <Card kicker="WATCH" title="観戦中">
        <p className="small-text" style={{ marginTop: 0 }}>
          <strong>{watch?.title ?? '—'}</strong>
        </p>
        <button type="button" className="btn primary" onClick={() => onNavigate('watch')}>
          <Icon name="trophy" size={18} />
          観戦を開く
        </button>
      </Card>
      <Card kicker="PRACTICE" title="アレンジ練習">
        <p className="small-text" style={{ marginTop: 0 }}>
          01 Arrangement Support で、アレンジ・残し方を練習できます。
        </p>
        <button type="button" className="btn" onClick={() => onNavigate('arrange')} data-testid="viewer-arrange">
          <Icon name="target" size={18} />
          アレンジ練習を開く
        </button>
      </Card>
      <Card kicker="TEAM" title="チームを登録すると">
        <ul className="plain-list small-text" style={{ marginBottom: 12 }}>
          <li>オーダーの作成・保存・確定</li>
          <li>メンバー・フォーマット・ペア相性の管理</li>
          <li>n01 と連携したチームの選手・チーム分析</li>
        </ul>
        <div className="row wrap" style={{ gap: 8 }}>
          <button type="button" className="btn primary" onClick={onRegister}>
            <Icon name="users" size={18} />
            チームを登録
          </button>
          <SampleButton />
        </div>
      </Card>
    </div>
  );
}

/** オーダー: needs a team. */
export function ViewerOrder({ onRegister }: ViewerActions): React.JSX.Element {
  return (
    <EmptyState
      kicker="ORDER"
      title="オーダー作成にはチームが必要です"
      icon="target"
      action={
        <div className="row wrap" style={{ gap: 8, justifyContent: 'center' }}>
          <button type="button" className="btn primary" onClick={onRegister}>
            チームを登録
          </button>
          <SampleButton />
        </div>
      }
    >
      n01 からの取り込みでも、手入力でも登録できます。
    </EmptyState>
  );
}

/**
 * ホームの「自分の成績」(2026-11-30): 選手ページで「自分として保存」した選手を 1 タップで開く。
 * チーム登録の有無・アクティブチームとは関係しない。`hint`: 未保存のとき、保存のしかたを出す。
 */
export function MyStatsCard({ hint = false }: { hint?: boolean }): React.JSX.Element | null {
  const store = useAppStore();
  const me = store.settings.me;
  if (!me && !hint) return null;
  return (
    <Card kicker="ME" title="自分の成績">
      {me ? (
        <>
          <p className="small-text" style={{ marginTop: 0 }}>
            <strong>{me.name}</strong> ・ {me.teamName ?? '所属不明'} ・ {me.leagueTitle} ・ {me.seasonTitle}
          </p>
          <button
            type="button"
            className="btn primary"
            data-testid="open-my-stats"
            onClick={() => pushWatchLink({ league: me.league, season: me.season, player: me.oid, ...(me.team ? { team: me.team } : {}) })}
          >
            <Icon name="chart" size={18} />
            自分の成績を開く
          </button>
        </>
      ) : (
        <p className="small-text muted" style={{ margin: 0 }}>
          選手ページの「自分として保存」で、ここから 1 タップで開けるようになります。
        </p>
      )}
    </Card>
  );
}
