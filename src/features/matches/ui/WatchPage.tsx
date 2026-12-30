import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Card, Sheet, onTabListKeyDown } from '../../../components/ui';
import { Icon } from '../../../components/icons';
import { SPLIT_QUERY, useMediaQuery } from '../../../components/useMediaQuery';
import { useAppStore } from '../../../state/appStore';
import type { WatchSettings } from '../../../domain/types';
import type { Page } from '../../../navigation';
import { KNOWN_LEAGUES } from '../../../integrations/n01/leagueRegistry';
import { defaultSeasonId, isBeforeStart, previousSeasons, seasonNote, seasonStatusLabel } from '../../../integrations/n01/seasonResolver';
import type { N01TournamentSummary } from '../../../integrations/n01/types';
import type { SeasonDocument } from '../parse';
import type { MatchesApi } from '../api';
import { checkReproduction, roundMovement } from '../standings';
import { percent, playerForms, slotUsage, teamProfile } from '../insights';
import { useMatchesApiFactory } from '../environment';
import type { MatchesApiFactory } from '../environment';
import { shortTitles } from '../titles';
import type { WatchLink } from '../watchLink';
import { closeWatchLink, currentWatchDepth, pushWatchLink, replaceWatchLink, returnToWatchEntry, shareLinkUrl, takeRequestedWatchDraw, takeRequestedWatchTab, useWatchLink, watchLinkUrl } from '../watchLink';
import type { SeasonData } from './useMatchContext';
import { formatClock, formatRate, seasonGamesGap, seasonStatsSource, usePlayerStats, useRegisteredTeamMap, useSeasonData, useSeasons } from './useMatchContext';
import { RankingFooter, RankingSearch, matchesQuery, rankThenSearch } from './rankingList';
import { ColumnLabel, SORTS, allColumns, defaultColumns, knownSort, sortAscending, sortLabel as labelOfSort, sortValue } from './statsColumns';
import type { SortId } from './statsColumns';
import { LeaguePicker } from './LeaguePicker';
import type { SavedTarget } from './LeaguePicker';
import { watchName, watchNameText, type WatchName } from '../watchName';
import { LiveTab } from './LiveTab';
import type { PlayerRef } from './LiveTab';
import { ResultsTab } from './ResultsTab';
import { SetMatchPage } from './SetMatchPage';
import { WatchShown } from './useScreenWake';
import { BracketPath, NowView, TournamentHub } from './CompetitionViews';
import type { CompetitionMatch } from '../competition';
import { PlayerCard } from './PlayerCard';
import { PlayerPage } from './PlayerPage';
import { shortSlot } from './CardTrail';
import { ListCoverage } from './ListCoverage';
import { BrowseLinks, BrowseView, startBrowse } from './BrowseView';
import { FollowedView } from './FollowedView';
import type { BrowseCategory } from '../browse';
import { browseLabel } from '../browse';
import { useMoneyball } from '../../moneyball/useMoneyball';
import { useCumulativeMoneyball } from '../../moneyball/useCumulative';
import { isTeamLeague, useEloAvailable } from '../../moneyball/useEloAvailable';
import { MoneyballSection, MoneyballStats } from '../../moneyball/ui/MoneyballViews';
import type { EloScope } from '../../moneyball/ui/MoneyballViews';

/**
 * 観戦 (WATCH): one page for any n01 league, with or without a team. Four tabs —
 * ライブ / 試合・結果 / 順位 / スタッツ — over one season's data, read once per visit.
 * Registered teams (登録チーム) are highlighted, sorted first and one chip away.
 *
 * What is open — a card, a game — is also in the address (`watchLink`): a copied link opens the
 * same card in a new tab or after a reload, and the browser's back button returns to the list.
 */

export type WatchTab = 'live' | 'results' | 'standings' | 'stats';


/** The tab last shown in this session (the 観戦 tab of the bottom bar reopens it). */
let rememberedTab: WatchTab = 'live';
export function lastWatchTab(): WatchTab {
  return rememberedTab;
}

/** 観戦対象の選択画面を中央のダイアログにする幅 (これ未満は全画面)。 */
const PICKER_DIALOG_QUERY = '(min-width: 1024px)';

const TABS: [WatchTab, string][] = [
  ['live', 'ライブ'],
  ['results', '試合・結果'],
  ['standings', '順位'],
  ['stats', 'スタッツ'],
];

/** What the player ranking is filtered and sorted by: kept while the tabs are switched. */
export interface StatsView {
  query: string;
  /** A chip's sort or a column header's (`SORT_DEFS`). */
  sort: SortId;
  /** The header was pressed again: worst first. The ranks stay best = 1. */
  reverse?: boolean;
  division: number | 'all';
  qualified: boolean;
  /** 全て表示: every figure of n01's stats table, not only the main five. */
  allColumns: boolean;
}
// Every player n01 lists is shown by default; the minimum legs is a filter the viewer turns on.
const STATS_VIEW: StatsView = { query: '', sort: 'avg', reverse: false, division: 'all', qualified: false, allColumns: false };

