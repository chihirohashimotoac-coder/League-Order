import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { onRadioGroupKeyDown, rovingTabIndex } from '../../../components/ui';
import type { CompetitionDoc, CompetitionMatch } from '../competition';
import { drawIndex, matchLive, rowScore } from '../draw';
import type { DrawBracket, DrawMatch } from '../draw';
import { RankingSearch, matchesQuery } from './rankingList';
import { WatchShownContext } from './useScreenWake';
import { ZOOM_MAX, ZOOM_MIN, useBracketZoom } from './useBracketZoom';

/**
 * 対戦表 (トーナメント表・予選グループ)。n01 の大会文書 (`doc.draw`) をそのまま並べる:
 * - 勝者・勝ち上がりは公式の表のとおり。スコアは公式結果。進行中 (LIVE) の試合だけ、記録された
 *   試合のスコアを LIVE として出す (公式結果とは区別する)。
 * - 記録された試合に ID で 1 つだけ対応する対戦はボタン (既存の試合ページへ)。対応しない対戦は
 *   結果だけの表示 (押せる見た目にしない)。
 * - 検索は該当する対戦を強調して移動するだけで、表の形は変えない。
 */

export type DrawSection = 'rr' | 't' | 's2';

const FINISHED = 40;

/** 既定の表示: 本戦に誰か入っていれば本戦、まだなら予選。 */
export function defaultSection(doc: CompetitionDoc): DrawSection {
  const main = doc.draw.brackets[0];
  if (main && (doc.draw.groups.length === 0 || main.rounds[0].some((match) => match.sides.some(Boolean)))) return main.ttype as DrawSection;
  return doc.draw.groups.length > 0 ? 'rr' : 't';
}

function roundName(doc: CompetitionDoc, bracket: DrawBracket, round: number): string {
  const custom = doc.rounds[bracket.ttype]?.[round];
  if (custom) return custom;
  const left = bracket.rounds.length - round;
  if (left === 1) return '決勝';
  if (left === 2) return '準決勝';
  if (left === 3) return '準々決勝';
  return `${round + 1}回戦`;
}

