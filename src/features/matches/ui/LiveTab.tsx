import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Icon } from '../../../components/icons';
import { useMediaQuery } from '../../../components/useMediaQuery';
import type { MatchesApi } from '../api';
import type { GameRow, LiveState, SeasonDocument } from '../parse';
import { gameRowOfLive, parseLeagueTmid, slotOf, slotsFor } from '../parse';
import type { MatchCard } from '../cards';
import { cardFlip, gameWinner, slotKindLabel } from '../cards';
import { PLAN_TEXT, isFixtureToday, leagueCardTmid, planCard } from '../plannedOrders';
import { competitionOf, isFollowedMember } from '../followedNow';
import { collapse, listOrder, pickOrder } from '../boardList';
import type { PlayerRef as SavedPlayerRef } from '../../../domain/types';
import type { LiveStatus } from '../livePoller';
import { LivePoller, medianMs } from '../livePoller';
import type { LiveEvent } from '../gameStats';
import { throwEvents } from '../gameStats';
import { useHarimaruLive } from '../../harimaru/useHarimaruLive';
import { outlookTrail, slotChances } from '../cardTrail';
import { checkReproduction, projectMany } from '../standings';
import type { SeasonData } from './useMatchContext';
import { formatClock, seasonGamesGap, seasonStatsSource, useFollowed, useTodayBoard } from './useMatchContext';
import { GameView } from './GameView';
import { seasonRuleContext } from '../../arrange/matchRules';
import { CardTrail, shortSlot } from './CardTrail';
import { LiveSheet } from './LiveSheet';
import { LiveReturn, UNSETTLED_SCORE, UnitChips, UnitHead, UnmatchedSides, UnsettledScore, liveFlip as liveFlipOf, liveReturnText, n01Names } from './MatchParts';
import type { MatchUnit } from './MatchParts';
import { liveStatusText } from './MatchSheet';
import type { PlayerLevel } from './LiveSheet';
import { usePlayerStats } from './useMatchContext';
import type { MatchesApiFactory } from '../environment';
import { ListCoverage, listIncomplete } from './ListCoverage';
import { n01Avg3 } from '../../analytics/n01Figures';
import { useScreenWake } from './useScreenWake';
import { useCardOrders, useCardStart } from './useCardOrders';
import { NameLines, OrderOverview, PlannedGameView, planStatusOf, plannedNames } from './PlannedParts';
import type { OverviewRow } from './PlannedParts';

/**
 * LIVE (ライブ). The first screen answers, without scrolling: which cards are on and their score
 * (a short list, the card in progress first; with many cards the rest are one 「ほか N カード」
 * away and the chosen card always stays on the list), the chosen card's games as a row of tabs —
 * won, in progress, to come — and, right under it, the game in progress: which leg is on, the
 * score left and who throws next. Scrolled past the list, one line keeps the chosen card in sight;
 * its button opens the whole list over the page, so another team's card is one tap away (the
 * page itself does not move).
 *
 * A tap on an earlier game shows that game in the same place (its legs, its score sheets), with
 * one line that keeps the live game in sight and returns to it. Everything else — the estimate,
 * who plays next and how strong they are, the events, the standings if it ended now — follows
 * below, never on another page.
 *
 * Today's cards not started yet (their fixture is dated today, JST) are on the board too, as
 * 開始前: opening one shows its games with the orders both teams have confirmed on n01, read every
 * 30 s, and it turns into the live view once its first game starts. A card not started is never
 * counted or shown as in progress.
 *
 * On a large screen (1200 px and up) two cards can be shown side by side (「2 カードを並べる」):
 * the chosen card on the left, another on the right. A tap on a tile not shown puts it in the
 * pane shown longer, so the card just picked stays; the rows say which pane holds them.
 */

/** Width from which two cards fit side by side (each pane keeps the phone layout of the sheet). */
export const PAIR_MIN_WIDTH = 1200;

/** Whether two cards were shown side by side last time (this session). */
let rememberedPair = false;

function useWideScreen(): boolean {
  const query = `(min-width: ${PAIR_MIN_WIDTH}px)`;
  const read = (): boolean => typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(query).matches;
  const [wide, setWide] = useState(read);
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const list = window.matchMedia(query);
    const onChange = (): void => setWide(list.matches);
    onChange();
    list.addEventListener('change', onChange);
    return () => list.removeEventListener('change', onChange);
  }, [query]);
  return wide;
}

export interface PlayerRef {
  oid: string;
  name: string;
  teamId: string | null;
}

export interface BoardCard {
  tmid: string;
  divisionIndex: number;
  lsid: string;
  teams: [{ id: string; name: string }, { id: string; name: string }];
  /** Games won, card order. */
  won: [number, number];
  /** `won` から、チームと照合できない終了ゲームが抜けている (集計未確定)。 */
  incomplete?: boolean;
  games: GameRow[];
  current: GameRow | null;
  finished: boolean;
  /** Today's card none of whose games has started (from the fixtures, not from a game row). */
  pending?: boolean;
}

/**
 * Today's cards not started yet: fixtures dated today (JST) of a season not over, no game in the
 * season's list nor on today's board, no result. Their `tmid` is n01's form for the card.
 */
export function pendingCards(season: SeasonDocument, cards: readonly MatchCard[], board: readonly BoardCard[], now: number): BoardCard[] {
  if (season.status === 40) return [];
  const onBoard = new Set(board.map((card) => `${card.divisionIndex}_${card.lsid}`));
  return cards
    .filter((card) => card.state === 'scheduled' && !card.official && !onBoard.has(card.key) && isFixtureToday(card.title, now))
    .map((card) => ({
      tmid: card.tmid ?? leagueCardTmid(season.tournamentId, card.divisionIndex, card.lsid, [card.teams[0].id, card.teams[1].id]),
      divisionIndex: card.divisionIndex,
      lsid: card.lsid,
      // The board puts a card's teams in its `tmid` order (boardCards): the same here, so the sides
      // do not swap when the first game starts and the card joins the board.
      teams: card.teams[0].id <= card.teams[1].id ? card.teams : [card.teams[1], card.teams[0]],
      won: [0, 0],
      games: [],
      current: null,
      finished: false,
      pending: true,
    }));
}

