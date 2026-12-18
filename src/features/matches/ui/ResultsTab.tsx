import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Icon } from '../../../components/icons';
import { useAppStore } from '../../../state/appStore';
import type { MatchesApi } from '../api';
import type { CardGame, MatchCard } from '../cards';
import { CARD_STATE_LABELS, cardScore, cardWithLive, liveSuperseded, slotKindLabel } from '../cards';
import type { LiveState } from '../parse';
import { fixtureDate, slotsFor } from '../parse';
import { checkReproduction, projectStandings } from '../standings';
import { headToHead, linkOrder, percent, teamProfile } from '../insights';
import type { WatchLink } from '../watchLink';
import { closeWatchLink, pushWatchLink, replaceWatchLink, watchLinkUrl } from '../watchLink';
import type { SeasonData } from './useMatchContext';
import { formatClock, formatRate, seasonGamesGap } from './useMatchContext';
import { LiveReturn, MatchBar, MatchHead, UNSETTLED_SCORE, UnitChips, UnitHead, UnmatchedSides, UnsettledScore, liveFlip, liveReturnText, n01Names, useCardLive } from './MatchParts';
import { useScreenWake } from './useScreenWake';
import { LiveSheet } from './LiveSheet';
import { liveStatusText } from './MatchSheet';
import type { MatchUnit } from './MatchParts';
import { shortSlot } from './CardTrail';
import { GameView } from './GameView';
import { seasonRuleContext } from '../../arrange/matchRules';
import { Highlights } from './Highlights';
import { CardTrail } from './CardTrail';
import { outlookTrail, slotChances } from '../cardTrail';
import type { HighlightFocus } from './Highlights';
import { useHarimaruLive } from '../../harimaru/useHarimaruLive';
import { PLAN_TEXT, isFixtureToday, orderTmidOf, planCard } from '../plannedOrders';
import { useCardOrders, useCardStart } from './useCardOrders';
import { NameLines, OrderOverview, PlannedGameView, planStatusOf, plannedNames } from './PlannedParts';
import type { OverviewRow } from './PlannedParts';

/**
 * 日程・結果. The next round to be played comes first (the cards still to come are one tap away,
 * not under every result), then the played rounds newest first, then the rest of the schedule.
 * Registered teams are highlighted. A card opens the match center in place: the card is in the
 * address, so the browser's back button — and 「一覧に戻る」 — return to the list where it was
 * left (filter, position, focus on the card).
 */

type Filter = 'registered' | 'all' | number;

const STRUCTURE_LABEL: Record<string, string> = { SINGLES: 'Singles', DOUBLES: 'Doubles', TRIOS: 'Trios', GALLON: 'Gallon', TEAM: 'Team', UNKNOWN: '不明' };

interface Round {
  title: string;
  date: ReturnType<typeof fixtureDate>;
  cards: MatchCard[];
  played: boolean;
}