export default function WatchPage({ initialTab, onNavigate }: { initialTab: WatchTab; onNavigate?: (page: Page) => void }): React.JSX.Element {
  const store = useAppStore();
  const factory = useMatchesApiFactory();
  const link = useWatchLink();
  // What to watch: an opened link, else the last choice, else the active team's league.
  const fallback: WatchSettings | null = store.activeTeam?.n01 ? { kind: 'league', id: store.activeTeam.n01.leagueId, title: store.activeTeam.n01.leagueTitle } : null;
  const stored = store.settings.watch ?? fallback;
  const [hubTitle, setHubTitle] = useState<{ id: string; title: string } | null>(null);
  const linkedId = link?.league ?? link?.tournament ?? null;
  const target = useMemo<WatchSettings | null>(() => {
    if (!linkedId || linkedId === stored?.id) return stored;
    if (link?.league) return { kind: 'league', id: link.league, title: KNOWN_LEAGUES.find((entry) => entry.leagueId === link.league)?.title ?? link.league };
    return { kind: 'tournament', id: linkedId, title: hubTitle?.id === linkedId ? hubTitle.title : '大会' };
  }, [linkedId, link?.league, stored, hubTitle]);
  const league = target?.kind === 'league' ? target : null;
  // 表示名: ID が一致する正式名 (大会文書・保存・チーム連携・よく使われるリーグ) だけを使い、なければ ID と分かる形 (U-06)。
  // 新しい取得はしない。保存は変えない。
  const teamLeagues = store.teams.flatMap((team) => (team.n01 ? [{ leagueId: team.n01.leagueId, leagueTitle: team.n01.leagueTitle }] : []));
  const nameOf = (entry: WatchSettings): WatchName => watchName(entry, { hub: hubTitle, saved: store.settings.watch, teamLeagues });
  const shownName = target ? nameOf(target) : null;
  const shownText = shownName ? watchNameText(shownName) : '';
  const [refresh, setRefresh] = useState(0);
  const api = useMemo(() => factory(), [factory, refresh]);
  // 別の対象に移ったら、前の対象で使った通信回数を引き継がない (読み取りの effect より先に数え直す)。
  useEffect(() => api.renewBudget(), [api, target?.id]);
  const seasons = useSeasons(league ? api : null, league?.id ?? null);
  const [tournamentId, setTournamentId] = useState<string | null>(link?.season ?? null);
  // Another league: its own current season — unless a link names the season.
  const shownTarget = useRef(target?.id);
  // 観戦の対象・アドレスが変わるたび (観戦を離れたときも) 数える: 部門一覧の遅れた応答が、その後の移動を上書きしないように。
  const moves = useRef(0);
  useEffect(
    () => () => {
      moves.current += 1;
    },
    [target?.id, link],
  );
  useEffect(() => {
    if (shownTarget.current === target?.id) return;
    shownTarget.current = target?.id;
    setTournamentId(link?.season ?? null);
  }, [target?.id, link?.season]);
  useEffect(() => {
    if (link?.season) setTournamentId(link.season);
  }, [link?.season]);
  // 開催中、なければ最新の終了 (準備中・受付中・作成中は開催中と扱わない)。選んだ・リンクで指定したシーズンはそのまま。
  const current = seasons.kind === 'ready' ? defaultSeasonId(seasons.value) : null;
  const tdid = league ? (tournamentId ?? current) : null;
  useEffect(() => api.renewBudget(), [api, tdid]);
  const listed = seasons.kind === 'ready' ? seasons.value.find((entry) => entry.tournamentId === tdid) : undefined;
  // 開催前 (準備中・受付中・リーグ表作成中) は、日程・試合・順位を読まない (確定していないものを出さない)。
  const data = useSeasonData(tdid ? api : null, tdid, listed ? isBeforeStart(listed.status) : false);
  const [tab, setTabState] = useState<WatchTab>(() => {
    const requested = takeRequestedWatchTab();
    return link?.card ? 'results' : (link?.tab ?? requested ?? initialTab);
  });
  // A link naming its tab (スタッツへの共有・再読み込み・戻る / 進む) shows it.
  useEffect(() => {
    if (link?.tab && !link.card) setTabState(link.tab);
  }, [link?.tab, link?.card]);
  useEffect(() => {
    rememberedTab = tab;
  }, [tab]);
  // A link to a card (pasted into the address bar, or the browser's forward button) shows it.
  useEffect(() => {
    if (link?.card) setTabState('results');
  }, [link?.card]);
  const [picking, setPicking] = useState(false);
  const wideDialog = useMediaQuery(PICKER_DIALOG_QUERY);
  const changeButton = useRef<HTMLButtonElement>(null);
  // 選んだ対象が別の形 (リーグ ↔ 大会) だと「変更」は作り直され、シートが戻す先がなくなる: そのときは新しい「変更」へ。
  const wasPicking = useRef(false);
  useEffect(() => {
    if (wasPicking.current && !picking && (document.activeElement === document.body || document.activeElement === null)) {
      // 「変更」がない画面 (一覧・注目選手) へ移ったときは、移った先の「戻る」へ。
      const back = [...document.querySelectorAll<HTMLElement>('.watch .browse-back')].find((element) => element.offsetParent !== null);
      (changeButton.current ?? back)?.focus({ preventScroll: true });
    }
    wasPicking.current = picking;
  }, [picking]);
  // ブラウザの戻る・進むで画面が変わったら閉じる (一覧などの上に残さない)。アドレスの置き換え (ライブの追従) では閉じない。
  useEffect(() => {
    if (!picking) return;
    const close = (): void => setPicking(false);
    window.addEventListener('popstate', close);
    return () => window.removeEventListener('popstate', close);
  }, [picking]);
  // 「いま n01 で進行中」: also in the address while a game opened from it is shown (`now`).
  const [now, setNow] = useState(link?.now === '1');
  useEffect(() => {
    if (link?.now === '1') setNow(true);
  }, [link?.now]);
  // n01 公式メニューの一覧 (n01オンライン・n01トーナメント・n01リーグ): アドレスの `b`。
  const browse = link?.browse ?? null;
  // 注目選手の試合: アドレスの `f=1` (そこから開いた試合は `f=1&m=…`)。
  const followedList = link?.followed === '1';
  // 一覧から開いた大会・リーグ: その画面から一覧に戻れる (戻ると一覧の状態を復元する)。
  // `depth`: the history entry the competition opened on (cards and games may be pushed on top).
  const [fromBrowse, setFromBrowse] = useState<{ category: BrowseCategory; id: string; depth: number } | null>(null);
  const [team, setTeam] = useState<string | null>(null);
  const [statsView, setStatsView] = useState<StatsView>(STATS_VIEW);
  // 一覧・検索から選んだ大会 (リーグ配下の大会を含む): 対戦表を表示できれば「試合・結果」タブ (対戦表) で開く。
  // リンクから開いたとき・通常のリーグ・利用者がタブを選んだあとは、これまでどおり。
  const [drawRequest] = useState(takeRequestedWatchDraw);
  const wantDraw = useRef<string | null>(drawRequest);
  const onDraw = (id: string) => (available: boolean): void => {
    if (wantDraw.current !== id) return;
    wantDraw.current = null;
    if (available && !gameMid) setTabState('results');
  };
  const season = data.kind === 'ready' ? data.value.season : null;
  // A league's event that is not played as a league table (an open tournament kept under a
  // league, as JDO's are: brackets, round robins): shown with the tournament views.
  // シーズン本体の状態を優先し、欠けていれば一覧の状態 (どちらも n01 の値、推測で補わない)。
  const notStarted = league !== null && season !== null && isBeforeStart(season.status ?? listed?.status ?? null);
  const bracketEvent = league !== null && season !== null && !notStarted && season.divisions.length === 0 ? season : null;
  // Elo+ はチーム戦のリーグ戦だけ (リーグ名でなくデータで判定): 開催前・個人戦・ディビジョンのない大会・別のリーグのシーズンには出さない。
  const { available: moneyball, saved: savedElo } = useEloAvailable(league?.id ?? null, tdid, !league || notStarted || (season === null && isBeforeStart(listed?.status ?? null)) || bracketEvent ? false : data.kind === 'ready' ? isTeamLeague(data.value, league.id) : null, data.kind === 'loading' || (data.kind === 'ready' && !!data.value.pending));
  // スタッツの切替 (公式スタッツ｜Elo+)。アドレスには載せない。
  const [eloChosen, setEloChosen] = useState(false);
  const elo = moneyball && eloChosen;
  const failure = seasons.kind === 'error' ? seasons.message : data.kind === 'error' ? data.message : null;
  // 通算に入るシーズンの数 (読み終えるまで分からない)。1 つだけなら通算は出さず、今シーズンだけにする。
  const seasonKey = `${league?.id}|${tdid}`;
  const [counted, setCounted] = useState<{ key: string; n: number } | null>(null);
  const onlySeason = (seasons.kind === 'ready' && tdid !== null && previousSeasons(seasons.value, tdid, 1).length === 0 && !(savedElo.cumulative && !savedElo.season)) || (failure !== null && savedElo.season && !savedElo.cumulative);
  const seasonCount = counted?.key === seasonKey ? counted.n : onlySeason ? 1 : null;
  // Elo+ の範囲: 初めは通算 (直近の最大 4 シーズン)。アドレスには載せない。
  const [chosenScope, setEloScope] = useState<EloScope>('cumulative');
  const eloScope = seasonCount === 1 ? 'season' : chosenScope;
  const cumulative = elo && tab === 'stats' && eloScope === 'cumulative';
  // 別のリーグを見たあとは、公式スタッツから。
  useEffect(() => {
    setEloChosen(false);
    setEloScope('cumulative');
  }, [league?.id]);
  const teamMap = useRegisteredTeamMap(season);
  const registered = useMemo(() => [...teamMap.keys()], [teamMap]);
  const [player, setPlayer] = useState<PlayerRef | null>(null);
  const openPlayer = (next: PlayerRef): void => {
    setTeam(null);
    setPlayer(next);
  };
  // Team and member ids belong to one season: nothing chosen in another season is carried over.
  useEffect(() => {
    setTeam(null);
    setPlayer(null);
    setStatsView(STATS_VIEW);
  }, [tdid]);
  const cumulativeView = useCumulativeMoneyball({
    enabled: moneyball && cumulative,
    leagueId: league?.id ?? null,
    tournamentId: tdid,
    data: data.kind === 'ready' ? data.value : null,
    seasons: seasons.kind === 'ready' ? seasons.value : null,
    failure,
    api,
  });
  const shownSeasons = cumulativeView.result?.cumulative?.seasons.length;
  useEffect(() => {
    // 保存した 1 季だけの通算を見せている間は、今シーズンに替えない (そちらの保存がなければ何も出せない)。
    if (shownSeasons && !(shownSeasons === 1 && cumulativeView.isStale)) setCounted({ key: seasonKey, n: shownSeasons });
  }, [seasonKey, shownSeasons, cumulativeView.isStale]);
  const moneyballView = useMoneyball({
    // 通算を見ているあいだは、今シーズン分は読まない (選手カードを別の画面から開いたときだけ読む)。
    enabled: moneyball && ((tab === 'stats' && elo && !cumulative) || (player !== null && !cumulative)),
    leagueId: league?.id ?? null,
    tournamentId: tdid,
    data: data.kind === 'ready' ? data.value : null,
    failure,
    api,
  });
  // Elo+ で保存した結果を出せている間は、取得エラー (赤) を重ねない: 保存日時の案内 1 本にする (再取得は上の更新ボタン)。
  const restored = tab === 'stats' && elo && (cumulative ? cumulativeView : moneyballView).isStale;
  // アドレスのチーム (`e`、選手ページでないとき): 次戦の相手などをリンクで開いたチーム。
  const linkedTeam = league && link?.team && !link.player && !link.mid ? link.team : null;
  const sheetTeam = linkedTeam ?? team;
  const closeTeam = (): void => {
    if (linkedTeam) closeWatchLink(base);
    setTeam(null);
  };

  // Where a link made from this screen starts: the league and its season, or the tournament.
  const base = useMemo<WatchLink>(
    () => (now || !target ? {} : league ? { league: league.id, ...(tdid ? { season: tdid } : {}) } : { tournament: target.id }),
    [now, target, league, tdid],
  );
  const titles = useRef(new Map<string, string>());
  const gameMid = link?.mid ?? null;
  const openGame = (mid: string, title?: string): void => {
    if (title) titles.current.set(mid, title);
    if (!gameMid) remember();
    const next: WatchLink = { ...base, ...(link?.card ? { card: link.card, ...(link.game ? { game: link.game } : {}) } : {}), mid };
    if (gameMid) replaceWatchLink(next);
    else pushWatchLink(next);
  };
  // A game opened from 「いま n01 で進行中」 (個別の試合・注目選手): a page of its own, its match followed by `scid`.
  const openNowGame = (mid: string, title?: string): void => {
    if (title) titles.current.set(mid, title);
    if (!gameMid) remember();
    pushWatchLink({ now: '1', mid });
  };
  const closeNowGame = (): void => closeWatchLink({ now: '1' });
  const nowPage = now && gameMid && link?.now === '1';
  // A game opened from n01オンライン: the same page, back to that list.
  const browseGame = browse === 'online' && gameMid !== null;
  const followedGame = followedList && gameMid !== null;
  const openFollowed = (): void => {
    setPicking(false);
    setNow(false);
    pushWatchLink({ followed: '1' });
  };
  const openFollowedGame = (mid: string, title?: string): void => {
    if (title) titles.current.set(mid, title);
    if (!gameMid) remember();
    pushWatchLink({ followed: '1', mid });
  };
  const openBrowseGame = (mid: string, title?: string): void => {
    if (title) titles.current.set(mid, title);
    if (!gameMid) remember();
    pushWatchLink({ browse: 'online', mid });
  };
  const openBrowse = (category: BrowseCategory, keyword?: string): void => {
    setPicking(false);
    setNow(false);
    startBrowse(category, keyword);
    pushWatchLink({ browse: category });
  };
  const pickFromBrowse = (next: WatchSettings, category: BrowseCategory): void => {
    wantDraw.current = next.id;
    store.updateSettings({ watch: next });
    if (next.kind === 'tournament') setHubTitle({ id: next.id, title: next.title });
    setNow(false);
    // A new history entry: the browser's back (and the button) returns to the list.
    pushWatchLink(next.kind === 'league' ? { league: next.id } : { tournament: next.id });
    setFromBrowse({ category, id: next.id, depth: currentWatchDepth() });
  };
  const backToBrowse =
    fromBrowse && target && fromBrowse.id === target.id && !now && !browse ? (
      <button type="button" className="btn ghost small" onClick={() => returnToWatchEntry(fromBrowse.depth, { browse: fromBrowse.category })} data-testid="back-to-browse">
        <Icon name="chevronLeft" size={16} /> {browseLabel(fromBrowse.category)} の一覧に戻る
      </button>
    ) : null;
  const closeGame = (): void => closeWatchLink(link?.card ? { ...base, card: link.card, ...(link.game ? { game: link.game } : {}) } : Object.keys(base).length ? base : null);

  const setTab = (next: WatchTab): void => {
    // The chosen match belongs to the tab it was opened on.
    if (gameMid) replaceWatchLink(base);
    // A link that names its tab keeps naming the one shown (a reload stays on it).
    else if (link?.tab && link.league) replaceWatchLink({ ...base, tab: next });
    wantDraw.current = null;
    setTabState(next);
  };
  const pick = (next: WatchSettings, listed = false): void => {
    // ID・リンクを直接入力したときは、リンクから開いたときと同じく従来のタブのまま。
    wantDraw.current = listed ? next.id : null;
    if (link) replaceWatchLink(null);
    store.updateSettings({ watch: next });
    setPicking(false);
    setNow(false);
  };
  const changeSeason = (next: string): void => {
    if (link) replaceWatchLink(league ? { league: league.id, season: next, ...(link.tab ? { tab } : {}) } : null);
    setTournamentId(next);
  };
  // A game, from wherever it is opened (a league's results, a competition, a link, the search):
  // a page of its own, the same everywhere (SetMatchPage) — never a sheet, never beside a list.
  // What it was opened from stays mounted underneath, hidden, so its tab, chosen round and scroll
  // position are there again on the way back.
  const matchPage = gameMid !== null && !nowPage && !browseGame && !followedGame;
  // A game's page over a list (kept underneath, hidden): it opens at its top with the keyboard
  // focus on it; the way back lands where the list was left, focus on what opened the game.
  // 選手ページ (`p`): リーグのシーズンの中で、試合を開いていないとき。
  const playerOid = league && link?.player && !gameMid ? link.player : null;
  const pageOpen = matchPage || !!nowPage || browseGame || followedGame || !!playerOid;
  const hubScroll = useRef(0);
  const opener = useRef<HTMLElement | null>(null);
  const remember = (): void => {
    hubScroll.current = window.scrollY;
    opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  };
  const wasPageOpen = useRef(pageOpen);
  useLayoutEffect(() => {
    if (wasPageOpen.current === pageOpen) return;
    wasPageOpen.current = pageOpen;
    if (typeof window.scrollTo === 'function') window.scrollTo(0, pageOpen ? 0 : hubScroll.current);
    if (!pageOpen && opener.current?.isConnected) opener.current.focus({ preventScroll: true });
  }, [pageOpen]);
  const [hubMatches, setHubMatches] = useState<{ matches: readonly CompetitionMatch[]; labels: ReadonlyMap<string, string> } | null>(null);
  const bracket =
    matchPage && gameMid && hubMatches ? (
      <BracketPath matches={hubMatches.matches} labels={hubMatches.labels} mid={gameMid} onOpen={(match) => openGame(match.games[0].mid, `${match.names[0]} vs ${match.names[1]}`)} />
    ) : null;
  const gamePage = matchPage ? (
    <SetMatchPage
      mid={gameMid}
      factory={factory}
      onBack={closeGame}
      onShown={(mid) => replaceWatchLink({ ...base, mid })}
      backLabel={target ? `${shownText} に戻る` : '観戦に戻る'}
      shareUrl={(mid) => watchLinkUrl({ ...base, mid })}
      extra={bracket}
    />
  ) : null;
  const openPlayerPage = (oid: string, teamId: string | null): void => {
    setPlayer(null);
    remember();
    pushWatchLink({ ...base, player: oid, ...(teamId ? { team: teamId } : {}) });
  };
  const playerPage =
    playerOid && league && data.kind === 'ready' && data.value.season.tournamentId === tdid && !bracketEvent && !notStarted ? (
      <PlayerPage
        key={`${tdid}:${playerOid}`}
        data={data.value}
        api={api}
        leagueId={league.id}
        leagueTitle={league.title}
        oid={playerOid}
        linkTeam={link?.team ?? null}
        shareUrl={shareLinkUrl({ league: league.id, ...(tdid ? { season: tdid } : {}), player: playerOid, ...(link?.team ? { team: link.team } : {}) })}
        onBack={() => closeWatchLink({ ...base, tab: 'stats' })}
        onSearch={() => replaceWatchLink({ ...base, tab: 'stats' })}
        onPlayer={(oid, teamId) => replaceWatchLink({ ...base, player: oid, ...(teamId ? { team: teamId } : {}) })}
        onGame={(mid, title) => {
          titles.current.set(mid, title);
          pushWatchLink({ ...base, mid });
        }}
      />
    ) : null;
  // 表示中・この端末に保存中・チームの連携リーグを区別して並べる (リンクで開いただけの対象を保存済みと書かない)。保存の仕様は変えない。
  const savedWatch = store.settings.watch ?? null;
  const saved: SavedTarget[] = [];
  for (const entry of [target, savedWatch, fallback]) {
    if (!entry || saved.some((held) => held.target.kind === entry.kind && held.target.id === entry.id)) continue;
    const isSaved = savedWatch?.kind === entry.kind && savedWatch.id === entry.id;
    const isLinked = fallback?.kind === entry.kind && fallback.id === entry.id;
    const notes = [isSaved ? 'この端末に保存中' : null, isLinked ? `チーム「${store.activeTeam?.name ?? ''}」の連携リーグ` : null].filter((note): note is string => note !== null);
    const name = nameOf(entry);
    // 選んだら保存される: 仮の名前 (「大会」) ではなく、確認できた正式名か ID を渡す。
    saved.push({ target: { ...entry, title: name.name }, name, note: notes.length ? notes.join(' ・ ') : 'この端末には保存していません' });
  }
  // A phone or tablet: the whole screen; a large screen: a dialog in the middle (U-07・U-14).
  const pickerSheet = picking ? (
    <Sheet title="観戦するリーグ・大会を選ぶ" onClose={() => setPicking(false)} variant={wideDialog ? 'modal' : 'sheet'} className="watch-picker">
      <LeaguePicker
        onPick={pick}
        current={target?.id}
        saved={saved}
        onMatch={(mid) => {
          setPicking(false);
          openGame(mid);
        }}
        onBrowse={openBrowse}
        onFollowed={openFollowed}
      />
    </Sheet>
  ) : null;

  if (followedList) {
    return (
      <div className="watch" data-testid="watch-page">
        {followedGame && gameMid ? (
          <SetMatchPage
            mid={gameMid}
            factory={factory}
            onBack={() => closeWatchLink({ followed: '1' })}
            onShown={(mid) => replaceWatchLink({ followed: '1', mid })}
            backLabel="注目選手の試合に戻る"
            shareUrl={(mid) => watchLinkUrl({ followed: '1', mid })}
          />
        ) : null}
        <div className="watch-keep" hidden={pageOpen}>
          <WatchShown shown={!pageOpen}>
            <FollowedView factory={factory} backLabel={target ? `${shownText} に戻る` : '戻る'} onBack={() => closeWatchLink(null)} onGame={openFollowedGame} />
          </WatchShown>
        </div>
      </div>
    );
  }

  if (browse) {
    return (
      <div className="watch" data-testid="watch-page">
        {browseGame && gameMid ? (
          <SetMatchPage
            mid={gameMid}
            factory={factory}
            onBack={() => closeWatchLink({ browse: 'online' })}
            onShown={(mid) => replaceWatchLink({ browse: 'online', mid })}
            backLabel={`${browseLabel('online')} の一覧に戻る`}
            shareUrl={(mid) => watchLinkUrl({ browse: 'online', mid })}
          />
        ) : null}
        <div className="watch-keep" hidden={pageOpen}>
          <WatchShown shown={!pageOpen}>
            <BrowseView
              category={browse}
              factory={factory}
              current={target?.id ?? null}
              backLabel={target ? `${shownText} に戻る` : '戻る'}
              onBack={() => closeWatchLink(null)}
              onCategory={(next) => replaceWatchLink({ browse: next })}
              onTournament={(item) => pickFromBrowse({ kind: 'tournament', id: item.tdid, title: item.title || item.tdid }, 'tournament')}
              onLeague={(item) => pickFromBrowse({ kind: 'league', id: item.lgid, title: item.title || item.lgid }, 'league')}
              onGame={openBrowseGame}
            />
          </WatchShown>
        </div>
        {pickerSheet}
      </div>
    );
  }

  if (!target || now) {
    return (
      <div className="watch" data-testid="watch-page">
        {nowPage && gameMid ? (
          <SetMatchPage mid={gameMid} factory={factory} onBack={closeNowGame} onShown={(mid) => replaceWatchLink({ now: '1', mid })} shareUrl={(mid) => watchLinkUrl({ now: '1', mid })} />
        ) : (
          gamePage
        )}
        <div className="watch-keep" hidden={pageOpen}>
        <WatchShown shown={!pageOpen}>
        {target ? (
          <button
            type="button"
            className="btn ghost small"
            onClick={() => {
              if (link?.now) replaceWatchLink(null);
              setNow(false);
            }}
          >
            <Icon name="chevronLeft" size={16} /> {shownText} に戻る
          </button>
        ) : null}
        {now ? (
          <>
            <BrowseLinks onBrowse={openBrowse} onFollowed={openFollowed} />
            <NowView factory={factory} onCompetition={(id, title) => pick({ kind: 'tournament', id, title }, true)} onGame={openNowGame} />
          </>
        ) : (
          <Card title="観戦するリーグ・大会を選ぶ">
            <LeaguePicker onPick={pick} onMatch={(mid) => openGame(mid)} onBrowse={openBrowse} onFollowed={openFollowed} />
          </Card>
        )}
        </WatchShown>
        </div>
      </div>
    );
  }

  const noteOf = (entry: N01TournamentSummary): string => {
    const note = seasonNote(entry, Date.now());
    return note ? ` (${note})` : '';
  };
  const seasonTitles = seasons.kind === 'ready' ? shortTitles(seasons.value.map((entry) => entry.title)) : null;
  const chosenSeason = seasons.kind === 'ready' ? (seasons.value.find((entry) => entry.tournamentId === tdid) ?? null) : null;
  const changeLabel = `見るものを変更 (現在 ${shownText})`;
  // What is watched, in words, and the control that changes it — apart from the season (U-06).
  const bar = (
    <div className="watch-head" data-testid="watch-head">
      <div className="watch-current">
        <div className="watch-current-text">
          <span className="watch-kind">{league ? 'リーグ' : '大会'}</span>
          <h2 className="watch-target-name" data-testid="watch-target-name" title={shownText}>
            {shownName?.idOnly ? (
              <>
                <span className="watch-id-mark">ID</span> {shownName.name}
              </>
            ) : (
              shownName?.name
            )}
          </h2>
        </div>
        <button type="button" className="btn small watch-change" ref={changeButton} onClick={() => setPicking(true)} aria-label={changeLabel}>
          変更
        </button>
        <button type="button" className="btn small icon watch-refresh" onClick={() => setRefresh((n) => n + 1)} aria-label="最新の情報を取得">
          <Icon name="refresh" size={16} />
        </button>
      </div>
      {league ? (
        // The closed selector shows a short name (the part that tells the seasons apart); the
        // list it opens keeps every full title.
        <label className="season-pick">
          <span className="season-pick-caption" aria-hidden="true">
            シーズン
          </span>
          <span className="season-pick-label" aria-hidden="true" data-testid="season-label">
            {chosenSeason ? `${seasonTitles?.get(chosenSeason.title) ?? chosenSeason.title}${noteOf(chosenSeason)}` : seasons.kind === 'error' ? '取得エラー' : seasons.kind === 'ready' ? (tdid ?? '—') : '読み込み中…'}
          </span>
          <Icon name="chevronDown" size={14} />
          <select aria-label="シーズン" value={tdid ?? ''} onChange={(event) => changeSeason(event.target.value)} disabled={seasons.kind !== 'ready'}>
            {seasons.kind === 'ready' ? (
              <>
                {tdid && !chosenSeason ? <option value={tdid}>{tdid}</option> : null}
                {seasons.value.map((entry) => (
                  <option key={entry.tournamentId} value={entry.tournamentId}>
                    {entry.title}
                    {noteOf(entry)}
                  </option>
                ))}
              </>
            ) : (
              <option value="">{seasons.kind === 'error' ? '取得エラー' : '読み込み中…'}</option>
            )}
          </select>
        </label>
      ) : null}
    </div>
  );
  const tabs = (
    <div className="segmented" role="tablist" aria-label="表示" onKeyDown={onTabListKeyDown}>
      {TABS.map(([key, label]) => (
        <button
          key={key}
          type="button"
          role="tab"
          id={`watch-tab-${key}`}
          aria-controls="watch-panel"
          aria-selected={tab === key}
          tabIndex={tab === key ? 0 : -1}
          onClick={() => setTab(key)}
        >
          {label}
        </button>
      ))}
    </div>
  );
  const panel = { role: 'tabpanel', id: 'watch-panel', 'aria-labelledby': `watch-tab-${tab}`, className: 'watch-panel' } as const;


  if (target.kind === 'tournament') {
    return (
      <div className="watch" data-testid="watch-page">
        {gamePage}
        <div className="watch-keep" hidden={matchPage}>
        <WatchShown shown={!matchPage}>
        {backToBrowse}
        {bar}
        {tabs}
        <div {...panel}>
          <TournamentHub
            key={`${target.id}:${refresh}`}
            api={api}
            factory={factory}
            tdid={target.id}
            tab={tab}
            onGame={openGame}
            link={{ tournament: target.id }}
            onTitle={(title) => setHubTitle((held) => (held?.id === target.id && held.title === title ? held : { id: target.id, title }))}
            onMatches={(matches, labels) => setHubMatches({ matches, labels })}
            onDraw={onDraw(target.id)}
            onLeague={(leagueId) => {
              // リーグ名は部門の一覧 (リーグ画面が読むものと同じ、1 回だけ) から。読めなければ ID。
              const at = moves.current;
              void api
                .seasons(leagueId)
                .then((result) => result.league.title || leagueId)
                .catch(() => leagueId)
                .then((title) => {
                  // 読んでいる間に観戦を離れた・ほかの大会や試合へ移った (戻ってきた場合も) なら、上書きしない。
                  if (moves.current !== at) return;
                  store.updateSettings({ watch: { kind: 'league', id: leagueId, title } });
                  pushWatchLink({ league: leagueId, season: target.id });
                });
            }}
          />
        </div>
        <BrowseLinks onBrowse={openBrowse} onFollowed={openFollowed} />
        </WatchShown>
        </div>
        {pickerSheet}
      </div>
    );
  }

  return (
    <div className="watch" data-testid="watch-page">
      {gamePage}
      {playerPage}
      <div className="watch-keep" hidden={matchPage || !!playerPage}>
      <WatchShown shown={!matchPage && !playerPage}>
      {backToBrowse}
      {bar}
      {tabs}
      <div {...panel}>
        {tab === 'stats' && moneyball ? (
          <div className="segmented moneyball-toggle" role="group" aria-label="スタッツの種類">
            <button type="button" aria-pressed={!elo} onClick={() => setEloChosen(false)}>
              公式スタッツ
            </button>
            <button type="button" aria-pressed={elo} onClick={() => setEloChosen(true)}>
              Elo+
            </button>
          </div>
        ) : null}
        {seasons.kind === 'error' && !restored ? <Retry message={seasons.message} onRetry={() => setRefresh((n) => n + 1)} /> : null}
        {data.kind === 'loading' && seasons.kind !== 'error' ? (
          <p className="muted small-text" role="status">
            <span className="spinner" aria-hidden="true" /> n01 から読み込み中…
          </p>
        ) : null}
        {data.kind === 'error' && !restored ? <Retry message={data.message} onRetry={() => setRefresh((n) => n + 1)} /> : null}
        {/* 開催前のシーズン: n01 が公開しているシーズンの情報だけ (日程・試合・順位・成績は確定していないので出さない)。 */}
        {notStarted && season ? (
          <PreStartSeason season={season} listed={listed} />
        ) : bracketEvent ? (
          <TournamentHub
            key={`${bracketEvent.tournamentId}:${refresh}`}
            api={api}
            factory={factory}
            tdid={bracketEvent.tournamentId}
            tab={tab}
            onGame={openGame}
            link={base}
            onMatches={(matches, labels) => setHubMatches({ matches, labels })}
            onDraw={onDraw(target.id)}
          />
        ) : data.kind === 'ready' ? (
          <>
            {/* Elo+ は n01 公式データではなく独自算出: 「公式データ」の行は出さず、画面の高さを残す (360×800 で 1 位を画面内に)。 */}
            {tab !== 'live' && !(tab === 'stats' && elo) ? (
              <p className="muted small-text matches-meta">
                n01 公式データ ・ 取得 {formatClock(data.fetchedAt)}
                {registered.length ? ` ・ 登録チーム ${registered.map((id) => data.value.season.teams.get(id)).join('・')}` : ''}
              </p>
            ) : null}
            {/* 途中のページで止まった一覧は上限の案内ではなく、取得エラー (再試行) として出す。 */}
            <ListCoverage state={{ truncated: data.value.truncated && !data.value.gamesError, unreadable: data.value.unreadableGames, unsure: data.value.unsureGames, unsureReason: data.value.unsureReason }} kind="season" />
            {/* 日程・試合一覧はスタッツ以外のタブが使う: 読み込み中・取得エラーはそこにだけ出す (スタッツ・選手検索は止めない)。 */}
            {tab !== 'stats' && data.value.pending ? (
              <p className="muted small-text" role="status">
                <span className="spinner" aria-hidden="true" /> 日程・試合一覧を読み込み中…
              </p>
            ) : null}
            {tab !== 'stats' && (data.value.gamesError || data.value.fixturesError) ? (
              <Retry message={[data.value.gamesError ? `試合一覧: ${data.value.gamesError}` : '', data.value.fixturesError ? `日程: ${data.value.fixturesError}` : ''].filter(Boolean).join(' ・ ')} onRetry={() => setRefresh((n) => n + 1)} />
            ) : null}
            {tab !== 'stats' && data.value.pending ? null : (
            <>
            {tab === 'live' ? <LiveTab data={data.value} registered={registered} api={api} factory={factory} onPlayer={openPlayer} /> : null}
            {tab === 'results' ? <ResultsTab data={data.value} registered={registered} api={api} onTeam={setTeam} link={link} base={base} /> : null}
            {tab === 'standings' ? <StandingsTab data={data.value} registered={registered} onTeam={setTeam} /> : null}
            </>
            )}
            {tab === 'stats' && !elo ? <StatsTab data={data.value} registered={registered} api={api} onTeam={setTeam} onPlayer={openPlayer} view={statsView} onView={setStatsView} /> : null}
            {sheetTeam ? (
              <TeamSheet
                teamId={sheetTeam}
                data={data.value}
                registered={registered}
                factory={factory}
                onClose={closeTeam}
                onPlayer={linkedTeam ? (next) => openPlayerPage(next.oid, next.teamId) : openPlayer}
                versus={linkedTeam ? (link?.versus ?? null) : null}
                onCard={(key) => pushWatchLink({ ...base, card: key })}
              />
            ) : null}
            {player ? (
              <PlayerCard
                key={player.oid}
                oid={player.oid}
                name={player.name}
                teamId={player.teamId}
                data={data.value}
                api={api}
                orderTeamName={player.teamId && teamMap.has(player.teamId) && onNavigate ? (data.value.season.teams.get(player.teamId) ?? null) : null}
                onOrder={() => {
                  const own = player.teamId ? teamMap.get(player.teamId) : undefined;
                  if (!own || !onNavigate) return;
                  if (store.activeTeamId !== own) store.setActiveTeam(own);
                  onNavigate('setup');
                }}
                onTeam={(id) => {
                  setPlayer(null);
                  setTeam(id);
                }}
                onClose={() => setPlayer(null)}
                onPage={() => openPlayerPage(player.oid, player.teamId)}
                extra={moneyball ? <MoneyballSection view={cumulative ? cumulativeView : moneyballView} oid={player.oid} /> : null}
              />
            ) : null}
          </>
        ) : null}
        {/* 読み込み中・取得エラーでも保存済みの結果を出すので、上の分岐の外に置く。 */}
        {tab === 'stats' && elo ? <MoneyballStats view={cumulative ? cumulativeView : moneyballView} scope={eloScope} onScope={seasonCount === 1 || shownSeasons === 1 ? undefined : setEloScope} seasonCount={seasonCount} onPlayer={data.kind === 'ready' ? openPlayer : undefined} /> : null}
      </div>
      <BrowseLinks onBrowse={openBrowse} onFollowed={openFollowed} />
      </WatchShown>
      </div>
      {pickerSheet}
    </div>
  );
}

