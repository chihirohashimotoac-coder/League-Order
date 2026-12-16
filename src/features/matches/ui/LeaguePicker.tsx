import { useState } from 'react';
import { KNOWN_LEAGUES } from '../../../integrations/n01/leagueRegistry';
import { describeN01Error } from '../../../integrations/n01/client';
import { useN01Environment } from '../../../state/n01Environment';
import type { WatchSettings } from '../../../domain/types';
import { useMatchesApiFactory } from '../environment';
import { parseCompetitionReference } from '../competition';
import type { BrowseCategory } from '../browse';
import { useFollowed } from './useMatchContext';
import { FollowedChip } from './BrowseView';
import { BROWSE_CATEGORIES } from '../browse';

/**
 * What to watch: a league (its seasons), a tournament or event, or one match. The known
 * leagues are one tap; anything else on n01 by name, id or page link. Leagues and tournaments
 * are searched together.
 */

interface Hit {
  target: WatchSettings;
  note: string;
}

/**
 * 主要大会を探す語: 押すたびに n01 を名前で検索する (大会の一覧はアプリに持たない: JDO は
 * オープン大会ごとに n01 のリーグを作り、毎シーズン新しくなる)。名前の一致だけで公式大会とは
 * 判断しない。部門 (メンズ・レディース・ダブルス…) はリーグの中の大会として選べる。
 * ATDO・AKDO は JDO に内包されるため、独立した検索の入口は出さない (通常の検索では引き続き探せる)。
 */
const MAJOR_EVENTS = ['JDO', 'D-TOUR', 'THE STEEL', 'JAPAN OPEN'] as const;

const STATUS: Record<number, string> = { 10: '準備中', 20: '受付中', 25: '作成中', 30: '開催中', 40: '終了' };

export function LeaguePicker({
  onPick,
  onMatch,
  onBrowse,
  onFollowed,
  current,
}: {
  /** `listed`: 一覧・検索結果から選んだ (ID やリンクを直接入力したときは `false`)。 */
  onPick: (target: WatchSettings, listed?: boolean) => void;
  /** A pasted match id or link: open that one game. */
  onMatch?: (mid: string) => void;
  /** n01 公式メニューの一覧 (n01オンライン → n01トーナメント → n01リーグ) を開く。 */
  onBrowse?: (category: BrowseCategory) => void;
  /** 注目選手の試合を開く (注目選手が登録されているときだけ表示)。 */
  onFollowed?: () => void;
  current?: string | null;
}): React.JSX.Element {
  const environment = useN01Environment();
  const followedCount = useFollowed().names.size;
  const factory = useMatchesApiFactory();
  const [query, setQuery] = useState('');
  const [state, setState] = useState<{ kind: 'idle' } | { kind: 'busy' } | { kind: 'error'; message: string } | { kind: 'hits'; hits: Hit[] }>({ kind: 'idle' });

  const search = async (typed: string = query): Promise<void> => {
    const text = typed.trim();
    if (!text) return;
    const reference = parseCompetitionReference(text);
    if (reference?.kind === 'league') {
      onPick({ kind: 'league', id: reference.id, title: KNOWN_LEAGUES.find((league) => league.leagueId === reference.id)?.title ?? reference.id });
      return;
    }
    if (reference?.kind === 'tournament') {
      onPick({ kind: 'tournament', id: reference.id, title: reference.id });
      return;
    }
    if (reference?.kind === 'match' && onMatch) {
      onMatch(reference.id);
      return;
    }
    if (/^[a-z]+:/iu.test(text)) {
      setState({ kind: 'error', message: 'リンクからリーグ・大会・試合の ID を読み取れませんでした。' });
      return;
    }
    setState({ kind: 'busy' });
    const [leagues, tournaments] = await Promise.allSettled([environment.createClient().searchLeagues(text), factory().searchCompetitions(text)]);
    if (leagues.status === 'rejected' && tournaments.status === 'rejected') {
      setState({ kind: 'error', message: describeN01Error(leagues.reason) });
      return;
    }
    const hits: Hit[] = [
      ...(leagues.status === 'fulfilled' ? leagues.value.slice(0, 30).map((hit) => ({ target: { kind: 'league' as const, id: hit.leagueId, title: hit.title || hit.leagueId }, note: 'リーグ' })) : []),
      ...(tournaments.status === 'fulfilled'
        ? tournaments.value
            .filter((hit) => !hit.leagueId)
            .slice(0, 25)
            .map((hit) => ({ target: { kind: 'tournament' as const, id: hit.tdid, title: hit.title || hit.tdid }, note: `大会 ・ ${STATUS[hit.status ?? 0] ?? ''}` }))
        : []),
    ];
    setState({ kind: 'hits', hits });
  };

  return (
    <div className="league-picker">
      <div className="chip-row" role="group" aria-label="よく使われるリーグ">
        {KNOWN_LEAGUES.map((league) => (
          <button
            key={league.leagueId}
            type="button"
            className="chip"
            aria-pressed={current === league.leagueId}
            onClick={() => onPick({ kind: 'league', id: league.leagueId, title: league.title }, true)}
          >
            {league.title}
          </button>
        ))}
      </div>
      {onBrowse ? (
        // 公式メニューと同じ順。旧「いま n01 で進行中」の位置に置く。
        <div className="browse-entries" role="group" aria-labelledby="browse-entries-label" data-testid="browse-entries">
          <span id="browse-entries-label" className="muted small-text">
            n01 の一覧から探す
          </span>
          <span className="chip-row">
            {BROWSE_CATEGORIES.map((entry) => (
              <button key={entry.id} type="button" className="chip" onClick={() => onBrowse(entry.id)}>
                {entry.label}
              </button>
            ))}
            {onFollowed && followedCount > 0 ? <FollowedChip count={followedCount} onClick={onFollowed} /> : null}
          </span>
        </div>
      ) : null}
      <div className="browse-entries" role="group" aria-labelledby="major-events-label" data-testid="major-events">
        <span id="major-events-label" className="browse-entries-title">
          主要大会
        </span>
        <span className="muted small-text">名前で n01 を検索します。大会グループを開くと部門を選べます。</span>
        <span className="chip-row">
          {MAJOR_EVENTS.map((name) => (
            <button
              key={name}
              type="button"
              className="chip"
              aria-label={`${name} の大会・リーグを探す`}
              disabled={state.kind === 'busy'}
              onClick={() => {
                setQuery(name);
                void search(name);
              }}
            >
              {name}
            </button>
          ))}
        </span>
      </div>
      <form
        className="row"
        style={{ gap: 8 }}
        onSubmit={(event) => {
          event.preventDefault();
          void search();
        }}
      >
        <input
          id="league-search"
          className="grow"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="リーグ・大会の名前、ID、n01 の URL"
          aria-label="リーグ・大会を検索"
          enterKeyHint="search"
        />
        <button type="submit" className="btn" disabled={state.kind === 'busy' || !query.trim()}>
          検索
        </button>
      </form>
      {state.kind === 'error' ? (
        <p className="small-text" role="alert">
          {state.message}
        </p>
      ) : null}
      {state.kind === 'hits' ? (
        state.hits.length === 0 ? (
          <p className="small-text muted">見つかりませんでした。</p>
        ) : (
          <ul className="league-hits">
            {state.hits.map((hit) => (
              <li key={`${hit.target.kind}:${hit.target.id}`}>
                <button type="button" className="btn ghost small" onClick={() => onPick(hit.target, true)}>
                  {hit.target.title} <span className="muted small-text">({hit.note})</span>
                </button>
              </li>
            ))}
          </ul>
        )
      ) : null}
    </div>
  );
}