/** 動きを減らす設定のときは、移動を瞬時に。 */
const motion = (): ScrollBehavior => (typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth');

const keyOf = (ttype: string, stage: number, index: number): string => `${ttype}:${stage}:${index}`;

interface CardProps {
  sides: [string | null, string | null];
  vacant?: [boolean, boolean];
  /** 公式スコア。 */
  score: [number, number] | null;
  /** 公式の勝ち上がり。予選 (勝ち上がりのない対戦) では渡さない。 */
  winner?: 0 | 1 | null;
  bye?: boolean;
  match: CompetitionMatch | null;
  live: boolean;
  nameOf: (tpid: string) => string;
  drawKey: string;
  hit: boolean;
  current: boolean;
  onOpen: (match: CompetitionMatch) => void;
}

function DrawCard({ sides, vacant = [false, false], score, winner, bye = false, match, live, nameOf, drawKey, hit, current, onOpen }: CardProps): React.JSX.Element {
  // LIVE の間は記録された試合のスコア (エントリー ID で向きを合わせる)。それ以外は公式結果だけ。
  const shown = live && match && sides[0] && sides[1] ? rowScore(match, sides[0], sides[1]) : score;
  const label = (side: 0 | 1): string => {
    const id = sides[side];
    return id ? nameOf(id) : vacant[side] ? '—' : '未定';
  };
  const status = live ? 'LIVE' : winner === undefined ? '' : bye ? `${label(winner!)} の不戦勝` : winner !== null ? `勝者 ${label(winner)}` : sides[0] && sides[1] ? '結果未確定' : '';
  // 勝者は色だけでなく太字と ▶ でも示す。
  const line = (side: 0 | 1): React.JSX.Element => (
    <span className={`draw-side${winner === side ? ' win' : winner === 0 || winner === 1 ? ' lose' : ''}${sides[side] ? '' : ' empty'}`}>
      <span className="draw-mark" aria-hidden="true">
        {winner === side ? '▶' : ''}
      </span>
      <span className="draw-name">{label(side)}</span>
      <span className="draw-score">{shown ? shown[side] : ''}</span>
    </span>
  );
  const body = (
    <>
      {line(0)}
      {line(1)}
      {live || bye ? <span className={`draw-flag${live ? ' live' : ''}`}>{live ? 'LIVE' : '不戦勝'}</span> : null}
    </>
  );
  const className = `draw-card${match ? ' is-link' : ''}${live ? ' is-live' : ''}${hit ? ' hit' : ''}${current ? ' current' : ''}`;
  const spoken = `${label(0)} ${shown ? `${shown[0]} 対 ${shown[1]}` : '対'} ${label(1)}${status ? `、${status}` : ''}`;
  return match ? (
    <button type="button" className={className} data-draw-key={drawKey} onClick={() => onOpen(match)} aria-label={`${spoken}。試合を開く`} data-testid="draw-match">
      {body}
    </button>
  ) : (
    <div className={className} data-draw-key={drawKey} role="group" aria-label={spoken} data-testid="draw-match">
      {body}
    </div>
  );
}

export function DrawView({
  doc,
  matches,
  section,
  onSection,
  query,
  onQuery,
  onOpen,
}: {
  doc: CompetitionDoc;
  matches: readonly CompetitionMatch[];
  section: DrawSection;
  onSection: (next: DrawSection) => void;
  query: string;
  onQuery: (next: string) => void;
  onOpen: (match: CompetitionMatch) => void;
}): React.JSX.Element {
  const draw = doc.draw;
  const find = useMemo(() => drawIndex(matches), [matches]);
  const nameOf = (tpid: string): string => doc.entries.get(tpid) ?? tpid;
  const finished = doc.status === FINISHED;
  // 公式の表で勝者が決まった対戦・終了した大会は LIVE にしない (記録の行が終わっていなくても)。
  const liveOf = (match: CompetitionMatch | null, winner: 0 | 1 | null): boolean => !finished && winner === null && matchLive(match);
  const sections: [DrawSection, string][] = [
    ...(draw.groups.length > 0 ? [['rr', '予選'] as [DrawSection, string]] : []),
    ...draw.brackets.map((bracket): [DrawSection, string] => [bracket.ttype as DrawSection, bracket.ttype === 's2' ? 'トーナメント2' : draw.groups.length > 0 ? '決勝トーナメント' : 'トーナメント表']),
  ];
  const shownSection = sections.some(([key]) => key === section) ? section : sections[0][0];
  const bracket = draw.brackets.find((entry) => entry.ttype === shownSection) ?? null;
  const thirds = useMemo(() => (bracket ? draw.thirds.filter((entry) => entry.ttype === (bracket.ttype === 's2' ? 's2_3' : 't3')) : []), [bracket, draw.thirds]);

  // 検索: 名前に一致する対戦の key (表の順)。表は変えず、強調と移動だけ。
  const hits = useMemo(() => {
    if (query.trim() === '') return [];
    const named = (sides: readonly (string | null)[]): boolean => sides.some((id) => id !== null && matchesQuery(doc.entries.get(id) ?? id, query));
    if (!bracket) return draw.groups.flatMap((group) => group.matches.map((match, index) => (named(match.sides) ? keyOf('rr', group.index, index) : null))).filter((key): key is string => key !== null);
    return [...bracket.rounds.flat(), ...thirds.flatMap((entry) => entry.rounds.flat())].filter((match) => named(match.sides)).map((match) => keyOf(match.ttype, match.round, match.index));
  }, [query, bracket, thirds, draw.groups, doc.entries]);
  const hitSet = new Set(hits);
  const [cursor, setCursor] = useState(0);
  const currentKey = hits.length > 0 ? hits[Math.min(cursor, hits.length - 1)] : null;
  useEffect(() => setCursor(0), [query, shownSection]);

  const scroller = useRef<HTMLDivElement | null>(null);
  const grid = useRef<HTMLDivElement | null>(null);
  const root = useRef<HTMLDivElement | null>(null);
  const zoom = useBracketZoom(scroller, grid, bracket !== null);
  const bring = (element: Element | null | undefined, inline: 'start' | 'center' = 'center'): void => {
    const box = scroller.current;
    if (!box || !element) return;
    const outer = box.getBoundingClientRect();
    const inner = element.getBoundingClientRect();
    const head = box.querySelector('.draw-round-head')?.getBoundingClientRect().height ?? 0;
    const left = box.scrollLeft + inner.left - outer.left - (inline === 'center' ? (outer.width - inner.width) / 2 : 0);
    const top = box.scrollTop + inner.top - outer.top - head - (inline === 'center' ? (outer.height - head - inner.height) / 2 : 8);
    if (typeof box.scrollTo === 'function') box.scrollTo({ left: Math.max(0, left), top: Math.max(0, top), behavior: motion() });
  };
  const jumpTo = (key: string | null): void => {
    if (!key) return;
    const element = root.current?.querySelector(`[data-draw-key="${key}"]`);
    // 表の中の対戦は表の中で、表の外 (予選グループ・3 位決定戦) はページで移動する。
    if (bracket && element && scroller.current?.contains(element)) bring(element);
    else element?.scrollIntoView?.({ block: 'center', behavior: motion() });
  };
  useEffect(() => jumpTo(currentKey), [currentKey]);

  // 試合ページから戻ったとき: 隠れていた間の表の位置に戻す (ページ全体の位置は WatchPage が戻す)。
  const shown = useContext(WatchShownContext);
  const position = useRef({ left: 0, top: 0 });
  useLayoutEffect(() => {
    const box = scroller.current;
    if (shown && box) {
      box.scrollLeft = position.current.left;
      box.scrollTop = position.current.top;
    }
  }, [shown]);
  const remember = (): void => {
    const box = scroller.current;
    if (box && shown) position.current = { left: box.scrollLeft, top: box.scrollTop };
  };

  const card = (match: DrawMatch): React.JSX.Element => {
    const recorded = find(match.ttype, match.round, match.sides[0], match.sides[1]);
    const key = keyOf(match.ttype, match.round, match.index);
    return (
      <DrawCard
        sides={match.sides}
        vacant={match.vacant}
        score={match.score}
        winner={match.winner}
        bye={match.bye}
        match={recorded}
        live={liveOf(recorded, match.winner)}
        nameOf={nameOf}
        drawKey={key}
        hit={hitSet.has(key)}
        current={currentKey === key}
        onOpen={onOpen}
      />
    );
  };

  const rows = bracket ? bracket.rounds[0].length : 0;
  return (
    <div className="draw" ref={root} data-testid="draw-view">
      <div className="draw-tools">
        {sections.length > 1 ? (
          <div className="chip-row" role="radiogroup" aria-label="予選・決勝" onKeyDown={onRadioGroupKeyDown} data-testid="draw-sections">
            {sections.map(([key, label], index) => (
              <button key={key} type="button" className="chip" role="radio" aria-checked={shownSection === key} tabIndex={rovingTabIndex(shownSection === key, index, true)} onClick={() => onSection(key)}>
                {label}
              </button>
            ))}
          </div>
        ) : null}
        <div className="draw-search">
          <RankingSearch value={query} onChange={onQuery} label={doc.teamGames ? 'チーム名・選手名で対戦表を検索' : '選手名で対戦表を検索'} />
          {query.trim() !== '' ? (
            <span className="draw-search-nav">
              <span className="muted small-text" role="status" aria-atomic="true" data-testid="draw-hits">
                {hits.length === 0 ? `「${query.trim()}」に一致する対戦はありません` : `一致 ${hits.length} 件中 ${Math.min(cursor, hits.length - 1) + 1} 件目`}
              </span>
              <button type="button" className="btn small ghost" disabled={hits.length < 2} onClick={() => setCursor((n) => (n - 1 + hits.length) % hits.length)} aria-label="前の一致">
                ‹
              </button>
              <button type="button" className="btn small ghost" disabled={hits.length < 2} onClick={() => setCursor((n) => (n + 1) % hits.length)} aria-label="次の一致">
                ›
              </button>
            </span>
          ) : null}
        </div>
        {bracket ? (
          <div className="draw-zoom" role="group" aria-label="トーナメント表の拡大・縮小" data-testid="draw-zoom">
            <button type="button" className="btn small ghost icon" onClick={() => zoom.zoomBy(-1)} disabled={zoom.zoom <= ZOOM_MIN} aria-label="縮小">
              −
            </button>
            <button type="button" className="btn small ghost draw-zoom-level" onClick={zoom.reset} disabled={zoom.zoom === 1} aria-label={`表示倍率 ${Math.round(zoom.zoom * 100)}%。100% に戻す`} data-testid="draw-zoom-reset">
              {Math.round(zoom.zoom * 100)}%
            </button>
            <button type="button" className="btn small ghost icon" onClick={() => zoom.zoomBy(1)} disabled={zoom.zoom >= ZOOM_MAX} aria-label="拡大">
              ＋
            </button>
            <span className="muted small-text draw-zoom-hint">スマホは 2 本指で拡大・縮小</span>
          </div>
        ) : null}
        {bracket && bracket.rounds.length > 1 ? (
          <div className="chip-row round-chips" role="group" aria-label="ラウンドへ移動" data-testid="draw-round-chips">
            {bracket.rounds.map((_, round) => (
              <button key={round} type="button" className="chip" onClick={() => bring(scroller.current?.querySelector(`[data-round="${round}"] .draw-card`), 'start')}>
                {roundName(doc, bracket, round)}
              </button>
            ))}
          </div>
        ) : null}
      </div>
      {bracket ? (
        <>
          <div
            className="draw-scroll"
            ref={scroller}
            onScroll={remember}
            onClickCapture={zoom.onClickCapture}
            onKeyDown={zoom.onKeyDown}
            tabIndex={0}
            role="region"
            aria-label={`${sections.find(([key]) => key === shownSection)?.[1] ?? 'トーナメント表'} (横・縦にスクロール、+ / - で拡大・縮小)`}
            data-testid="draw-bracket"
          >
            <div className="draw-grid" ref={grid} style={{ ['--draw-rows' as string]: rows, zoom: zoom.zoom }}>
              {bracket.rounds.map((list, round) => (
                <section key={round} className="draw-round" data-round={round} aria-label={roundName(doc, bracket, round)}>
                  <h4 className="draw-round-head">{roundName(doc, bracket, round)}</h4>
                  <ol className="draw-col">
                    {Array.from({ length: Math.ceil(list.length / 2) }, (_, pair) => (
                      <li key={pair} className={`draw-pair${list.length === 1 ? ' single' : ''}`}>
                        {list.slice(pair * 2, pair * 2 + 2).map((match) => (
                          <div key={match.index} className="draw-slot">
                            {card(match)}
                          </div>
                        ))}
                      </li>
                    ))}
                  </ol>
                </section>
              ))}
              <section className="draw-round draw-champion" aria-label="優勝">
                <h4 className="draw-round-head">優勝</h4>
                <div className="draw-col">
                  <div className="draw-pair single">
                    <div className="draw-slot">
                      <div className={`draw-card champion${bracket.champion ? '' : ' empty'}`} data-testid="draw-champion">
                        <span className="draw-name">{bracket.champion ? nameOf(bracket.champion) : '未定'}</span>
                      </div>
                    </div>
                  </div>
                </div>
              </section>
            </div>
          </div>
          {thirds.map((third) => (
            <section key={third.ttype} className="draw-third" aria-label="3位決定戦">
              <h4 className="section-mini">3位決定戦</h4>
              {third.rounds[0]?.[0] ? card(third.rounds[0][0]) : null}
            </section>
          ))}
        </>
      ) : (
        <div className="draw-groups" ref={scroller} data-testid="draw-groups">
          {draw.groups.map((group) => (
            <section key={group.index} className="draw-group" aria-label={doc.rrGroups[group.index] || `グループ ${group.index + 1}`}>
              <h4 className="section-mini">{doc.rrGroups[group.index] || `グループ ${group.index + 1}`}</h4>
              <ul className="draw-group-matches">
                {group.matches.map((match, index) => {
                  const recorded = find('rr', group.index, ...match.sides);
                  const key = keyOf('rr', group.index, index);
                  return (
                    <li key={index}>
                      <DrawCard sides={match.sides} score={match.score} match={recorded} live={liveOf(recorded, null)} nameOf={nameOf} drawKey={key} hit={hitSet.has(key)} current={currentKey === key} onOpen={onOpen} />
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}
        </div>
      )}
      <p className="muted small-text">
        n01 の大会データの対戦表です。勝ち上がりは公式の表のとおりで、スコアは公式結果 (LIVE の試合だけ記録中のスコア)。ボタンの対戦は試合の記録を開けます。記録のない対戦は結果だけを表示します。
        {draw.groups.length > 0 ? ' 予選の順位は「順位」タブ (n01 公式)。' : ''}
      </p>
    </div>
  );
}