export function ResultsTab({
  data,
  registered,
  api,
  onTeam,
  link = null,
  base = {},
}: {
  data: SeasonData;
  registered: string[];
  api: MatchesApi;
  onTeam: (teamId: string) => void;
  /** What the address points at: its card is the one shown. */
  link?: WatchLink | null;
  /** The league and season every link made here starts from. */
  base?: WatchLink;
}): React.JSX.Element {
  const [filter, setFilter] = useState<Filter>(registered.length ? 'registered' : 'all');
  const openKey = link?.card ?? null;
  const card = openKey ? data.cards.find((entry) => entry.key === openKey) ?? null : null;

  const rounds = useMemo(() => {
    const visible = data.cards.filter((entry) =>
      filter === 'registered' ? entry.teams.some((team) => registered.includes(team.id)) : filter === 'all' ? true : entry.divisionIndex === filter,
    );
    const groups = new Map<string, MatchCard[]>();
    for (const entry of visible) {
      const key = entry.title || entry.divisionTitle;
      groups.set(key, [...(groups.get(key) ?? []), entry]);
    }
    const list: Round[] = [...groups.entries()].map(([title, cards]) => ({
      title,
      date: fixtureDate(title),
      cards: [...cards].sort((a, b) => Number(b.teams.some((t) => registered.includes(t.id))) - Number(a.teams.some((t) => registered.includes(t.id))) || a.divisionIndex - b.divisionIndex),
      played: cards.some((entry) => entry.state !== 'scheduled'),
    }));
    // Played rounds newest first; the rounds still to come in schedule order.
    return { played: list.filter((round) => round.played).reverse(), todo: list.filter((round) => !round.played) };
  }, [data.cards, filter, registered]);

  // The list as it was left: position and the card that was opened.
  const left = useRef<{ key: string; y: number } | null>(null);
  const wasOpen = useRef<string | null>(openKey);
  useLayoutEffect(() => {
    const before = wasOpen.current;
    wasOpen.current = openKey;
    if (openKey) {
      // The detail starts at its top, whatever the list's position was.
      if (before !== openKey) window.scrollTo(0, 0);
      return;
    }
    if (!before) return;
    const row = document.querySelector<HTMLElement>(`[data-card-key="${CSS.escape(before)}"]`);
    if (left.current?.key === before) window.scrollTo(0, left.current.y);
    else row?.scrollIntoView({ block: 'center' });
    row?.focus({ preventScroll: true });
    left.current = null;
  }, [openKey]);

  const open = (key: string): void => {
    left.current = { key, y: window.scrollY };
    pushWatchLink({ ...base, card: key });
  };
  const back = (): void => closeWatchLink(Object.keys(base).length ? base : null);

  if (card) return <MatchCenter key={card.key} card={card} data={data} registered={registered} api={api} onBack={back} onTeam={onTeam} link={link} base={base} />;

  const section = (round: Round, id?: string): React.JSX.Element => (
    <section key={round.title} className="round" id={id}>
      <h3 className="section-mini">
        {round.title}
        {round.date && !round.title.includes(`${round.date.month}月`) ? ` (${round.date.month}/${round.date.day})` : ''}
      </h3>
      <ul className="match-list">
        {round.cards.map((entry) => (
          <li key={entry.key}>
            <CardRow card={entry} registered={registered} onOpen={() => open(entry.key)} />
          </li>
        ))}
      </ul>
    </section>
  );
  const [next, ...later] = rounds.todo;
  const empty = rounds.played.length === 0 && rounds.todo.length === 0;

  return (
    <div className="results" data-testid="results-tab">
      {openKey ? (
        <div className="notice warn" role="alert" data-testid="card-not-found">
          <Icon name="alert" size={18} />
          <span className="grow small-text">リンクの対戦カードは、このシーズンの公開データに見つかりませんでした。下の一覧から選んでください。</span>
          <button type="button" className="btn small" onClick={() => replaceWatchLink(Object.keys(base).length ? base : null)}>
            一覧を表示
          </button>
        </div>
      ) : null}
      <div className="chip-row" role="radiogroup" aria-label="表示する対戦">
        {registered.length ? (
          <button type="button" className="chip" role="radio" aria-checked={filter === 'registered'} onClick={() => setFilter('registered')}>
            登録チーム
          </button>
        ) : null}
        <button type="button" className="chip" role="radio" aria-checked={filter === 'all'} onClick={() => setFilter('all')}>
          すべて
        </button>
        {data.season.divisions.map((division) => (
          <button key={division.index} type="button" className="chip" role="radio" aria-checked={filter === division.index} onClick={() => setFilter(division.index)}>
            {division.title}
          </button>
        ))}
      </div>
      {empty ? <p className="muted small-text">表示する対戦カードがありません。</p> : null}
      {next ? (
        <div className="next-round" data-testid="next-round">
          <p className="next-round-head">
            <span className="kicker">次の対戦</span>
            {later.length > 0 ? (
              <button
                type="button"
                className="linklike small-text"
                onClick={() => {
                  const target = document.getElementById('results-later');
                  target?.scrollIntoView({ block: 'start', behavior: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
                  target?.querySelector<HTMLElement>('button')?.focus({ preventScroll: true });
                }}
              >
                その後の日程 ({later.length} 節) へ
              </button>
            ) : null}
          </p>
          {section(next)}
        </div>
      ) : null}
      {rounds.played.length > 0 && next ? <h3 className="list-divider">結果 (新しい順)</h3> : null}
      {rounds.played.map((round) => section(round))}
      {later.length > 0 ? (
        <div id="results-later" className="results-later">
          <h3 className="list-divider">その後の日程</h3>
          {later.map((round) => section(round))}
        </div>
      ) : null}
    </div>
  );
}

function CardRow({ card, registered, onOpen }: { card: MatchCard; registered: string[]; onOpen: () => void }): React.JSX.Element {
  const score = cardScore(card);
  return (
    <button type="button" className={`match-row state-${card.state}`} onClick={onOpen} data-testid="match-card" data-card-key={card.key}>
      <span className="match-teams">
        <span className={registered.includes(card.teams[0].id) ? 'own' : ''}>{card.teams[0].name}</span>
        <span className="match-score">{score ? (score.score ? `${score.score[0]} - ${score.score[1]}` : UNSETTLED_SCORE) : 'vs'}</span>
        <span className={registered.includes(card.teams[1].id) ? 'own' : ''}>{card.teams[1].name}</span>
      </span>
      {card.state !== 'scheduled' ? (
        <span className="mini-flow" aria-hidden="true">
          {card.games.map((game) => (
            <i key={game.slot.schid} className={game.winner === 0 ? 'a' : game.winner === 1 ? 'b' : game.state === 'live' ? 'live' : ''} />
          ))}
        </span>
      ) : null}
      <span className="match-tags">
        <span className={`tag state-${card.state}`}>{CARD_STATE_LABELS[card.state]}</span>
        {score?.source === 'counted' ? <span className="tag">ゲーム数は League Order の集計</span> : score?.source === 'incomplete' ? <span className="tag">獲得ゲームは集計未確定</span> : null}
        <span className="muted small-text">{card.divisionTitle}</span>
      </span>
    </button>
  );
}

/** The name of a card's game by its slot id (「シングルス1」), the id itself when unknown. */
function slotLabelOf(card: MatchCard, schid: string | null): string {
  return card.games.find((entry) => entry.slot.schid === schid)?.slot.label ?? schid ?? '';
}

function MatchCenter({
  card: listed,
  data,
  registered,
  api,
  onBack,
  onTeam,
  link,
  base,
}: {
  card: MatchCard;
  data: SeasonData;
  registered: string[];
  api: MatchesApi;
  onBack: () => void;
  onTeam: (teamId: string) => void;
  link: WatchLink | null;
  base: WatchLink;
}): React.JSX.Element {
  // A card in progress is followed as on the live tab (match/live by tmid): the game being played
  // shows its live scoreboard, and an earlier game opened meanwhile offers ライブに戻る. What the
  // live states say (the next game, a game or the card ending, n01's score) is laid over the
  // season's list, which is read less often: the card never goes back to the list's older state.
  // A late reply of a game whose slot the list shows replayed (another mid, older than the list's
  // row) is dropped by the poller itself: not shown, not used as `since`, not taken as the end.
  //
  // A card none of whose games the list holds (開始前) has no `tmid` from a game row: n01's form of
  // it is used. Dated today (JST), its start is checked every 30 s; once a game is seen it is
  // followed as a card in progress.
  const tmid = orderTmidOf(listed);
  const [openedAt] = useState(() => Date.now());
  const today = !listed.official && data.season.status !== 40 && isFixtureToday(listed.title, openedAt);
  // A card of today not followed yet: before its first game (scheduled), or between two games when
  // the list was read (every game finished, no result yet) — the next game's start is caught too.
  const started = useCardStart(api, tmid, (listed.state === 'scheduled' || listed.state === 'unrecorded') && today);
  const following = listed.state === 'live' || started;
  const { live: polled, status } = useCardLive(api, following ? tmid : null, (state) => !liveSuperseded(listed, state));
  // 対戦が進行中の間、画面の自動スリープを防ぐ (ライブタブと同じく、終了はポーラーの判定に従う。
  // ポーラーが取得上限 `budget` で止まったら解除する)。開始前のカードを開いただけでは防がない。
  useScreenWake(following && status.kind !== 'finished' && status.kind !== 'budget' && !(polled && (polled.cardEnded || (!polled.isSchedule && polled.gameEnded))));
  const [states, setStates] = useState<ReadonlyMap<string, LiveState>>(() => new Map());
  const [statesFrom, setStatesFrom] = useState<LiveState | null>(null);
  if (polled !== statesFrom) {
    setStatesFrom(polled);
    if (polled?.schid) setStates((map) => (map.get(polled.schid!) === polled ? map : new Map(map).set(polled.schid!, polled)));
  }
  const card = useMemo(() => cardWithLive(listed, states, polled), [listed, states, polled]);
  // The orders of the games still to come (one read for the card): every 30 s while the card is
  // played today, once otherwise (a later round). None once the card has n01's result or is over.
  // Over: n01's result, the card's end seen live, or played on another day and left without a
  // result (its games not played will not be: no plan, no 「開始待ち」).
  const cardOver = !!card.official || !!(polled && polled.cardEnded) || (listed.state === 'unrecorded' && !today && !following);
  const wantsOrders = !cardOver && card.games.some((entry) => entry.state === 'notPlayed');
  const orders = useCardOrders(api, data.season.tournamentId, wantsOrders ? tmid : null, { poll: wantsOrders && (following || today) });
  const planned = useMemo(
    () => (orders.rows ? planCard(orders.rows, { tmid, teamIds: [listed.teams[0].id, listed.teams[1].id], schids: listed.games.map((entry) => entry.slot.schid) }) : null),
    [orders.rows, tmid, listed],
  );
  // A late live state of a game the list has gone past (its slot replayed) is neither shown nor
  // followed: the list's newer game is.
  const live = polled && !liveSuperseded(listed, polled) ? polled : null;
  // The same view as every other match (MatchParts): the games as chips on top, the chosen game
  // under them — on a phone and on a PC alike. Opened on the game a link names, else the game
  // being played, else the last one played.
  const playable = card.games.filter((entry) => entry.game);
  // Any game of the card can be linked and opened, played or not.
  const linked = link?.game && card.games.some((entry) => entry.slot.schid === link.game) ? link.game : null;
  const liveSchid = live && !live.gameEnded && !live.cardEnded ? live.schid : null;
  // Followed (no game in the link): the game the live state is about — being played, or the last
  // one played once it is over — else the game the list has in progress, else the last played.
  const followed = live?.schid && playable.some((entry) => entry.slot.schid === live.schid) ? live.schid : null;
  const fallback = liveSchid ?? followed ?? (playable.find((entry) => entry.state === 'live') ?? playable[playable.length - 1])?.slot.schid ?? card.games[0]?.slot.schid ?? null;
  const game = linked ?? fallback;
  // ハリマル (観戦リアクション): 表示している状態を渡すだけ (取得は増やさない)。ライブに追従している間だけ
  // (リンクで別のゲームを開いている間は渡さない)。
  const harimaruSource = useHarimaruLive(linked !== null && linked !== live?.schid ? null : 'watch-results', live, data.season, status);
  const [focus, setFocus] = useState<HighlightFocus | null>(null);
  const names: [string, string] = [card.teams[0].name, card.teams[1].name];
  const here: WatchLink = { ...base, card: card.key };
  const setGame = (schid: string | null): void => replaceWatchLink(schid ? { ...here, game: schid } : here);
  // The game opened before it started has started: it is followed (the link drops the game), so
  // the view goes on to the card's next game as usual. Another game starting leaves it alone.
  const linkedNowLive = linked !== null && linked === liveSchid;
  useEffect(() => {
    if (linkedNowLive) replaceWatchLink({ ...base, card: listed.key });
  }, [linkedNowLive, base, listed.key]);
  const openHighlight = (next: HighlightFocus): void => {
    setGame(next.schid);
    setFocus(next);
    // The sheet renders once the game's (memoised) throws are read: wait for the marked row.
    const behavior: ScrollBehavior = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';
    const show = (tries: number): void => {
      const row = document.querySelector(`#game-${CSS.escape(next.schid)} tr.marked`);
      if (row) row.scrollIntoView({ block: 'center', behavior });
      else if (tries < 60) requestAnimationFrame(() => show(tries + 1));
      else document.getElementById(`game-${next.schid}`)?.scrollIntoView({ block: 'start', behavior });
    };
    requestAnimationFrame(() => show(0));
  };
  const score = cardScore(card);
  const chosen = game ? (playable.find((entry) => entry.slot.schid === game) ?? null) : null;
  const chosenSlot = game ? (card.games.find((entry) => entry.slot.schid === game) ?? null) : null;
  const planOf = (schid: string) => planStatusOf(orders, planned, schid);
  const overview: OverviewRow[] = card.games.map((entry) => {
    const isLive = liveSchid !== null ? entry.slot.schid === liveSchid : entry.state === 'live';
    if (entry.game) {
      return {
        schid: entry.slot.schid,
        label: entry.slot.label,
        sides: [<NameLines key="a" names={entry.members[0]} />, <NameLines key="b" names={entry.members[1]} />],
        state: isLive ? <span className="live-tag">LIVE</span> : entry.state === 'finished' ? `${entry.legs[0] ?? '—'} - ${entry.legs[1] ?? '—'}／終了` : '進行中',
        live: isLive,
      };
    }
    const status = planOf(entry.slot.schid);
    const plannedGame = planned?.games.get(entry.slot.schid);
    const sideOf = (index: 0 | 1): React.JSX.Element => {
      const names = plannedNames(plannedGame, index, status);
      return names ? <NameLines key={index} names={names} /> : <span key={index} className="muted">—</span>;
    };
    return {
      schid: entry.slot.schid,
      label: entry.slot.label,
      sides: [sideOf(0), sideOf(1)],
      state: cardOver ? '未実施' : `開始前・${status === 'published' ? '確定済み' : PLAN_TEXT[status]}`,
      live: false,
    };
  });
  const showsLive = live !== null && !live.gameEnded && game === liveSchid;
  const side = (entry: CardGame, index: 0 | 1): React.JSX.Element => (
    <>
      {entry.members[index].join(' / ') || names[index]}
      {entry.rate[index] !== null ? <span className="rate muted small-text">{formatRate(entry.rate[index])}</span> : null}
    </>
  );
  return (
    <div className="match-center" data-testid="match-detail">
      <MatchBar backLabel="一覧に戻る" onBack={onBack} link={watchLinkUrl(game && linked ? { ...here, game } : here)} />
      <MatchHead
        sides={[
          <button key="a" type="button" className={`linklike${registered.includes(card.teams[0].id) ? ' own' : ''}`} onClick={() => onTeam(card.teams[0].id)}>
            {names[0]}
          </button>,
          <button key="b" type="button" className={`linklike${registered.includes(card.teams[1].id) ? ' own' : ''}`} onClick={() => onTeam(card.teams[1].id)}>
            {names[1]}
          </button>,
        ]}
        score={score ? (score.score ? `${score.score[0]} - ${score.score[1]}` : UNSETTLED_SCORE) : 'vs'}
        scoreLabel={score?.source === 'incomplete' ? '獲得ゲーム 集計未確定' : undefined}
        note={
          <>
            {card.title} ・ {card.divisionTitle} ・ {card.official ? '公式結果 (n01)' : CARD_STATE_LABELS[card.state]}
            {card.officialAvg[0] !== null ? ` ・ 平均 ${formatRate(card.officialAvg[0])} / ${formatRate(card.officialAvg[1])}` : ''} ・ 更新 {formatClock(card.updatedAt)}
            {data.season.url ? (
              <>
                {' ・ '}
                <a href={data.season.url} target="_blank" rel="noreferrer noopener">
                  n01 のシーズンページを開く
                </a>
              </>
            ) : null}
          </>
        }
      />
      {score?.source === 'incomplete' ? <UnsettledScore /> : null}
      <UnitChips
        label="ゲーム"
        names={names}
        selected={game}
        onPick={(schid) => {
          setFocus(null);
          // The game being played is followed (no game in the link), as on the live tab.
          setGame(schid === liveSchid ? null : schid);
        }}
        units={card.games.map((entry): MatchUnit => ({
          key: entry.slot.schid,
          label: entry.slot.label,
          short: shortSlot(entry.slot.label),
          legs: entry.state === 'notPlayed' ? null : entry.legs,
          winner: entry.winner,
          live: liveSchid !== null ? entry.slot.schid === liveSchid : entry.state === 'live',
          playable: true,
          plan: !entry.game && entry.slot.schid !== liveSchid && !cardOver ? planOf(entry.slot.schid) : undefined,
        }))}
      />
      <OrderOverview
        names={names}
        rows={overview}
        selected={game}
        onPick={(schid) => {
          setFocus(null);
          setGame(schid === liveSchid ? null : schid);
        }}
        orders={wantsOrders ? orders : null}
        footnote="選手名は、終了・進行中のゲームは実際の出場者、開始前のゲームは n01 で両チームのオーダーが確定したものです。"
      />
      {live && liveSchid && !showsLive ? (
        <LiveReturn
          onReturn={() => {
            setFocus(null);
            setGame(null);
          }}
          text={liveReturnText(slotLabelOf(card, liveSchid), live, liveFlip(live, card.teams))}
        />
      ) : null}
      {showsLive && live ? (
        <section className="game-panel" aria-label={`${slotLabelOf(card, live.schid)} の詳細`} data-testid="game-panel">
          {liveFlip(live, card.teams) === null ? <UnmatchedSides /> : null}
          <LiveSheet key={live.mid} api={api} live={live} flip={liveFlip(live, card.teams) === true} harimaruSource={harimaruSource} title={slotLabelOf(card, live.schid)} status={{ ...liveStatusText(status, card.state !== 'live'), updated: new Date(live.updateTime).toLocaleTimeString('ja-JP') }} />
        </section>
      ) : chosen ? (
        <section className="game-panel" id={`game-${chosen.slot.schid}`} aria-label={`${chosen.slot.label} の詳細`} data-testid="game-panel">
          <UnitHead label={chosen.slot.label} kind={slotKindLabel(chosen.slot)} state={chosen.state === 'live' ? 'live' : 'finished'} sides={[side(chosen, 0), side(chosen, 1)]} legs={chosen.legs} winner={chosen.winner} />
          {chosen.flip === null ? <UnmatchedSides /> : null}
          <GameView
            key={`${chosen.slot.schid}:${focus?.schid === chosen.slot.schid ? `${focus.leg}:${focus.n01Side}:${focus.round}` : 'game'}`}
            api={api}
            mid={chosen.game!.mid}
            cricket={chosen.slot.matchType === 'cricket'}
            finished={chosen.game!.finished}
            names={chosen.flip === null ? n01Names(chosen.game!) : [chosen.members[0].join(' / ') || names[0], chosen.members[1].join(' / ') || names[1]]}
            flip={chosen.flip === true}
            focus={focus?.schid === chosen.slot.schid ? focus : null}
            openPlayedLeg
            rules={seasonRuleContext(data.season, chosen.slot.schid, card.divisionIndex)}
          />
        </section>
      ) : chosenSlot ? (
        <PlannedGameView
          key={chosenSlot.slot.schid}
          label={chosenSlot.slot.label}
          kind={slotKindLabel(chosenSlot.slot)}
          names={names}
          status={planOf(chosenSlot.slot.schid)}
          game={planned?.games.get(chosenSlot.slot.schid) ?? null}
          orders={wantsOrders ? orders : null}
          waiting={!cardOver}
        />
      ) : (
        <p className="muted small-text">このカードには、まだ記録のあるゲームがありません。</p>
      )}
      <Highlights card={card} api={api} onOpen={openHighlight} />
      <MatchTrail card={card} data={data} />
      <Insights card={card} data={data} registered={registered} />
    </div>
  );
}

function Insights({ card, data, registered }: { card: MatchCard; data: SeasonData; registered: string[] }): React.JSX.Element {
  const store = useAppStore();
  const link = useMemo(() => {
    for (const order of store.teamOrders) {
      const linked = linkOrder(order, card);
      if (linked) return linked;
    }
    return null;
  }, [store.teamOrders, card]);
  const a = teamProfile(data.season, data.cards, data.games, card.teams[0].id);
  const b = teamProfile(data.season, data.cards, data.games, card.teams[1].id);
  // 一部の試合だけから種別勝率・平均を出さない (公式の戦績・直接対戦はそのまま)。
  const gap = seasonGamesGap(data);
  const structures = gap ? [] : [...new Set([...Object.keys(a.byStructure), ...Object.keys(b.byStructure)])];
  const h2h = headToHead([data.season], { tournamentId: card.tournamentId, ourId: card.teams[0].id, theirId: card.teams[1].id, ourName: card.teams[0].name, theirName: card.teams[1].name });
  const group = data.standings?.find((entry) => entry.divisionIndex === card.divisionIndex);
  const check = group ? checkReproduction(data.season.pointRule, group, data.cards.filter((entry) => entry.divisionIndex === card.divisionIndex)) : null;
  const games = slotsFor(data.season, card.divisionIndex).length;
  const [first, setFirst] = useState(Math.ceil(games / 2));
  return (
    <section className="intel" aria-label="League Order の分析">
      <h3 className="intel-title">
        <Icon name="spark" size={16} /> League Order の分析 <span className="muted small-text">(独自計算 ・ n01 公式値ではありません)</span>
      </h3>
      {link ? (
        <div className="intel-block" data-testid="intel-prediction">
          <h4>保存したオーダーの予測と実績</h4>
          <p className="small-text">
            「{link.orderTitle}」 推定勝率 {link.matchWin !== null ? `${Math.round(link.matchWin * 100)}%` : '—'} → {link.actual === 'W' ? '勝ち' : link.actual === 'L' ? '負け' : link.actual === 'D' ? '引き分け' : '未確定'}
          </p>
          <ul className="small-text">
            {link.games.map((entry, index) => (
              <li key={index} className={entry.surprise ? 'surprise' : ''}>
                {entry.slotLabel}: 予測 {entry.predicted !== null ? `${Math.round(entry.predicted * 100)}%` : '—'} / 実績 {entry.actual === 'W' ? '勝ち' : entry.actual === 'L' ? '負け' : '—'}
                {entry.surprise ? ' ・ 予測と大きく異なる' : ''}
              </li>
            ))}
          </ul>
          {link.hints.map((hint) => (
            <p key={hint} className="small-text">
              {hint}
            </p>
          ))}
        </div>
      ) : null}
      <div className="intel-block" data-testid="intel-opponent">
        <h4>両チームのシーズン成績 ({data.season.title})</h4>
        <div className="table-scroll">
          <table className="compare small-text">
            <thead>
              <tr>
                <th scope="col">{a.name}</th>
                <th scope="col" />
                <th scope="col">{b.name}</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td className="num">
                  {a.cards.w}勝{a.cards.d}分{a.cards.l}敗
                </td>
                <th scope="row" className="center">
                  対戦 (公式)
                </th>
                <td className="num">
                  {b.cards.w}勝{b.cards.d}分{b.cards.l}敗
                </td>
              </tr>
              {structures.map((structure) => (
                <tr key={structure}>
                  <td className="num">{percent(a.byStructure[structure])}</td>
                  <th scope="row" className="center">
                    {STRUCTURE_LABEL[structure] ?? structure} 勝率
                  </th>
                  <td className="num">{percent(b.byStructure[structure])}</td>
                </tr>
              ))}
              <tr>
                <td className="num">{gap ? '—' : formatRate(a.singles01)}</td>
                <th scope="row" className="center">
                  Singles 01 平均
                </th>
                <td className="num">{gap ? '—' : formatRate(b.singles01)}</td>
              </tr>
            </tbody>
          </table>
        </div>
        {gap ? (
          <p className="small-text muted" data-testid="intel-games-note">
            {gap}種別勝率・平均は表示しません。
          </p>
        ) : null}
        <p className="small-text" data-testid="intel-h2h">
          このシーズンの直接対戦 (公式): {h2h.length ? h2h.map((row) => `${row.ours}-${row.theirs}`).join(' ・ ') : 'なし'}
        </p>
      </div>
      {!card.official && group && check ? (
        <div className="intel-block" data-testid="intel-whatif">
          <h4>この対戦の結果を仮定した順位 (予測)</h4>
          {check.ok ? (
            <>
              <label className="small-text row" style={{ gap: 8 }}>
                {a.name} の獲得ゲーム
                <input type="range" min={0} max={games} value={first} onChange={(event) => setFirst(Number(event.target.value))} aria-valuetext={`${first} 対 ${games - first}`} />
                <strong>
                  {first} - {games - first}
                </strong>
              </label>
              <ol className="plain small-text">
                {projectStandings(data.season.pointRule, group, card, [first, games - first]).map((row) => (
                  <li key={row.teamId} className={registered.includes(row.teamId) ? 'own' : ''}>
                    {row.tied ? `${row.projectedPosition}位タイ` : `${row.projectedPosition}位`} {row.name} {row.projectedPoints}点
                    <span className="muted"> (公式 {row.officialRank > 0 ? `${row.officialRank}位` : '—'} {row.officialPoints}点)</span>
                  </li>
                ))}
              </ol>
              <p className="muted small-text">勝ち点は n01 の公式勝ち点を同じ規則で再現できることを確認済み。同点の順位は n01 の規則によります。</p>
            </>
          ) : (
            <p className="muted small-text">{check.reason}</p>
          )}
        </div>
      ) : null}
    </section>
  );
}

function MatchTrail({ card, data }: { card: MatchCard; data: SeasonData }): React.JSX.Element | null {
  const gap = seasonGamesGap(data);
  const steps = useMemo(() => {
    if (gap) return null;
    const exclude = new Set(card.games.flatMap((entry) => (entry.game ? [entry.game.mid] : [])));
    const schedule = slotsFor(data.season, card.divisionIndex);
    const { chance } = slotChances(data.season, data.cards, data.games, [card.teams[0].id, card.teams[1].id], exclude, schedule);
    const results = card.games.flatMap((entry) => (entry.winner !== null && entry.game?.finished ? [{ schid: entry.slot.schid, winner: entry.winner, endedAt: entry.game.updateTime }] : []));
    return outlookTrail(schedule, chance, results);
  }, [card, data, gap]);
  const labels = new Map(card.games.map((entry) => [entry.slot.schid, entry.slot.label]));
  if (!steps)
    return (
      <p className="muted small-text" data-testid="card-trail-note">
        勝率の推移 (予測): — {gap}
      </p>
    );
  return (
    <CardTrail
      steps={steps}
      names={[card.teams[0].name, card.teams[1].name]}
      labelOf={(schid) => labels.get(schid) ?? schid}
      basis="このシーズンの種別ごとの勝率 (このカードを除く) から計算した参考値で、結果の説明ではありません。"
    />
  );
}