export function boardCards(season: SeasonDocument, games: readonly GameRow[]): BoardCard[] {
  const byTmid = new Map<string, BoardCard>();
  for (const game of [...games].sort((x, y) => (x.startTime ?? 0) - (y.startTime ?? 0))) {
    const parts = parseLeagueTmid(game.tmid, season.tournamentId);
    if (!parts || !game.tmid) continue;
    // シーズンに名前がないチームは、両側のチーム ID がカードと照合できる行の、同じ ID の側の名前で (照合できなければ ID のまま)。
    const matched = cardFlip(game.sides, [{ id: parts.teamIds[0] }, { id: parts.teamIds[1] }]) !== null;
    const teamName = (id: string): string => season.teams.get(id) ?? (matched ? game.sides.find((side) => side.teamId === id)?.name : undefined) ?? id;
    const card =
      byTmid.get(game.tmid) ??
      ({
        tmid: game.tmid,
        divisionIndex: parts.divisionIndex,
        lsid: parts.lsid,
        teams: [
          { id: parts.teamIds[0], name: teamName(parts.teamIds[0]) },
          { id: parts.teamIds[1], name: teamName(parts.teamIds[1]) },
        ],
        won: [0, 0],
        incomplete: false,
        games: [],
        current: null,
        finished: false,
      } as BoardCard);
    card.games.push(game);
    byTmid.set(game.tmid, card);
  }
  for (const card of byTmid.values()) {
    for (const game of card.games) {
      const winner = gameWinner(game);
      // チーム ID で照合できないゲームは、どちらの獲得にも数えない。
      const flip = cardFlip(game.sides, card.teams);
      if (winner !== null && flip !== null) card.won[flip ? 1 - winner : winner] += 1;
      if (game.finished && flip === null) card.incomplete = true;
      if (!game.finished) card.current = game;
    }
    card.finished = card.current === null && (card.games.some((game) => game.cardFinished) || card.games.length >= slotsFor(season, card.divisionIndex).length);
  }
  return [...byTmid.values()];
}

const slotLabel = (season: SeasonDocument, schid: string | null): string => slotOf(season, schid)?.label ?? 'ゲーム';

/** n01 の公式の対戦結果 (ボードのカードのチームの順)。なければ null。 */
export function officialScore(cards: readonly MatchCard[], board: BoardCard): [number, number] | null {
  const official = cards.find((c) => c.lsid === board.lsid && c.divisionIndex === board.divisionIndex);
  if (!official?.official) return null;
  return official.teams[0].id === board.teams[0].id ? official.official : [official.official[1], official.official[0]];
}

