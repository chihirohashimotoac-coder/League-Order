import { useState } from 'react';
import { KNOWN_LEAGUES } from '../../../integrations/n01/leagueRegistry';
import { describeN01Error } from '../../../integrations/n01/client';
import type { WatchSettings } from '../../../domain/types';
import { useMatchesApiFactory } from '../environment';
import { parseCompetitionReference } from '../competition';
import type { BrowseCategory } from '../browse';
import { useFollowed } from './useMatchContext';
import { FollowedChip } from './BrowseView';
import { BROWSE_CATEGORIES, LEAGUE_PAGE, TOURNAMENT_PAGE, TOURNAMENT_STATUS_LABEL, appendPage, browseLabel, mayHaveMore } from '../browse';

/**
 * What to watch: a league (its seasons), a tournament or event, or one match. The known
 * leagues are one tap; anything else on n01 by name, id or page link. A name is searched in
 * n01's two official lists at once, each kept apart and in its own order (the same conditions
 * as the n01リーグ / n01トーナメント lists, checked against the official pages on 2026-12-17).
 */

interface Hit {
  target: WatchSettings;
  note: string;
}

interface HitGroup {
  category: Extract<BrowseCategory, 'league' | 'tournament'>;
  hits: Hit[];
  /** n01 returned a full page: the list goes on in the official list. */
  more: boolean;
  /** この種類の検索だけ失敗した (もう一方は出す)。 */
  failed?: string;
}

/**
 * 主要大会を探す語: 押すたびに n01 を名前で検索する (大会の一覧はアプリに持たない: JDO は
 * オープン大会ごとに n01 のリーグを作り、毎シーズン新しくなる)。名前の一致だけで公式大会とは
 * 判断しない。部門 (メンズ・レディース・ダブルス…) はリーグの中の大会として選べる。
 * ATDO・AKDO は JDO に内包されるため、独立した検索の入口は出さない (通常の検索では引き続き探せる)。
 */
const MAJOR_EVENTS = ['JDO', 'D-TOUR', 'THE STEEL', 'JAPAN OPEN'] as const;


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
  /** n01 公式メニューの一覧 (n01オンライン → n01トーナメント → n01リーグ) を開く。`keyword`: その語で検索した一覧。 */
  onBrowse?: (category: BrowseCategory, keyword?: string) => void;
  /** 注目選手の試合を開く (注目選手が登録されているときだけ表示)。 */
  onFollowed?: () => void;
  current?: string | null;
}): React.JSX.Element {
  const followedCount = useFollowed().names.size;
  const factory = useMatchesApiFactory();
  const [query, setQuery] = useState('');
  const [state, setState] = useState<{ kind: 'idle' } | { kind: 'busy' } | { kind: 'error'; message: string } | { kind: 'hits'; keyword: string; groups: HitGroup[] }>({ kind: 'idle' });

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
    const api = factory();
    const [leagues, tournaments] = await Promise.allSettled([api.browseLeagues({ keyword: text }), api.browseTournaments({ keyword: text })]);
    if (leagues.status === 'rejected' && tournaments.status === 'rejected') {
      setState({ kind: 'error', message: describeN01Error(leagues.reason) });
      return;
    }
    // 公式と同じ順のまま。同じ ID が重なったら最初の位置だけ残す。
    const groups: HitGroup[] = [];
    if (leagues.status === 'rejected') groups.push({ category: 'league', hits: [], more: false, failed: describeN01Error(leagues.reason) });
    else {
      groups.push({
        category: 'league',
        hits: appendPage([], leagues.value.items, (item) => item.lgid).items.map((item) => ({ target: { kind: 'league' as const, id: item.lgid, title: item.title || item.lgid }, note: 'リーグ' })),
        more: mayHaveMore(leagues.value.rows, LEAGUE_PAGE),
      });
    }
    if (tournaments.status === 'rejected') groups.push({ category: 'tournament', hits: [], more: false, failed: describeN01Error(tournaments.reason) });
    else {
      groups.push({
        category: 'tournament',
        hits: appendPage([], tournaments.value.items, (item) => item.tdid).items.map((item) => ({
          target: { kind: 'tournament' as const, id: item.tdid, title: item.title || item.tdid },
          note: TOURNAMENT_STATUS_LABEL[item.status ?? 0] ?? '大会',
        })),
        more: mayHaveMore(tournaments.value.rows, TOURNAMENT_PAGE),
      });
    }
    setState({ kind: 'hits', keyword: text, groups });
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
        state.groups.every((group) => group.hits.length === 0 && !group.failed) ? (
          <p className="small-text muted">見つかりませんでした。</p>
        ) : (
          state.groups.map((group) =>
            group.failed ? (
              <p key={group.category} className="small-text" role="alert" data-testid={`league-hits-${group.category}-error`}>
                {browseLabel(group.category)}の検索: {group.failed}
              </p>
            ) : group.hits.length === 0 ? null : (
              <section key={group.category} className="league-hit-group" aria-labelledby={`league-hits-${group.category}`} data-testid={`league-hits-${group.category}`}>
                <h3 id={`league-hits-${group.category}`} className="browse-entries-title">
                  {browseLabel(group.category)}
                  <span className="muted small-text"> ・ 公式と同じ並び ({group.category === 'league' ? '更新順' : 'アクティブ順'})</span>
                </h3>
                <ul className="league-hits">
                  {group.hits.map((hit) => (
                    <li key={`${hit.target.kind}:${hit.target.id}`}>
                      <button type="button" className="btn ghost small" onClick={() => onPick(hit.target, true)}>
                        {hit.target.title} <span className="muted small-text">({hit.note})</span>
                      </button>
                    </li>
                  ))}
                </ul>
                {group.more && onBrowse ? (
                  <button type="button" className="btn ghost small" onClick={() => onBrowse(group.category, state.keyword)}>
                    続きを{browseLabel(group.category)}の一覧で見る
                  </button>
                ) : null}
              </section>
            ),
          )
        )
      ) : null}
    </div>
  );
}