function MovementCells({ move }: { move: { change: number; behind: number } | undefined }): React.JSX.Element {
  if (!move) {
    return (
      <>
        <td className="own-calc">—</td>
        <td className="own-calc">—</td>
      </>
    );
  }
  return (
    <>
      <td className="own-calc">{move.behind === 0 ? '—' : move.behind}</td>
      <td className={`own-calc ${move.change > 0 ? 'move up' : move.change < 0 ? 'move down' : 'move'}`}>
        <span aria-hidden="true">{move.change > 0 ? `▲${move.change}` : move.change < 0 ? `▼${-move.change}` : '−'}</span>
        <span className="sr-only">{move.change > 0 ? `${move.change} 上昇` : move.change < 0 ? `${-move.change} 下降` : '変わらず'}</span>
      </td>
    </>
  );
}

function Retry({ message, onRetry }: { message: string; onRetry: () => void }): React.JSX.Element {
  return (
    <div className="notice danger" role="alert">
      <Icon name="alert" size={18} />
      <span className="grow small-text">取得エラー: {message}</span>
      <button type="button" className="btn small" onClick={onRetry}>
        再試行
      </button>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 順位: n01's official table per division, and the round robin (星取表)
// ---------------------------------------------------------------------------

type StandingsGroup = NonNullable<SeasonData['standings']>[number];

function StandingsTab({ data, registered, onTeam }: { data: SeasonData; registered: string[]; onTeam: (teamId: string) => void }): React.JSX.Element {
  // A large screen: every division's summary on the left, the chosen division's official table
  // and round robin beside it. A phone keeps the divisions one under another.
  const wide = useMediaQuery(SPLIT_QUERY);
  const narrow = useMediaQuery('(max-width: 520px)');
  const groups = data.standings ?? [];
  const own = groups.find((group) => group.rows.some((row) => registered.includes(row.teamId)));
  const [chosen, setChosen] = useState<number | null>(null);
  const shown = groups.find((group) => group.divisionIndex === chosen) ?? own ?? groups[0] ?? null;
  if (!data.standings) return <p className="small-text">順位表の取得エラー: {data.standingsError ?? '不明'}</p>;
  if (wide && groups.length > 1 && shown) {
    return (
      <div className="standings-tab standings-split" data-testid="standings-tab">
        <nav className="standings-summary" aria-label="ディビジョンの要約">
          {groups.map((group) => (
            <button key={group.divisionIndex} type="button" className="division-summary" aria-pressed={group.divisionIndex === shown.divisionIndex} onClick={() => setChosen(group.divisionIndex)} data-testid="division-summary">
              <span className="division-summary-title">{group.title}</span>
              <span className="division-summary-rows">
                {group.rows.map((row) => (
                  <span key={row.teamId} className={`division-summary-row${registered.includes(row.teamId) ? ' own' : ''}`}>
                    <span className="r">{row.rank > 0 ? row.rank : '—'}</span>
                    <span className="n">{row.name}</span>
                    <span className="p">{row.points}</span>
                  </span>
                ))}
              </span>
              <span className="sr-only">{group.divisionIndex === shown.divisionIndex ? '表示中' : 'この組の順位表を表示'}</span>
            </button>
          ))}
          <p className="muted small-text">順位・勝ち点は n01 公式。組を選ぶと右に順位表と星取表を表示します。</p>
        </nav>
        <DivisionStandings key={shown.divisionIndex} group={shown} data={data} registered={registered} onTeam={onTeam} narrow={false} openGrid />
      </div>
    );
  }
  return (
    <div className="standings-tab" data-testid="standings-tab">
      {groups.map((group) => (
        <DivisionStandings key={group.divisionIndex} group={group} data={data} registered={registered} onTeam={onTeam} narrow={narrow} />
      ))}
    </div>
  );
}

/**
 * One division: n01's official table with League Order's two own columns (首位差・前節比) under
 * their own heading, and the round robin. On a narrow phone 試合・勝・分・負 share one column, so
 * rank, team, points and the movement are all on the first screen without scrolling sideways.
 */
function DivisionStandings({
  group,
  data,
  registered,
  onTeam,
  narrow,
  openGrid = false,
}: {
  group: StandingsGroup;
  data: SeasonData;
  registered: string[];
  onTeam: (teamId: string) => void;
  narrow: boolean;
  openGrid?: boolean;
}): React.JSX.Element {
  const cards = data.cards.filter((card) => card.divisionIndex === group.divisionIndex);
  const check = checkReproduction(data.season.pointRule, group, cards);
  const movement = check.ok ? roundMovement(data.season.pointRule, group, cards) : null;
  const teams = group.rows.map((row) => row.teamId);
  const cell = (a: string, b: string): string => {
    const scores = cards
      .filter((card) => card.official && card.teams.some((t) => t.id === a) && card.teams.some((t) => t.id === b))
      .map((card) => (card.teams[0].id === a ? `${card.official![0]}-${card.official![1]}` : `${card.official![1]}-${card.official![0]}`));
    return scores.join(' ');
  };
  const officialColumns = narrow ? 4 : 7;
  return (
    <Card title={group.title} className="division-card">
      <div className="table-scroll">
        <table className={`standings small-text${narrow ? ' is-narrow' : ''}`} data-testid="standings-table">
          <thead>
            <tr className="source-row">
              <th scope="colgroup" colSpan={officialColumns} className="source official">
                n01 公式
              </th>
              {movement ? (
                <th scope="colgroup" colSpan={2} className="source own-calc" data-testid="own-columns">
                  League Order 計算
                </th>
              ) : null}
            </tr>
            <tr>
              <th scope="col">順位</th>
              <th scope="col">チーム</th>
              {narrow ? (
                <th scope="col">
                  試合
                  <span className="th-sub">勝-分-負</span>
                </th>
              ) : (
                <>
                  <th scope="col">試合</th>
                  <th scope="col">勝</th>
                  <th scope="col">分</th>
                  <th scope="col">負</th>
                </>
              )}
              <th scope="col">勝ち点</th>
              {movement ? (
                <>
                  <th scope="col" className="own-calc">
                    首位差
                  </th>
                  <th scope="col" className="own-calc">
                    前節比
                  </th>
                </>
              ) : null}
            </tr>
          </thead>
          <tbody>
            {group.rows.map((row) => (
              <tr key={row.teamId} className={registered.includes(row.teamId) ? 'own' : ''}>
                <td>{row.rank > 0 ? row.rank : '—'}</td>
                <th scope="row">
                  <button type="button" className="linklike" onClick={() => onTeam(row.teamId)}>
                    {row.name}
                  </button>
                </th>
                {narrow ? (
                  <td>
                    {row.played}
                    <span className="td-sub" aria-label={`${row.won} 勝 ${row.drawn} 分 ${row.lost} 敗`}>
                      {row.won}-{row.drawn}-{row.lost}
                    </span>
                  </td>
                ) : (
                  <>
                    <td>{row.played}</td>
                    <td>{row.won}</td>
                    <td>{row.drawn}</td>
                    <td>{row.lost}</td>
                  </>
                )}
                <td className="points">{row.points}</td>
                {movement ? <MovementCells move={movement.rows.get(row.teamId)} /> : null}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <details className="small-text round-robin" open={openGrid}>
        <summary>星取表 (獲得ゲーム数 ・ n01 公式結果)</summary>
        <div className="table-scroll">
          <table className="grid-table" data-testid="round-robin">
            <thead>
              <tr>
                <th scope="col" />
                {teams.map((id) => (
                  <th key={id} scope="col" title={data.season.teams.get(id) ?? id}>
                    {(data.season.teams.get(id) ?? id).slice(0, 6)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {teams.map((a) => (
                <tr key={a} className={registered.includes(a) ? 'own' : ''}>
                  <th scope="row">{data.season.teams.get(a) ?? a}</th>
                  {teams.map((b) => (
                    <td key={b} className={a === b ? 'self' : ''}>
                      {a === b ? '' : cell(a, b)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
      <p className="muted small-text">{check.ok ? '勝ち点の計算規則を確認済み: 試合中は「このまま終わった場合の順位」を表示します。' : `順位予測なし: ${check.reason}`}</p>
      {movement ? (
        <p className="muted small-text">
          首位差・前節比: League Order が公式勝ち点の式で計算。前節比は {movement.round} の結果を除いた順位との比較で、勝ち点だけで並べた順位 (同点は同順位) です。
        </p>
      ) : null}
    </Card>
  );
}

// ---------------------------------------------------------------------------
// スタッツ: n01's own player figures, ranked
// ---------------------------------------------------------------------------

export function StatsTab({
  data,
  registered,
  api,
  onTeam,
  onPlayer,
  view,
  onView,
}: {
  data: SeasonData;
  registered: string[];
  api: MatchesApi;
  onTeam: (teamId: string) => void;
  onPlayer: (player: PlayerRef) => void;
  /** The search and filters, owned by the page so they survive a visit to another tab. */
  view?: StatsView;
  onView?: (next: StatsView) => void;
}): React.JSX.Element {
  const source = useMemo(() => seasonStatsSource(data.season), [data.season]);
  const stats = usePlayerStats(api, data.season.tournamentId, true, source);
  const [local, setLocal] = useState<StatsView>(STATS_VIEW);
  const current = view ?? local;
  const change = (patch: Partial<StatsView>): void => (onView ?? setLocal)({ ...current, ...patch });
  const { division, qualified, query } = current;
  const sort = knownSort(current.sort);
  const reverse = current.reverse ?? false;
  const wide = current.allColumns ?? false;
  const setSort = (next: SortId): void => change({ sort: next, reverse: false });
  // A header: its own sort first (best first); pressed again, the other way round.
  const sortBy = (next: SortId): void => change(next === sort ? { reverse: !reverse } : { sort: next, reverse: false });
  const setDivision = (next: number | 'all'): void => change({ division: next });
  const setQualified = (next: boolean): void => change({ qualified: next });
  const setQuery = (next: string): void => change({ query: next });
  const setWide = (next: boolean): void => change({ allColumns: next });
  if (stats.kind === 'loading') return <p className="muted small-text">選手成績を読み込み中…</p>;
  if (stats.kind === 'error') return <p className="small-text" role="alert">取得エラー: {stats.message}</p>;
  const maxLegs = Math.max(0, ...stats.value.map((row) => row.line.leg ?? 0));
  const minLegs = Math.ceil(maxLegs * 0.3);
  // Rank under the filters and the sort first, then search: a searched player keeps their real place.
  // A player with no figure for the chosen sort (no won leg for Best Leg, no leg thrown second for
  // Break, …) stays in the list, unranked at the end, so the list keeps n01's count.
  const filtered = stats.value
    .filter((row) => division === 'all' || row.divisionIndex === division || data.season.divisions[division as number]?.teamIds.includes(row.teamId ?? ''))
    .filter((row) => !qualified || (row.line.leg ?? 0) >= minLegs)
    .map((row) => ({ row, v: sortValue(row.line, sort), avg: sortValue(row.line, 'avg') ?? -1 }));
  // Fewer-is-better figures (Best / Worst Leg, in darts) have none at 0.
  const ascending = sortAscending(sort);
  const hasFigure = (v: number | null): v is number => v !== null && (!ascending || v > 0);
  const sorted = filtered.filter((entry) => hasFigure(entry.v)).sort((a, b) => (ascending ? a.v! - b.v! : b.v! - a.v!));
  const unranked = filtered.filter((entry) => !hasFigure(entry.v)).sort((a, b) => b.avg - a.avg);
  const ranked = rankThenSearch(sorted, query, (entry) => entry.row.name);
  const matched: { rank: number | null; item: (typeof filtered)[number] }[] = [
    ...(reverse ? [...ranked].reverse() : ranked),
    ...unranked.filter((entry) => matchesQuery(entry.row.name, query)).map((item) => ({ rank: null, item })),
  ];
  const ariaSort = (column: { sort?: SortId }): 'ascending' | 'descending' | undefined => (column.sort === sort ? (ascending !== reverse ? 'ascending' : 'descending') : undefined);
  const empty = stats.value.length === 0;
  const unit = stats.unit ?? 'member';
  const columns = wide
    ? allColumns(stats.value, {
        unit,
        dynamicAvg: data.season.dynamicAvg ?? false,
        divisionTitle: (row) => {
          const index = row.divisionIndex ?? data.season.divisions.find((entry) => entry.teamIds.includes(row.teamId ?? ''))?.index ?? null;
          return index === null ? '' : (data.season.divisions.find((entry) => entry.index === index)?.title ?? '');
        },
      })
    : defaultColumns(sort);
  const sortLabel = labelOfSort(sort);
  return (
    <div className="stats-tab" data-testid="stats-tab">
      <RankingSearch value={query} onChange={setQuery} label={stats.unit === 'entry' ? '名前で検索' : '選手名で検索'} />
      <div className="chip-row" role="radiogroup" aria-label="並べ替え">
        {SORTS.map(([key, label]) => (
          <button key={key} type="button" className="chip" role="radio" aria-checked={sort === key} onClick={() => setSort(key)}>
            {label}
          </button>
        ))}
      </div>
      <div className="row wrap" style={{ gap: 8 }}>
        <select aria-label="ディビジョン" value={String(division)} onChange={(event) => setDivision(event.target.value === 'all' ? 'all' : Number(event.target.value))}>
          <option value="all">全ディビジョン</option>
          {data.season.divisions.map((entry) => (
            <option key={entry.index} value={entry.index}>
              {entry.title}
            </option>
          ))}
        </select>
        <label className="small-text">
          <input type="checkbox" checked={qualified} onChange={(event) => setQualified(event.target.checked)} /> 規定 Leg 数以上 ({minLegs} Leg)
        </label>
        <label className="small-text">
          <input type="checkbox" checked={wide} onChange={(event) => setWide(event.target.checked)} /> 全て表示 (n01 の全項目)
        </label>
      </div>
      {empty ? <p className="small-text muted">このシーズンの選手別成績はまだありません。</p> : null}
      {matched.length > 0 ? (
        <div className="table-scroll">
          <table className={`rank-table stats-table small-text${wide ? ' wide' : ''}`} data-testid="stats-table">
            <thead>
              <tr>
                <th scope="col" className="rank-head num" data-testid="rank-head">
                  {sortLabel}
                  <span className="th-sub">順位</span>
                </th>
                <th scope="col" className="name-col">
                  {stats.unit === 'entry' ? 'エントリー' : '選手'}
                </th>
                {columns.map((column) => (
                  <th key={column.key} scope="col" className={`num${column.sort === sort ? ' sorted' : ''}`} aria-sort={ariaSort(column)}>
                    {column.sort ? (
                      <button type="button" className="th-sort" onClick={() => sortBy(column.sort!)} data-testid="sort-header">
                        {/* Above the label, so every header's last line stays level with the others. */}
                        {column.sort === sort ? (
                          <span className="th-arrow" aria-hidden="true">
                            {ariaSort(column) === 'ascending' ? '▲' : '▼'}
                          </span>
                        ) : null}
                        <ColumnLabel label={column.label} />
                      </button>
                    ) : (
                      <ColumnLabel label={column.label} />
                    )}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {matched.map(({ rank, item: { row } }) => (
                <tr key={row.oid} className={row.teamId && registered.includes(row.teamId) ? 'own' : ''}>
                  <td className="num">{rank ?? '—'}</td>
                  <th scope="row" className="name-col">
                    {stats.unit === 'entry' ? (
                      // An individual season: the row is an entry — its sheet is the entry's results.
                      <button type="button" className="linklike" onClick={() => onTeam(row.oid)}>
                        {row.name}
                      </button>
                    ) : (
                      <>
                        <button type="button" className="linklike" onClick={() => onPlayer({ oid: row.oid, name: row.name, teamId: row.teamId })}>
                          {row.name}
                        </button>
                        {row.teamId ? (
                          <button type="button" className="linklike muted" onClick={() => onTeam(row.teamId!)}>
                            {data.season.teams.get(row.teamId) ?? ''}
                          </button>
                        ) : null}
                      </>
                    )}
                  </th>
                  {columns.map((column) => (
                    <td key={column.key} className={`num${column.sort === sort ? ' sorted' : ''}`}>
                      {column.cell(row)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      {!empty ? <RankingFooter matched={matched.length} total={filtered.length} of={stats.value.length} query={query} noun={stats.unit === 'entry' ? 'エントリー' : '選手'} /> : null}
      <p className="muted small-text">
        n01 公式のシーズン集計 (tournament/stats)。左端は選んだ指標 ({sortLabel}) で並べた順位です (リーグの公式順位とは別)。列の見出しを押すとその列で並べ替え、もう一度押すと逆順になります。その指標の記録がない選手は「—」で末尾に並びます。数値は n01 のスタッツ画面と同じ計算です。Break は後攻 Leg の取得率。n01 の「Checkout 予測」は n01 独自の推定のため、ここには載せていません。
      </p>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Team sheet: members' form, results, strong kinds
// ---------------------------------------------------------------------------

const STRUCTURE_LABEL: Record<string, string> = { SINGLES: 'Singles', DOUBLES: 'Doubles', TRIOS: 'Trios', GALLON: 'Gallon', TEAM: 'Team', UNKNOWN: '不明' };

function TeamSheet({
  teamId,
  data,
  registered,
  onClose,
  onPlayer,
  versus = null,
  onCard,
}: {
  teamId: string;
  data: SeasonData;
  registered: string[];
  factory: MatchesApiFactory;
  onClose: () => void;
  onPlayer: (player: PlayerRef) => void;
  /** 次戦の相手として開いたとき: その対戦カードの `lsid`。当日の公開済みオーダーへの入口を出す。 */
  versus?: string | null;
  onCard?: (key: string) => void;
}): React.JSX.Element {
  // 試合一覧がシーズンの全試合でなければ、種別勝率・メンバーの成績・起用傾向は出さない。
  const gap = seasonGamesGap(data);
  const profile = teamProfile(data.season, data.cards, data.games, teamId);
  const forms = gap ? [] : playerForms(data.season, data.games, teamId);
  const cards = data.cards.filter((card) => card.teams.some((t) => t.id === teamId));
  // 次戦のカードは ID (lsid + 相手チームの tpid) で決める。名前では探さない。
  const nextCard = versus ? (cards.find((card) => card.lsid === versus) ?? null) : null;
  if (!data.season.teams.has(teamId)) {
    return (
      <Sheet title="チーム" onClose={onClose}>
        <p className="small-text" data-testid="team-missing">
          {data.season.title} に、このチーム (ID {teamId}) が見つかりません。次戦の情報が古い可能性があります。ホームで n01 を再同期してください。
        </p>
      </Sheet>
    );
  }
  return (
    <Sheet title={profile.name} onClose={onClose}>
      <div className="team-sheet" data-testid="team-sheet">
        {versus ? (
          <p className="kicker" data-testid="team-sheet-versus">
            次戦の相手{nextCard ? ` ・ ${nextCard.title || nextCard.divisionTitle}` : ''}
          </p>
        ) : null}
        <p className="sheet-season" data-testid="team-sheet-season">
          <span className="kicker">対象シーズン</span>
          <strong>{data.season.title}</strong>
          <span className="tag">{seasonStatusLabel(data.season.status) ?? 'シーズン'}</span>
        </p>
        {data.pending ? (
          <p className="small-text" role="status" data-testid="team-sheet-games-note">
            日程・試合一覧を読み込み中です。戦績・対戦・出場傾向は、読み込めてから表示します。
          </p>
        ) : (
        <>
        <p className="small-text">
          {registered.includes(teamId) ? '登録チーム ・ ' : ''}
          {/* 公式の戦績・対戦は日程とシーズン本体から。日程を読めなければ 0 勝などを出さない。 */}
          {data.fixturesError ? '公式の戦績 —' : `${profile.cards.w}勝 ${profile.cards.d}分 ${profile.cards.l}敗 (公式)`} ・{' '}
          {gap
            ? '種別勝率 —'
            : Object.entries(profile.byStructure)
                .map(([kind, record]) => `${STRUCTURE_LABEL[kind] ?? kind} ${percent(record)}`)
                .join(' ・ ')}
        </p>
        {data.fixturesError ? (
          <p className="small-text" role="alert" data-testid="team-sheet-fixtures-note">
            日程を取得できませんでした ({data.fixturesError})。公式の戦績と対戦結果は表示できません。
          </p>
        ) : (
        <>
        <h3 className="section-mini">対戦</h3>
        <ul className="plain small-text">
          {cards.map((card) => {
            const side = card.teams[0].id === teamId ? 0 : 1;
            const other = card.teams[1 - side];
            return (
              <li key={card.key}>
                {card.title}: vs {other.name} {card.official ? `${card.official[side]}-${card.official[1 - side]}` : gap ? '—' : card.state === 'scheduled' ? '未開催' : '集計中'}
              </li>
            );
          })}
        </ul>
        </>
        )}
        {gap ? (
          <p className="small-text" role={data.gamesError ? 'alert' : 'status'} data-testid="team-sheet-games-note">
            {gap}種別勝率・メンバーの成績・起用傾向は表示しません{data.fixturesError ? '' : ' (公式の戦績と対戦結果は上のとおり)'}。
          </p>
        ) : (
        <>
        <h3 className="section-mini">{versus ? '過去の出場傾向 (今季の実績) ・ メンバー' : `メンバー (${data.season.title} の試合から)`}</h3>
        <div className="table-scroll">
          <table className="players-form small-text" data-testid="player-forms">
            <thead>
              <tr>
                <th scope="col">選手</th>
                <th scope="col">Singles 01 平均 (このシーズン通算 / 直近3)</th>
                <th scope="col">種別別 勝率</th>
              </tr>
            </thead>
            <tbody>
              {forms.map((form) => (
                <tr key={form.oid}>
                  <th scope="row">
                    <button type="button" className="linklike" onClick={() => onPlayer({ oid: form.oid, name: form.name, teamId })}>
                      {form.name}
                    </button>
                  </th>
                  <td>
                    {formatRate(form.singles01.season)} / {formatRate(form.singles01.recent)} <span className="muted">({form.singles01.games})</span>
                  </td>
                  <td>
                    {Object.entries(form.byStructure)
                      .map(([kind, record]) => `${STRUCTURE_LABEL[kind] ?? kind} ${percent(record)}`)
                      .join(' ・ ')}
                    {form.notes.map((note) => (
                      <span key={note} className="muted" style={{ display: 'block' }}>
                        {note}
                      </span>
                    ))}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="muted small-text">League Order が {data.season.title} の試合記録から集計 (5 試合未満は参考値)。選手はこのシーズンのメンバー ID で区別し、名前だけで統合しません。</p>
        <UsageTable teamId={teamId} data={data} onPlayer={onPlayer} />
        </>
        )}
        </>
        )}
        {versus ? (
          <section aria-labelledby="planned-heading" data-testid="team-sheet-planned">
            <h3 className="section-mini" id="planned-heading">
              当日の公開済みオーダー
            </h3>
            <p className="small-text">
              上の出場傾向は過去の実績で、当日の出場者ではありません。当日のオーダーは、n01 で両チームが確定して公開された分だけを、対戦カードに「予定」として表示します (未公開・未確定・取得失敗はその状態を表示)。
            </p>
            {nextCard && onCard ? (
              <button type="button" className="btn small" onClick={() => onCard(nextCard.key)} data-testid="open-next-card">
                対戦カードで公開済みオーダーを見る
              </button>
            ) : data.pending ? (
              <p className="small-text muted" role="status">日程を読み込み中です。</p>
            ) : data.fixturesError || data.gamesError ? (
              <p className="small-text muted">日程・試合一覧を取得できなかったため、次戦のカードを確認できません。</p>
            ) : (
              <p className="small-text muted">このシーズンの日程に次戦のカードが見つかりません。</p>
            )}
          </section>
        ) : null}
      </div>
    </Sheet>
  );
}

function UsageTable({ teamId, data, onPlayer }: { teamId: string; data: SeasonData; onPlayer: (player: PlayerRef) => void }): React.JSX.Element | null {
  const usage = useMemo(() => slotUsage(data.season, data.games, teamId), [data, teamId]);
  if (usage.cards === 0 || usage.rows.length === 0) return null;
  return (
    <section className="usage" aria-label="起用傾向" data-testid="slot-usage">
      <h3 className="section-mini">
        起用傾向 ({data.season.title} ・ {usage.cards} 試合)
      </h3>
      <div className="table-scroll">
        <table className="usage-table small-text">
          <caption className="sr-only">選手ごとに、各ゲームに出場した試合 (対戦カード) の数</caption>
          <thead>
            <tr>
              <th scope="col">選手</th>
              {usage.slots.map((slot) => (
                <th key={slot.schid} scope="col" title={slot.label}>
                  {shortSlot(slot.label)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {usage.rows.map((row) => (
              <tr key={row.oid}>
                <th scope="row">
                  <button type="button" className="linklike" onClick={() => onPlayer({ oid: row.oid, name: row.name, teamId })}>
                    {row.name}
                  </button>
                </th>
                {row.counts.map((count, i) => {
                  const share = count / usage.cards;
                  return (
                    <td
                      key={usage.slots[i].schid}
                      className={share >= 0.6 ? 'strong' : undefined}
                      style={count ? { background: `color-mix(in srgb, var(--color-accent) ${Math.round(share * 55)}%, var(--color-surface-1))` } : undefined}
                    >
                      {count || <span className="muted">·</span>}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="muted small-text">n01 の試合記録 (実際に出場した選手) から League Order が集計。提出オーダーではありません。色が濃いほど、その枠に出る回数が多い選手です。</p>
    </section>
  );
}

/** 開催前のシーズン: 状態・公式の開催予定日・部門とエントリー (n01 の公開情報) だけを出す。 */
function PreStartSeason({ season, listed }: { season: SeasonDocument; listed: N01TournamentSummary | undefined }): React.JSX.Element {
  const status = season.status ?? listed?.status ?? null;
  const note = listed ? seasonNote({ ...listed, status }, Date.now()) : seasonStatusLabel(status);
  // 部門に入っていない公開済みのエントリー (リーグ表がまだない受付中など)。
  const placed = new Set(season.divisions.flatMap((division) => division.teamIds));
  const unplaced = [...season.teams.entries()].filter(([id]) => !placed.has(id)).map(([, name]) => name);
  return (
    <section className="pre-start-season" aria-labelledby="pre-start-title" data-testid="season-pre-start">
      <p className="notice warn small-text" role="status" data-testid="season-unfixed">
        このシーズンは{seasonStatusLabel(status)}です。リーグ表・日程・順位・成績は n01 でまだ確定していないため表示しません。
      </p>
      <h3 id="pre-start-title" className="browse-entries-title">
        {season.title}
        {note ? <span className="muted small-text"> ・ {note}</span> : null}
      </h3>
      {season.divisions.map((division) => (
        <div key={division.index} className="pre-start-division">
          <h4 className="small-text">{division.title || '部門'}</h4>
          <p className="small-text">{division.teamIds.map((id) => season.teams.get(id) ?? id).join('・') || 'エントリーはまだありません。'}</p>
        </div>
      ))}
      {unplaced.length > 0 ? (
        <div className="pre-start-division" data-testid="season-pre-start-entries">
          <h4 className="small-text">{season.divisions.length > 0 ? '部門未定のエントリー' : 'エントリー'}</h4>
          <p className="small-text">{unplaced.join('・')}</p>
        </div>
      ) : null}
      {season.divisions.length === 0 && unplaced.length === 0 ? <p className="muted small-text">部門・エントリーは n01 でまだ公開されていません。</p> : null}
      {season.url ? (
        <p className="small-text">
          <a href={season.url} target="_blank" rel="noreferrer noopener">
            n01 のシーズンページを開く
          </a>
        </p>
      ) : null}
    </section>
  );
}