export function LiveTab({
  data,
  registered,
  api,
  factory,
  onPlayer,
}: {
  data: SeasonData;
  registered: string[];
  api: MatchesApi;
  factory: MatchesApiFactory;
  /** Opens a player's card (season figures, results). */
  onPlayer?: (player: PlayerRef) => void;
}): React.JSX.Element {
  const board = useTodayBoard(api, data.season.tournamentId, true);
  const played = useMemo(() => (board.games ? boardCards(data.season, board.games) : []), [board.games, data.season]);
  // Today's cards not started yet join the board (as 開始前) once the board has been read.
  const cards = useMemo(() => (board.games ? [...played, ...pendingCards(data.season, data.cards, played, Date.now())] : []), [board.games, played, data.season, data.cards]);
  const waiting = cards.filter((card) => card.pending).length;
  const followed = useFollowed();
  // Followed players on today's cards: the game they are in (in progress first), one line each.
  const spots = useMemo(() => followedSpots(cards, followed.names, followed.refs), [cards, followed.names, followed.refs]);
  const followedCards = useMemo(() => new Set(spots.map((spot) => spot.card.tmid)), [spots]);
  // The list: a card in progress first; within one state the registered team, a followed player, the division.
  const sorted = useMemo(() => listOrder(cards, registered, followedCards), [cards, registered, followedCards]);
  // The card shown first (and the second pane's) is picked in the order the board had before the
  // list was grouped by state: listing the cards another way must not change which one is shown.
  const picks = useMemo(() => pickOrder(cards, registered, followedCards), [cards, registered, followedCards]);
  const [chosen, setChosen] = useState<string | null>(null);
  const many = sorted.length > 1;
  const focus = picks.find((card) => card.tmid === chosen) ?? picks.find((card) => card.current) ?? picks[0] ?? null;

  // Two cards side by side (large screens): the right pane's card, and which pane a new pick replaces.
  const wide = useWideScreen();
  const [pairWanted, setPairWanted] = useState(rememberedPair);
  const pair = pairWanted && wide && many;
  const [second, setSecond] = useState<string | null>(null);
  const [lastSet, setLastSet] = useState<'left' | 'right'>('left');
  const right = pair && focus ? (picks.find((card) => card.tmid === second && card.tmid !== focus.tmid) ?? picks.find((card) => card.tmid !== focus.tmid && card.current) ?? picks.find((card) => card.tmid !== focus.tmid) ?? null) : null;
  const paneOf = (tmid: string): 'left' | 'right' | null => (focus?.tmid === tmid ? 'left' : right?.tmid === tmid ? 'right' : null);
  const pick = (tmid: string): void => {
    if (!pair) {
      // One card shown: it is the left pane's card, and the one just picked (kept when widened).
      setChosen(tmid);
      setLastSet('left');
      return;
    }
    if (paneOf(tmid)) return;
    // The pane shown longer gives way: the card picked just before stays in sight.
    if (lastSet === 'left') {
      setSecond(tmid);
      setLastSet('right');
    } else {
      setChosen(tmid);
      setLastSet('left');
    }
  };
  const togglePair = (): void => {
    rememberedPair = !pairWanted;
    setPairWanted(!pairWanted);
  };

  // The list: collapsed, it shows the first rows (and the cards on show); 「ほか N カード」 opens the
  // rest. In a column of its own (1500 px and up) it scrolls by itself and is never collapsed.
  // Whether it is open is the viewer's: a refresh of the board never changes it.
  // Rows of a collapsed list: the scoreboard's points left stay on the first screen. A phone, and a
  // screen under 800 px high, has room for one row and the button (a Pixel 5, a 1280 × 720 PC); from
  // 800 px high two rows, from 900 px three (measured: each row beyond the first costs 69 px, the
  // old row of tiles was 119 px); side by side the rows are a grid: six (two lines of it), three on a screen under 800 px high.
  const roomy = useMediaQuery('(min-width: 600px) and (min-height: 800px)');
  const tall = useMediaQuery('(min-width: 600px) and (min-height: 900px)');
  const column = useMediaQuery('(min-width: 1500px)') && !pair;
  const limit = pair ? (roomy ? 6 : 3) : tall ? 3 : roomy ? 2 : 1;
  const [expanded, setExpanded] = useState(false);
  const folded = collapse(sorted, limit, [focus?.tmid ?? null, right?.tmid ?? null]);
  const foldable = !column && folded.hidden > 0;
  const rows = foldable && !expanded ? folded.shown : sorted;
  const listId = useId();
  // Scrolled past the list: one line (zero height, so nothing moves) keeps the chosen card in
  // sight, and a button on it opens the whole list over the page.
  const listRef = useRef<HTMLUListElement | null>(null);
  const dockRef = useRef<HTMLDivElement | null>(null);
  const moreRef = useRef<HTMLButtonElement | null>(null);
  const [docked, setDocked] = useState(false);
  useEffect(() => {
    const node = listRef.current;
    if (!node || !many || column || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        const next = !entry.isIntersecting && entry.boundingClientRect.bottom < 120;
        // The line goes away with this scroll: a focus inside it goes back to the chosen row (not hidden with the line).
        if (!next && dockRef.current?.contains(document.activeElement)) {
          // The chosen row if it is on screen, else a row that is, else the button under the list.
          const onScreen = (el: HTMLElement): boolean => el.getBoundingClientRect().bottom > 72 && el.getBoundingClientRect().top < window.innerHeight;
          const rows = [...node.querySelectorAll<HTMLElement>('.board-tile')];
          const target = rows.find((row) => row.getAttribute('aria-pressed') === 'true' && onScreen(row)) ?? rows.find(onScreen) ?? moreRef.current;
          target?.focus({ preventScroll: true });
        }
        setDocked(next);
      },
      { rootMargin: '-72px 0px 0px 0px' },
    );
    observer.observe(node);
    return () => {
      observer.disconnect();
      setDocked(false);
    };
  }, [many, column]);
  const [switching, setSwitching] = useState(false);
  const switchRef = useRef<HTMLButtonElement | null>(null);
  const panelId = useId();
  const switchOpen = switching && docked;
  // The line goes away with the scroll: the panel must not wait closed-but-set for the next time.
  useEffect(() => {
    if (!docked) setSwitching(false);
  }, [docked]);
  useEffect(() => {
    if (!switchOpen) return;
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return;
      setSwitching(false);
      switchRef.current?.focus();
    };
    const onOutside = (event: Event): void => {
      if (!dockRef.current?.contains(event.target as Node)) setSwitching(false);
    };
    // A tap outside, or the Tab key taking the focus out of the line: the panel closes (it is not a dialog).
    document.addEventListener('keydown', onKey);
    document.addEventListener('pointerdown', onOutside);
    document.addEventListener('focusin', onOutside);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('pointerdown', onOutside);
      document.removeEventListener('focusin', onOutside);
    };
  }, [switchOpen]);
  // A pick in the list shows the card under it: the list folds again, so the game is not pushed down.
  // A pick from the line leaves the list as it is: it is off screen, and folding it would move the page.
  const keep = useRef<{ height: number; scrollY: number } | null>(null);
  const choose = (tmid: string, fromPanel = false): void => {
    // From the line the list is off screen and may change height (its rows are swapped): the page is moved back by as much.
    if (fromPanel && listRef.current) keep.current = { height: listRef.current.getBoundingClientRect().height, scrollY: window.scrollY };
    pick(tmid);
    if (!fromPanel) setExpanded(false);
    setSwitching(false);
    if (fromPanel) switchRef.current?.focus();
  };
  useLayoutEffect(() => {
    const before = keep.current;
    keep.current = null;
    const node = listRef.current;
    const change = before && node ? node.getBoundingClientRect().height - before.height : 0;
    if (before && Math.abs(change) >= 0.5) window.scrollTo(0, before.scrollY + change);
  });
  // Opened with the keyboard, the new rows come before the button: the focus goes to the first row
  // that was not on the folded list (the rows kept for the cards on show may stand anywhere in it).
  const foldedRows = useRef<Set<string> | null>(null);
  useEffect(() => {
    const before = foldedRows.current;
    foldedRows.current = null;
    if (before && expanded) listRef.current?.querySelectorAll<HTMLElement>('.board-tile')[sorted.findIndex((card) => !before.has(card.tmid))]?.focus();
  }, [expanded, sorted]);
  const dockCards = [focus, right].flatMap((card) => (card ? [{ card, pane: pair ? paneOf(card.tmid) : null }] : []));

  if (board.games === null) {
    return board.error ? (
      <p className="small-text" role="alert">
        取得エラー: {board.error} (20 秒後に再試行します)
      </p>
    ) : (
      <p className="muted small-text" role="status">
        <span className="spinner" aria-hidden="true" /> 今日の試合を確認中…
      </p>
    );
  }

  if (sorted.length === 0) {
    return (
      <div className="live-empty" data-testid="live-empty">
        <p className="small-text">{listIncomplete(board) ? '取得できた本日の試合はありません (一覧の一部は未取得)。' : 'いま進行中・本日終了した試合はありません。'}</p>
        <ListCoverage state={board} kind="today" />
        <NextRound data={data} registered={registered} />
      </div>
    );
  }

  return (
    <div className={`live-hub${pair ? ' is-pair' : ''}`} data-testid="live-hub">
      <div className="live-meta-row">
        <p className="muted small-text live-meta">
          <span className="live-dot" aria-hidden="true" /> 進行中 {cards.filter((card) => card.current).length} ・ 本日 {cards.length} カード{waiting ? ` (開始前 ${waiting})` : ''} ・ 一覧の取得{' '}
          {formatClock(board.fetchedAt)}
          {board.error ? ` ・ 取得エラー (前回の値を表示中)` : ''}
        </p>
        {wide && many ? (
          <button type="button" className="chip pair-toggle" aria-pressed={pair} onClick={togglePair} data-testid="pair-toggle">
            2 カードを並べる
          </button>
        ) : null}
      </div>
      <ListCoverage state={board} kind="today" />
      {spots.length ? (
        <section className="followed-now" aria-label="注目選手" data-testid="followed-now">
          <h3 className="section-mini">
            <span aria-hidden="true">★</span> 注目選手
          </h3>
          <ul className="plain">
            {spots.map((spot) => (
              <li key={`${spot.name}:${spot.card.tmid}`}>
                <button type="button" className={`followed-row${spot.live ? ' is-live' : ''}`} onClick={() => setChosen(spot.card.tmid)}>
                  <strong>{spot.name}</strong>
                  <span>
                    {slotLabel(data.season, spot.game.schid)} {spot.live ? '出場中' : '出場済み'}
                  </span>
                  <span className="muted small-text">
                    {spot.card.teams[0].name} vs {spot.card.teams[1].name}
                  </span>
                </button>
              </li>
            ))}
          </ul>
          <p className="muted small-text">選手名で照合しています (同姓同名は区別できません)。</p>
        </section>
      ) : null}
      <ul id={listId} ref={listRef} className="board" aria-label="本日の対戦">
        {rows.map((card) => (
          <BoardRow key={card.tmid} card={card} data={data} registered={registered} pane={pair ? paneOf(card.tmid) : null} pressed={paneOf(card.tmid) !== null} onPick={choose} testId="board-tile" />
        ))}
      </ul>
      {foldable ? (
        <button ref={moreRef} type="button" className="board-more" aria-expanded={expanded} aria-controls={listId} onClick={() => {
            foldedRows.current = new Set(folded.shown.map((card) => card.tmid));
            setExpanded(!expanded);
          }}
          data-testid="board-more"
        >
          {expanded ? '折りたたむ' : `ほか ${folded.hidden} カード`}
          <Icon name="chevronDown" size={16} />
        </button>
      ) : null}
      {many && !column ? (
        <div ref={dockRef} className="board-dock" data-docked={docked} data-testid="board-dock">
          <div className="board-now">
            <button ref={switchRef} type="button" className="board-switch" aria-expanded={switchOpen} aria-controls={switchOpen ? panelId : undefined} onClick={() => setSwitching(!switching)} data-testid="board-switch">
              {dockCards.map(({ card, pane }) => (
                <span key={card.tmid} className="now">
                  {pane ? <span className="pane-tag">{pane === 'left' ? '左' : '右'}</span> : null}
                  {card.current ? <span className="live-tag">LIVE</span> : null}
                  <span className="t">{card.teams[0].name}</span>
                  <strong className="s">{boardScore(data, card)}</strong>
                  <span className="t">{card.teams[1].name}</span>
                </span>
              ))}
              <span className="act">
                対戦を切り替え <Icon name="chevronDown" size={14} />
              </span>
            </button>
            {switchOpen ? (
              <ul id={panelId} className="board board-panel" aria-label="対戦を切り替え" data-testid="board-panel">
                {sorted.map((card) => (
                  <BoardRow key={card.tmid} card={card} data={data} registered={registered} pane={pair ? paneOf(card.tmid) : null} pressed={paneOf(card.tmid) !== null} onPick={(tmid) => choose(tmid, true)} testId="panel-tile" />
                ))}
              </ul>
            ) : null}
          </div>
        </div>
      ) : null}
      {pair && focus && right ? (
        <div className="focus-pair" data-testid="focus-pair">
          <FocusCard key={focus.tmid} card={focus} data={data} registered={registered} todayCards={played} factory={factory} api={api} onPlayer={onPlayer} pane="left" />
          <FocusCard key={right.tmid} card={right} data={data} registered={registered} todayCards={played} factory={factory} api={api} onPlayer={onPlayer} pane="right" />
        </div>
      ) : focus ? (
        <FocusCard key={focus.tmid} card={focus} data={data} registered={registered} todayCards={played} factory={factory} api={api} onPlayer={onPlayer} />
      ) : null}
    </div>
  );
}

