import { useId, useState } from 'react';
import { KNOWN_LEAGUES } from '../../../integrations/n01/leagueRegistry';
import { describeN01Error } from '../../../integrations/n01/client';
import type { WatchSettings } from '../../../domain/types';
import type { WatchName } from '../watchName';
import { useMatchesApiFactory } from '../environment';
import { parseCompetitionReference } from '../competition';
import type { BrowseCategory } from '../browse';
import { useFollowed } from './useMatchContext';
import { Icon } from '../../../components/icons';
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

/** 一覧の入口の説明 (何の一覧か)。名前は公式メニューのまま。 */
const BROWSE_NOTES: Record<BrowseCategory, string> = {
  online: 'オンラインの試合',
  tournament: '大会・トーナメント',
  league: 'その他のリーグ',
};

/** 選択画面の先頭に出す、保存中の観戦対象・チームの連携リーグ (その場で選ぶ)。 */
export interface SavedTarget {
  target: WatchSettings;
  /** 表示名 (正式名を確認できないときは ID と分かる形で出す)。 */
  name: WatchName;
  /** どういう入口か (「この端末に保存中」など)。 */
  note: string;
}


export function LeaguePicker({
  onPick,
  onMatch,
  onBrowse,
  onFollowed,
  current,
  saved,
}: {
  /** `listed`: 一覧・検索結果から選んだ (ID やリンクを直接入力したときは `false`)。 */
  onPick: (target: WatchSettings, listed?: boolean) => void;
  /** A pasted match id or link: open that one game. */
  onMatch?: (mid: string) => void;
  /** n01 公式メニューの一覧 (n01オンライン → n01トーナメント → n01リーグ) を開く。`keyword`: その語で検索した一覧。 */
  onBrowse?: (category: BrowseCategory, keyword?: string) => void;
  /** 注目選手の試合を開く (登録が 0 人でも表示し、登録方法を添える)。 */
  onFollowed?: () => void;
  current?: string | null;
  saved?: readonly SavedTarget[];
}): React.JSX.Element {
  const followedCount = useFollowed().names.size;
  // ようこそ画面は選択画面を 2 か所に置く: ID は選択画面ごとに分ける。
  const uid = useId();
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
      {saved && saved.length > 0 ? (
        <section className="picker-section" aria-labelledby={`${uid}picker-saved`}>
          <h3 id={`${uid}picker-saved`} className="picker-section-title">
            表示中・保存・連携
          </h3>
          <ul className="picker-list">
            {saved.map((entry) => {
              const shown = current === entry.target.id;
              return (
                <li key={`${entry.target.kind}:${entry.target.id}`}>
                  <button type="button" className="picker-row" aria-current={shown ? 'true' : undefined} onClick={() => onPick(entry.target, true)}>
                    <span className="picker-row-main">
                      <span className="picker-row-title">
                        {entry.name.idOnly ? (
                          <>
                            <span className="watch-id-mark">ID</span> {entry.name.name}
                          </>
                        ) : (
                          entry.name.name
                        )}
                      </span>
                      <span className="picker-row-note">
                        {entry.target.kind === 'league' ? 'リーグ' : '大会'} ・ {entry.note}
                      </span>
                    </span>
                    {shown ? <span className="tag picker-row-tag">表示中</span> : null}
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
      ) : null}
      <section className="picker-section" aria-labelledby={`${uid}picker-known`}>
        <h3 id={`${uid}picker-known`} className="picker-section-title">
          よく使われるリーグ
        </h3>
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
      </section>
      {onBrowse ? (
        // 公式メニューと同じ順。押すと一覧の画面へ移る (行の右の「›」と「…の一覧」で、その場で選ぶ操作と分ける)。
        <section className="picker-section" aria-labelledby={`${uid}picker-lists`}>
          <h3 id={`${uid}picker-lists`} className="picker-section-title">
            一覧から探す
          </h3>
          <div role="group" aria-label="n01 の一覧から探す" data-testid="browse-entries">
            <ul className="picker-list">
              {BROWSE_CATEGORIES.map((entry) => (
                <li key={entry.id}>
                  <button type="button" className="picker-row" onClick={() => onBrowse(entry.id)}>
                    <span className="picker-row-main">
                      <span className="picker-row-title">{entry.label}</span>
                      <span className="picker-row-note">{BROWSE_NOTES[entry.id]}の一覧</span>
                    </span>
                    <Icon name="chevronRight" size={18} />
                  </button>
                </li>
              ))}
              {onFollowed ? (
                <li>
                  <button type="button" className="picker-row" onClick={onFollowed} data-testid="picker-followed">
                    <span className="picker-row-main">
                      <span className="picker-row-title">注目選手の試合</span>
                      <span className="picker-row-note">
                        {followedCount > 0 ? `登録 ${followedCount} 人が出場中の試合` : '未登録 ・ 登録はスタッツ → 選手 → ☆'}
                      </span>
                    </span>
                    <Icon name="chevronRight" size={18} />
                  </button>
                </li>
              ) : null}
            </ul>
          </div>
        </section>
      ) : null}
      <section className="picker-section" aria-labelledby={`${uid}picker-search`}>
        <h3 id={`${uid}picker-search`} className="picker-section-title">
          名前・ID・URL で検索
        </h3>
        <form
          className="row"
          style={{ gap: 8 }}
          onSubmit={(event) => {
            event.preventDefault();
            void search();
          }}
        >
          <input
            id={`${uid}league-search`}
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
        <div className="browse-entries" role="group" aria-labelledby={`${uid}major-events-label`} data-testid="major-events">
          <span id={`${uid}major-events-label`} className="browse-entries-title">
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
                <section key={group.category} className="league-hit-group" aria-labelledby={`${uid}league-hits-${group.category}`} data-testid={`league-hits-${group.category}`}>
                  <h4 id={`${uid}league-hits-${group.category}`} className="browse-entries-title">
                    {browseLabel(group.category)}
                    <span className="muted small-text"> ・ 公式と同じ並び ({group.category === 'league' ? '更新順' : 'アクティブ順'})</span>
                  </h4>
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
      </section>
    </div>
  );
}