/** The score of a card as the list says it: n01's official result, else League Order's count (未確定 when a finished game could not be matched to a team). */
function boardScore(data: SeasonData, card: BoardCard): string {
  const score = officialScore(data.cards, card) ?? (card.incomplete ? null : card.won);
  return card.pending ? 'vs' : score ? `${score[0]}-${score[1]}` : '未確定';
}

/** One card of the list: the teams and the score on one line, its state (and who plays) under it. */
function BoardRow({
  card,
  data,
  registered,
  pane,
  pressed,
  onPick,
  testId,
}: {
  card: BoardCard;
  data: SeasonData;
  registered: string[];
  /** Side by side: the pane showing this card. */
  pane: 'left' | 'right' | null;
  pressed: boolean;
  onPick: (tmid: string) => void;
  testId: string;
}): React.JSX.Element {
  const game = card.current;
  const legs = game ? ([game.sides[0].legsWon ?? 0, game.sides[1].legsWon ?? 0] as const) : null;
  const flip = game ? cardFlip(game.sides, card.teams) : false;
  const people = game && flip !== null && game.sides.every((side) => side.members.length > 0 && side.members.length <= 2) ? (flip ? [game.sides[1], game.sides[0]] : [...game.sides]).map((side) => side.members.map((m) => m.name).join('/')) : null;
  return (
    <li>
      <button type="button" className={`board-tile${game ? ' is-live' : ''}${card.pending ? ' is-pending' : ''}`} aria-pressed={pressed} onClick={() => onPick(card.tmid)} data-testid={testId} data-pane={pane ?? undefined}>
        {pane ? (
          <span className="pane-tag" aria-label={pane === 'left' ? '左に表示中' : '右に表示中'}>
            {pane === 'left' ? '左' : '右'}
          </span>
        ) : null}
        <span className={`t${registered.includes(card.teams[0].id) ? ' own' : ''}`}>{card.teams[0].name}</span>
        <strong className="s">{boardScore(data, card)}</strong>
        <span className={`t end${registered.includes(card.teams[1].id) ? ' own' : ''}`}>{card.teams[1].name}</span>
        <span className="m">
          <span className="g">
            {game && legs ? (
              <>
                <span className="live-tag">LIVE</span> {shortSlot(slotLabel(data.season, game.schid))} ・ Leg {legs[0] + legs[1] + 1}
                {flip === null ? null : ` (${flip ? `${legs[1]}-${legs[0]}` : `${legs[0]}-${legs[1]}`})`}
              </>
            ) : (
              <span className="muted">{card.pending ? '開始前' : card.finished ? '終了' : '休憩中 (次のゲーム待ち)'}</span>
            )}
          </span>
          {people ? <span className="p muted">{people.join(' vs ')}</span> : null}
        </span>
      </button>
    </li>
  );
}

export interface FollowedSpot {
  card: BoardCard;
  game: GameRow;
  name: string;
  live: boolean;
}

/** Each followed player's game on today's board: the game in progress, else the latest one. */
export function followedSpots(cards: readonly BoardCard[], names: ReadonlySet<string>, refs?: ReadonlyMap<string, SavedPlayerRef>): FollowedSpot[] {
  const byName = new Map<string, FollowedSpot>();
  for (const card of cards) {
    for (const game of card.games) {
      for (const side of game.sides) {
        for (const member of side.members) {
          const name = member.name.trim();
          if (!isFollowedMember(name, member.oid, competitionOf(game), names, refs)) continue;
          const spot = { card, game, name, live: !game.finished };
          const held = byName.get(name);
          if (!held || (spot.live && !held.live) || (spot.live === held.live && (game.startTime ?? 0) > (held.game.startTime ?? 0))) byName.set(name, spot);
        }
      }
    }
  }
  return [...byName.values()].sort((a, b) => Number(b.live) - Number(a.live) || a.name.localeCompare(b.name, 'ja'));
}

function NextRound({ data, registered }: { data: SeasonData; registered: string[] }): React.JSX.Element | null {
  const upcoming = data.cards.filter((card) => card.state === 'scheduled');
  if (upcoming.length === 0) return null;
  const title = upcoming[0].title;
  const round = upcoming.filter((card) => card.title === title);
  return (
    <div>
      <h3 className="section-mini">次の節 {title}</h3>
      <ul className="small-text plain">
        {round.map((card) => (
          <li key={card.key} className={card.teams.some((t) => registered.includes(t.id)) ? 'own' : ''}>
            {card.divisionTitle}: {card.teams[0].name} vs {card.teams[1].name}
          </li>
        ))}
      </ul>
    </div>
  );
}

function FocusCard({
  card,
  data,
  registered,
  todayCards,
  factory,
  api,
  onPlayer,
  pane,
}: {
  /** Side by side: which pane this card is in. */
  pane?: 'left' | 'right';
  card: BoardCard;
  data: SeasonData;
  registered: string[];
  todayCards: BoardCard[];
  factory: MatchesApiFactory;
  api: MatchesApi;
  onPlayer?: (player: PlayerRef) => void;
}): React.JSX.Element {
  const liveApi = useMemo(() => factory({ maxRequests: 100_000 }), [factory]);
  const [live, setLive] = useState<LiveState | null>(null);
  const [status, setStatus] = useState<LiveStatus>({ kind: 'idle' });
  const [events, setEvents] = useState<LiveEvent[]>([]);
  const [lag, setLag] = useState<number | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const ages = useRef<number[]>([]);
  const previous = useRef<LiveState | null>(null);
  const names: [string, string] = [card.teams[0].name, card.teams[1].name];

  // A card not started yet is not followed by `match/live` (n01 has nothing to say of it): its
  // start is checked every 30 s (and the board shows it once a game row exists).
  const started = useCardStart(api, card.tmid, !!card.pending);
  const following = !card.pending || started;

  // The card in progress is followed by `match/live` (tmid): 1.5 s, paused when hidden.
  const [firstTeam, secondTeam] = [card.teams[0].id, card.teams[1].id];
  useEffect(() => {
    if (card.finished || !following) return;
    const poller = new LivePoller(liveApi, { tmid: card.tmid }, {
      maxRequests: 20_000,
      onState: (state) => {
        const before = previous.current;
        const add: LiveEvent[] = [];
        const at = Date.now();
        const sideNames: [string, string] = [state.sides[0].name, state.sides[1].name];
        // スコアはカードの見出しと同じ順で (選手名は n01 の side のまま)。チームと照合できなければ出さない。
        const flip = cardFlip(state.sides, [{ id: firstTeam }, { id: secondTeam }]);
        const inCardOrder = <T,>([a, b]: readonly [T, T]): string | null => (flip === null ? null : flip ? `${b}-${a}` : `${a}-${b}`);
        if (state.leg) {
          const sameLeg = before && before.mid === state.mid && before.leg?.index === state.leg.index;
          add.push(...throwEvents(sameLeg ? before!.leg!.throws : [], state.leg.throws, sideNames, `${state.mid}:${state.leg.index}`, at));
          if (state.leg.ended && !(sameLeg && before!.leg!.ended) && (state.leg.winner === 0 || state.leg.winner === 1)) {
            add.push({ id: `${state.mid}:${state.leg.index}:end`, kind: 'leg', at, text: `Leg ${state.leg.index + 1}: ${sideNames[state.leg.winner]}` });
          }
        }
        if (state.gameEnded && !(before && before.mid === state.mid && before.gameEnded)) {
          add.push({ id: `${state.mid}:game`, kind: 'game', at, text: `${state.title.split(' ').slice(-1)[0]} 決着${flip === null ? '' : ` (${inCardOrder(state.legs)})`}` });
        }
        if (state.cardEnded && !before?.cardEnded) add.push({ id: `${state.tmid}:card`, kind: 'card', at, text: `対戦終了${flip === null ? '' : ` ${inCardOrder(state.sets)}`}` });
        // First reply: what already happened is not news.
        if (before) setEvents((held) => [...add.filter((event) => !held.some((h) => h.id === event.id)).reverse(), ...held].slice(0, 40));
        previous.current = state;
        setLive(state);
      },
      onStatus: setStatus,
      onSample: (sample) => {
        ages.current = [...ages.current.slice(-19), sample.ageMs];
        setLag(medianMs(ages.current));
      },
    });
    const onVisibility = (): void => poller.setHidden(document.visibilityState === 'hidden');
    document.addEventListener('visibilitychange', onVisibility);
    poller.setHidden(document.visibilityState === 'hidden');
    poller.start();
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      poller.stop();
    };
  }, [card.tmid, card.finished, following, liveApi, firstTeam, secondTeam]);
  // 対戦が進行中の間、画面の自動スリープを防ぐ (終了はポーラーの判定: `end_schedule`、または
  // 1 ゲームの対戦の終了)。ゲームの合間も保持し、再試行中は最後に確認した状態に従う。
  // ポーラーが取得上限 (`budget`) で止まったら解除する。
  // 開始前のカードを開いただけでは防がない (最初のゲームが始まってから)。
  useScreenWake(following && !card.finished && status.kind !== 'finished' && status.kind !== 'budget' && !(live && (live.cardEnded || (!live.isSchedule && live.gameEnded))));

  // Who plays which game (the whole card in one read): every 30 s until the card is over. A card
  // over needs no plan (its games are played or never will be).
  const cardOver = card.finished || !!(live && live.cardEnded);
  const orders = useCardOrders(api, data.season.tournamentId, cardOver ? null : card.tmid, { poll: !cardOver });

  const schedule = slotsFor(data.season, card.divisionIndex);
  const planned = useMemo(
    () => (orders.rows ? planCard(orders.rows, { tmid: card.tmid, teamIds: [card.teams[0].id, card.teams[1].id], schids: schedule.map((slot) => slot.schid) }) : null),
    // The schedule is the season's (stable) list for the division: the season and division stand for it.
    [orders.rows, card.tmid, card.teams[0].id, card.teams[1].id, data.season, card.divisionIndex],
  );
  // null: チーム ID で照合できないゲーム (Leg 数・勝者・出場者をどちらのチームにも結び付けない)。
  const flipOf = (game: GameRow): boolean | null => cardFlip(game.sides, card.teams);
  // The last live state seen of each game (by slot): a game the list does not hold yet — it lags
  // a few seconds behind, or a game ended and the next one started meanwhile — is shown from what
  // `match/live` said of it (its record), never from its plan. The list's own row wins once it has one.
  const [seen, setSeen] = useState<ReadonlyMap<string, LiveState>>(() => new Map());
  const [seenFrom, setSeenFrom] = useState<LiveState | null>(null);
  if (live !== seenFrom) {
    setSeenFrom(live);
    if (live?.schid && live.tmid === card.tmid) setSeen((map) => (map.get(live.schid!) === live ? map : new Map(map).set(live.schid!, live)));
  }
  const bySchid = new Map(card.games.map((game) => [game.schid, game]));
  for (const [schid, state] of seen) {
    const row = bySchid.get(schid);
    // Over once n01 says so, or once the card has moved on to another game — then its result is not
    // known (the last legs seen may not be the last ones): no legs, no winner until the list has it.
    const ended = state.gameEnded;
    const movedOn = !ended && live !== null && live.mid !== state.mid;
    const unknown = (base: GameRow): GameRow => ({ ...base, finished: true, sides: base.sides.map((sideRow) => ({ ...sideRow, legsWon: null })) as GameRow['sides'] });
    if (row) {
      // The list's row of the same game still in progress, while n01 has said it ended (or moved on):
      // its end, with the final legs when n01 said them and each side is matched by its team id.
      // Another game (a replay) keeps the list's row.
      if (row.mid !== state.mid || row.finished || (!ended && !movedOn)) continue;
      if (movedOn) {
        bySchid.set(schid, unknown(row));
        continue;
      }
      const legsFor = (teamId: string): number | null => (state.sides[0].teamId === teamId ? state.legs[0] : state.sides[1].teamId === teamId ? state.legs[1] : null);
      const sides = row.sides.map((sideRow) => ({ ...sideRow, legsWon: legsFor(sideRow.teamId) })) as GameRow['sides'];
      bySchid.set(schid, sides.some((sideRow) => sideRow.legsWon === null) ? unknown(row) : { ...row, finished: true, sides });
      continue;
    }
    const recorded = gameRowOfLive(state);
    bySchid.set(schid, movedOn ? unknown(recorded) : { ...recorded, finished: ended });
  }
  const currentSchid = live && !live.gameEnded ? live.schid : card.current?.schid ?? null;
  // The game picked before it started has started: it is followed again (its live view, then the
  // card's next game as usual). Another game starting leaves the pick alone.
  if (picked !== null && live && !live.gameEnded && live.schid === picked) setPicked(null);
  const selected = picked ?? currentSchid ?? card.games[card.games.length - 1]?.schid ?? schedule[0]?.schid ?? null;
  // ハリマル (観戦リアクション): 同じ状態を渡すだけ (取得は増やさない)。2 カード表示では左 (主たる対象) だけ。
  // ライブに追従している間だけ (別のゲームを選んで開いている間は渡さない。ゲームの終了・対戦の終了も追従のまま渡す)。
  const harimaruSource = useHarimaruLive(pane === 'right' || (picked !== null && picked !== live?.schid) ? null : 'watch-live', live, data.season, status);
  const selectedGame = selected ? bySchid.get(selected) ?? null : null;
  // Legs won per card side; `null` for a game whose result is not known (left before its end was seen).
  const legsOf = (game: GameRow | undefined): [number, number] | null =>
    !game || flipOf(game) === null ? null : game.sides.every((sideRow) => sideRow.legsWon === null) && game.finished ? null : flipOf(game) ? [game.sides[1].legsWon ?? 0, game.sides[0].legsWon ?? 0] : [game.sides[0].legsWon ?? 0, game.sides[1].legsWon ?? 0];

  // Card score: n01's live count when there is one (it includes the game just won), else the board's.
  const liveFlip = liveFlipOf(live, card.teams);
  // 対戦全体の獲得ゲーム: n01 の公式結果 → 両チームを照合できるライブの獲得セット数 → League Order の集計。
  // 集計にチームと照合できない終了ゲームがあれば null (集計未確定: 確定スコアとしても、順位予測にも使わない)。
  const incomplete = [...bySchid.values()].some((game) => game.finished && flipOf(game) === null);
  const won: [number, number] | null =
    officialScore(data.cards, card) ?? (live?.isSchedule && liveFlip !== null ? (liveFlip ? [live.sets[1], live.sets[0]] : [live.sets[0], live.sets[1]]) : incomplete ? null : card.won);

  // Estimate: season win rates per kind (without this card's games), the game in progress by its
  // legs; and the same estimate after each game so far (カード勝率の推移).
  const { chance, seasonGames } = slotChances(data.season, data.cards, data.games, [card.teams[0].id, card.teams[1].id], new Set(card.games.map((game) => game.mid)), schedule);
  // The games' results as shown (the list, with what the live states have said of their ends).
  const results = [...bySchid.values()].flatMap((game) => {
    const winner = game.finished ? gameWinner(game) : null;
    const flip = flipOf(game);
    return winner === null || flip === null || !game.schid ? [] : [{ schid: game.schid, winner: (flip ? 1 - winner : winner) as 0 | 1, endedAt: game.updateTime }];
  });
  const liveGame =
    live && live.schid && !live.gameEnded && live.limitLeg && liveFlip !== null
      ? { schid: live.schid, legs: (liveFlip ? [live.legs[1], live.legs[0]] : [live.legs[0], live.legs[1]]) as [number, number], need: live.limitLeg }
      : null;
  const trail = outlookTrail(schedule, chance, results, liveGame);
  const outlook = trail[trail.length - 1].outlook;
  // 一部の試合だけから予測しない (試合一覧が読み込み中・失敗・上限で打ち切り)。
  const gap = seasonGamesGap(data);

  // Standings if every card of this division today ended as it stands.
  const group = data.standings?.find((entry) => entry.divisionIndex === card.divisionIndex);
  const divisionCards = data.cards.filter((entry) => entry.divisionIndex === card.divisionIndex);
  const reproduction = group ? checkReproduction(data.season.pointRule, group, divisionCards) : null;
  const ending =
    group && reproduction?.ok
      ? // The card shown counts once it has started (by its live state too, before the board has it).
        (todayCards.some((entry) => entry.tmid === card.tmid) || (card.games.length === 0 && !live) ? todayCards : [...todayCards, card])
          .filter((entry) => entry.divisionIndex === card.divisionIndex)
          .flatMap((entry) => {
            const official = data.cards.find((c) => c.lsid === entry.lsid && c.divisionIndex === entry.divisionIndex);
            if (!official || official.official) return [];
            // 集計未確定の対戦は null: そのスコアでは予測しない (引き分けや未実施として扱わない)。
            const score = entry.tmid === card.tmid ? won : entry.incomplete ? null : entry.won;
            return [{ card: official, score: score && (official.teams[0].id === entry.teams[0].id ? score : ([score[1], score[0]] as [number, number])) }];
          })
      : null;
  // 獲得ゲームが集計未確定の対戦があれば、順位予測を保留する (理由を示す)。
  const standingsHeld = !!ending && ending.some((entry) => entry.score === null);
  const projected = group && ending && !standingsHeld ? projectMany(data.season.pointRule, group, ending.map((entry) => ({ card: entry.card, score: entry.score! }))) : null;

  const upcoming = schedule.filter((slot) => !bySchid.has(slot.schid) && slot.schid !== (live && !live.gameEnded ? live.schid : null));
  const minutesPerGame = (() => {
    const done = card.games.filter((game) => game.finished && game.startTime && game.updateTime);
    if (done.length === 0) return null;
    const spans = done.map((game) => (game.updateTime! / 1000 - game.startTime!) / 60).filter((m) => m > 0 && m < 120);
    return spans.length ? spans.reduce((a, b) => a + b, 0) / spans.length : null;
  })();

  // Season figures of the players (n01's own), matched within the team by exact name — only
  // when exactly one member of the team has that name; otherwise no figure at all.
  const statsSource = useMemo(() => seasonStatsSource(data.season), [data.season]);
  const stats = usePlayerStats(api, data.season.tournamentId, data.season.teamGames, statsSource);
  const levelOf = (teamId: string | null, name: string): PlayerLevel => {
    const hits = stats.kind === 'ready' && stats.unit === 'member' ? stats.value.filter((row) => row.teamId === teamId && row.name.trim() === name.trim()) : [];
    const hit = hits.length === 1 ? hits[0] : null;
    const line = hit?.line ?? null;
    return { oid: hit?.oid ?? null, name, teamId, average: line ? n01Avg3(line) : null, legs: line?.leg ?? null, legsWon: line?.winLeg ?? null };
  };
  // チームと照合できないゲームでは出さない (n01 の side の ID がどのチームか確かめられず、同姓同名で別の選手の成績になりうる)。
  const levels: [PlayerLevel[], PlayerLevel[]] | undefined =
    live && liveFlip !== null && stats.kind === 'ready' ? [live.sides[0].members.map((name) => levelOf(live.sides[0].teamId, name)), live.sides[1].members.map((name) => levelOf(live.sides[1].teamId, name))] : undefined;
  const withAverage = (teamId: string, name: string): string => {
    const average = levelOf(teamId, name).average;
    return average === null ? name : `${name} (${average.toFixed(1)})`;
  };
  const anyAverage = stats.kind === 'ready' && stats.value.length > 0;

  const liveSchid = live && !live.gameEnded ? live.schid : null;
  // No game started (nothing on the list, nothing live): a 「VS」, never a 0 - 0 score.
  const notStarted = card.games.length === 0 && !live;
  const showsLive = liveSchid !== null && selected === liveSchid;
  const liveLabel = liveSchid ? slotLabel(data.season, liveSchid) : null;
  const pct = (p: number): string => `${Math.round(p * 100)}%`;
  const selectedSlot = selected ? schedule.find((slot) => slot.schid === selected) ?? null : null;
  const planOf = (schid: string) => planStatusOf(orders, planned, schid);
  // Who plays each game, actual first: the live state, then the board's row, then the plan.
  const sideNames = (schid: string): [string[], string[]] | null => {
    if (live && live.schid === schid && (!bySchid.get(schid) || bySchid.get(schid)!.mid === live.mid || !live.gameEnded)) {
      return liveFlip === null ? [[], []] : liveFlip ? [live.sides[1].members, live.sides[0].members] : [live.sides[0].members, live.sides[1].members];
    }
    const game = bySchid.get(schid);
    if (!game) return null;
    if (flipOf(game) === null) return [[], []];
    const sides = flipOf(game) ? [game.sides[1], game.sides[0]] : [game.sides[0], game.sides[1]];
    return [sides[0].members.map((m) => m.name), sides[1].members.map((m) => m.name)];
  };
  const overview: OverviewRow[] = schedule.map((slot) => {
    const game = bySchid.get(slot.schid);
    const isLive = liveSchid !== null ? slot.schid === liveSchid : !!game && !game.finished;
    const actual = sideNames(slot.schid);
    if (actual) {
      const legs = legsOf(game);
      return {
        schid: slot.schid,
        label: slot.label,
        sides: [<NameLines key="a" names={actual[0]} />, <NameLines key="b" names={actual[1]} />],
        state: isLive ? <span className="live-tag">LIVE</span> : game?.finished ? (legs ? `${legs[0]} - ${legs[1]}／終了` : flipOf(game) === null ? '終了' : '終了 (結果を確認中)') : '進行中',
        live: isLive,
      };
    }
    const status = planOf(slot.schid);
    const plannedGame = planned?.games.get(slot.schid);
    const sideOf = (index: 0 | 1): React.JSX.Element => {
      const names = plannedNames(plannedGame, index, status);
      return names ? <NameLines key={index} names={names.map((name) => withAverage(card.teams[index].id, name))} /> : <span key={index} className="muted">—</span>;
    };
    const index = upcoming.findIndex((entry) => entry.schid === slot.schid);
    return {
      schid: slot.schid,
      label: slot.label,
      sides: [sideOf(0), sideOf(1)],
      state: cardOver ? '未実施' : `開始前・${status === 'published' ? '確定済み' : PLAN_TEXT[status]}`,
      live: false,
      note: !cardOver && minutesPerGame && index >= 0 ? `約${Math.round(minutesPerGame * (index + (card.current || liveSchid ? 1 : 0)))}分後 (推定)` : undefined,
    };
  });

  return (
    <section className="focus-card" aria-label={`${pane === 'left' ? '左: ' : pane === 'right' ? '右: ' : ''}${names[0]} 対 ${names[1]}`} data-testid="focus-card" data-pane={pane}>
      <header className="focus-head">
        <span className={registered.includes(card.teams[0].id) ? 'own' : ''}>{names[0]}</span>
        {notStarted ? (
          <strong aria-label="開始前">VS</strong>
        ) : (
          <strong aria-label={won ? `獲得ゲーム ${won[0]} 対 ${won[1]}` : '獲得ゲーム 集計未確定'}>{won ? `${won[0]} - ${won[1]}` : UNSETTLED_SCORE}</strong>
        )}
        <span className={registered.includes(card.teams[1].id) ? 'own' : ''}>{names[1]}</span>
      </header>
      {!notStarted && !won ? <UnsettledScore /> : null}
      <UnitChips
        label="ゲームの流れ"
        names={names}
        selected={selected}
        onPick={(schid) => setPicked(schid === liveSchid ? null : schid)}
        units={schedule.map((slot): MatchUnit => {
          const game = bySchid.get(slot.schid);
          const winner = game ? gameWinner(game) : null;
          const flip = game ? flipOf(game) : null;
          const cardWinner = winner !== null && flip !== null ? ((flip ? 1 - winner : winner) as 0 | 1) : null;
          // Which game is live is the poller's word (1.5 s) once it has one: the board's rows are a
          // few seconds older, and right after a game ends they still call the previous game
          // unfinished and do not hold the next one yet.
          const isLive = liveSchid !== null ? slot.schid === liveSchid : !!game && !game.finished;
          const legs = legsOf(game);
          return { key: slot.schid, label: slot.label, short: shortSlot(slot.label), legs, winner: cardWinner, live: isLive, playable: true, plan: !game && !isLive && !cardOver ? planOf(slot.schid) : undefined };
        })}
      />

      {live && !live.gameEnded && !showsLive ? (
        <LiveReturn
          onReturn={() => setPicked(null)}
          text={liveReturnText(liveLabel, live, liveFlip)}
        />
      ) : null}

      {live && !live.gameEnded ? (
        <div hidden={!showsLive}>
          {liveFlip === null ? <UnmatchedSides /> : null}
          <LiveSheet
            key={live.mid}
            api={api}
            live={live}
            title={liveLabel ?? undefined}
            harimaruSource={harimaruSource}
            levels={levels}
            onPlayer={onPlayer}
            flip={liveFlip === true}
            status={{ ...liveStatusText(status, card.finished), updated: new Date(live.updateTime).toLocaleTimeString('ja-JP') }}
          />
        </div>
      ) : null}

      {!selectedGame && !showsLive && selectedSlot ? (
        <PlannedGameView
          key={selectedSlot.schid}
          label={selectedSlot.label}
          kind={slotKindLabel(selectedSlot)}
          names={names}
          status={planOf(selectedSlot.schid)}
          game={planned?.games.get(selectedSlot.schid) ?? null}
          orders={cardOver ? null : orders}
          waiting={!cardOver}
        />
      ) : null}

      {selectedGame && !showsLive ? (
        <section className="game-block" aria-label={slotLabel(data.season, selectedGame.schid)} data-testid="game-block">
          {(() => {
            // チームと照合できないゲーム: 見出しはチーム名だけ (Leg 数・勝者なし)、詳細は n01 の順と n01 の名前で。
            const flip = flipOf(selectedGame);
            const at = (side: 0 | 1): 0 | 1 => (flip ? ((1 - side) as 0 | 1) : side);
            const w = gameWinner(selectedGame);
            return (
              <UnitHead
                label={slotLabel(data.season, selectedGame.schid)}
                state={selectedGame.finished ? 'finished' : 'live'}
                sides={flip === null ? names : [selectedGame.sides[at(0)].members.map((m) => m.name).join(' / ') || names[0], selectedGame.sides[at(1)].members.map((m) => m.name).join(' / ') || names[1]]}
                legs={flip === null ? [null, null] : [selectedGame.sides[at(0)].legsWon, selectedGame.sides[at(1)].legsWon]}
                winner={flip === null || w === null ? null : at(w)}
              />
            );
          })()}
          {flipOf(selectedGame) === null ? <UnmatchedSides /> : null}
          <GameView
            key={selectedGame.mid}
            api={api}
            mid={selectedGame.mid}
            cricket={selectedGame.matchType === 'cricket'}
            finished={selectedGame.finished && !(live && live.mid === selectedGame.mid && !live.gameEnded)}
            names={flipOf(selectedGame) === null ? n01Names(selectedGame) : names}
            flip={flipOf(selectedGame) === true}
            liveLeg={live && live.mid === selectedGame.mid && !live.gameEnded ? live.leg : null}
            openPlayedLeg
            rules={seasonRuleContext(data.season, selectedGame.schid, card.divisionIndex)}
          />
        </section>
      ) : null}

      {/* The order list sits under the game shown, not between the chips and it: on a phone the live
          leg and the points left stay on the first screen (no scrolling), as they did before. */}
      <OrderOverview
        names={names}
        rows={overview}
        selected={selected}
        onPick={(schid) => setPicked(schid === liveSchid ? null : schid)}
        orders={cardOver ? null : orders}
        footnote={
          <>
            選手名は n01 で両チームのオーダーが確定したものだけを表示します。{anyAverage ? '( ) 内はこのシーズンの平均 (n01 公式)。' : ''}
            {minutesPerGame ? '「分後」はこの対戦の終了ゲームの平均時間から計算した推定です。' : ''}
          </>
        }
      />

      {gap ? (
        <p className="muted small-text" data-testid="estimate-note">
          参考予測: — {gap}
        </p>
      ) : (
      <details className="outlook" data-testid="outlook">
        <summary data-testid="estimate">
          <span>
            参考予測: {names[0]} <strong>{pct(outlook.win)}</strong>
            {outlook.draw > 0.005 ? ` ・ 引分 ${pct(outlook.draw)}` : ''} ・ {names[1]} <strong>{pct(outlook.loss)}</strong>
          </span>
          <span className="muted small-text">推移を見る</span>
        </summary>
        <p className="muted small-text">
          このシーズンの種別勝率から計算 (このカードを除く{seasonGames < 20 ? '・データ少なめ' : ''})。
        </p>
        <CardTrail steps={trail} names={names} labelOf={(schid) => slotLabel(data.season, schid)} basis="このシーズンの種別ごとの勝率 (このカードを除く) から計算した参考値です。" />
      </details>
      )}

      {events.length > 0 ? (
        <div className="events" data-testid="events">
          <h3 className="section-mini">出来事</h3>
          <ol className="plain small-text">
            {events.slice(0, 8).map((event) => (
              <li key={event.id} className={`ev-${event.kind}`}>
                <span className="muted">{new Date(event.at).toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' })}</span> {event.text}
              </li>
            ))}
          </ol>
        </div>
      ) : null}

      {projected && !notStarted ? (
        <div className="projected-block" data-testid="live-standings">
          <h3 className="section-mini">このまま終わった場合の順位 (予測)</h3>
          <ol className="plain small-text">
            {projected.map((row) => (
              <li key={row.teamId} className={registered.includes(row.teamId) ? 'own' : ''}>
                {row.tied ? `${row.projectedPosition}位タイ` : `${row.projectedPosition}位`} {row.name} {row.projectedPoints}点
                <span className="muted">
                  {' '}
                  (公式 {row.officialRank > 0 ? `${row.officialRank}位` : '—'}
                  {row.officialRank > 0 && row.projectedPosition < row.officialRank ? ' ↑' : row.officialRank > 0 && row.projectedPosition > row.officialRank ? ' ↓' : ''})
                </span>
              </li>
            ))}
          </ol>
        </div>
      ) : standingsHeld && !notStarted ? (
        <p className="muted small-text" data-testid="standings-held">
          順位予測なし: 獲得ゲームが集計未確定の対戦があるため (n01 のデータでチームを照合できない終了ゲームがあります)。
        </p>
      ) : reproduction && !reproduction.ok ? (
        <p className="muted small-text">順位予測なし: {reproduction.reason}</p>
      ) : null}

      <p className={`small-text live-status ${status.kind}`} role="status" data-testid="live-status">
        <Icon name="refresh" size={14} />{' '}
        {card.finished
          ? 'この対戦は終了しています'
          : notStarted
            ? '開始前 ・ 開始を 30 秒ごとに確認中 (画面が非表示の間は停止)'
          : status.kind === 'polling'
            ? '自動更新中'
            : status.kind === 'paused-hidden'
              ? '画面が非表示のため一時停止中'
              : status.kind === 'retrying'
                ? `取得エラー: ${status.message} (${Math.round(status.retryInMs / 1000)}秒後に再試行・表示は前回の値)`
                : status.kind === 'finished'
                  ? '終了しました'
                  : '接続中…'}
        {live ? ` ・ n01 更新 ${new Date(live.updateTime).toLocaleTimeString('ja-JP')}` : ''}
        {lag !== null ? ` ・ 遅れ 約${(lag / 1000).toFixed(1)}秒 (実測)` : ''}
      </p>
    </section>
  );
}
