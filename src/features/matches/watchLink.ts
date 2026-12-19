import { useMemo, useSyncExternalStore } from 'react';
import type { WatchSettings } from '../../domain/types';

/**
 * A link to what is shown in 観戦: a league season, one of its cards (対戦カード), a game of
 * that card, a tournament, or one game by its match id. The link lives in the URL fragment
 * (`#/watch?...`), so it works under any path the app is served from (GitHub Pages' project
 * sub-path included), survives a reload and opens in a new tab.
 *
 * Only public n01 identifiers are ever written: league id, tournament id, card key
 * (`<division>_<lsid>`), game slot id, match id. Nothing of the viewer's own data.
 */
export interface WatchLink {
  /** `lgid` of the league. */
  league?: string;
  /** `tdid` of the league's season (or its event). */
  season?: string;
  /** `tdid` of a tournament watched on its own. */
  tournament?: string;
  /** `<divisionIndex>_<lsid>` of a league card. */
  card?: string;
  /** `schid` of the game opened inside the card. */
  game?: string;
  /** `mid` of one game (a tournament match, an n01 Online / Live game). */
  mid?: string;
  /**
   * `1`: opened from 「いま n01 で進行中」 — the list of games in progress, and a game opened from
   * it on a page of its own (its whole match followed by `scid`).
   */
  now?: string;
  /**
   * n01 公式メニューの一覧 (`online` / `tournament` / `league`): 観戦の「n01オンライン」「n01トーナメント」
   * 「n01リーグ」。`online` と `mid` の組み合わせは、その一覧から開いた試合 (戻ると一覧)。
   */
  browse?: 'online' | 'tournament' | 'league';
  /** `1`: 注目選手の試合 (登録した選手が出場中の試合)。`mid` と組み合わせると、そこから開いた試合。 */
  followed?: string;
  /** 開くタブ (`v`)。スタッツから共有・再読み込みしても同じタブに戻る。シーズンのある観戦だけ。 */
  tab?: 'live' | 'results' | 'standings' | 'stats';
  /** 選手ページ (`p`): そのシーズンのメンバー ID (`oid`)。`season` と組み合わせる。 */
  player?: string;
  /** チーム (`e`): そのシーズンのエントリー ID (`tpid`)。選手ページでは所属、単独ではチームの表示。 */
  team?: string;
  /** 次戦の相手として開いた対戦カードの `lsid` (`o`)。`team` と組み合わせる。 */
  versus?: string;
}

const PREFIX = '#/watch';
const TOKEN = /^[A-Za-z0-9_-]{1,80}$/u;
const KEYS: [keyof WatchLink, string][] = [
  ['league', 'l'],
  ['season', 't'],
  ['tournament', 'k'],
  ['card', 'c'],
  ['game', 'g'],
  ['mid', 'm'],
  ['now', 'n'],
  ['browse', 'b'],
  ['followed', 'f'],
  ['tab', 'v'],
  ['player', 'p'],
  ['team', 'e'],
  ['versus', 'o'],
];
const BROWSE_VALUES = new Set(['online', 'tournament', 'league']);
const TAB_VALUES = new Set(['live', 'results', 'standings', 'stats']);

/** The link in a URL fragment, or `null` when the fragment is not a watch link. Unknown or malformed values are dropped. */
export function parseWatchLink(hash: string): WatchLink | null {
  if (hash !== PREFIX && !hash.startsWith(`${PREFIX}?`)) return null;
  const params = new URLSearchParams(hash.slice(PREFIX.length + 1));
  const link: WatchLink = {};
  for (const [key, param] of KEYS) {
    const value = params.get(param);
    if (value && TOKEN.test(value)) (link as Record<string, string>)[key] = value;
  }
  // A card or a game needs its season; a game needs its card.
  if (!link.season) delete link.card;
  if (!link.card) delete link.game;
  if (link.now !== '1') delete link.now;
  if (!link.browse || !BROWSE_VALUES.has(link.browse)) delete link.browse;
  // A game of the online list only; the list itself names nothing else.
  if (link.browse && link.browse !== 'online') delete link.mid;
  if (link.browse && (link.league || link.tournament || link.now)) delete link.browse;
  if (link.followed !== '1' || link.league || link.tournament || link.now || link.browse) delete link.followed;
  // 選手・チーム・タブはリーグのシーズンの中のものだけ (ID はシーズンごと)。
  if (!link.league || link.now || link.browse || link.followed) delete link.tab;
  if (link.tab && !TAB_VALUES.has(link.tab)) delete link.tab;
  if (!link.league || !link.season) {
    delete link.player;
    delete link.team;
  }
  if (!link.team || link.player) delete link.versus;
  return link;
}

export function formatWatchLink(link: WatchLink): string {
  const params = new URLSearchParams();
  for (const [key, param] of KEYS) {
    const value = link[key];
    if (value && TOKEN.test(value)) params.set(param, value);
  }
  const query = params.toString();
  return query ? `${PREFIX}?${query}` : PREFIX;
}

/** The full address of a link, for copying: the page as it is served plus the fragment. */
export function watchLinkUrl(link: WatchLink): string {
  if (typeof window === 'undefined') return formatWatchLink(link);
  return `${window.location.origin}${window.location.pathname}${window.location.search}${formatWatchLink(link)}`;
}

/**
 * 選手ページの共有 (2026-11-30): 配信元・パス・検証済みのフラグメントだけ。開いているページのクエリ
 * (`?…`) は共有先に持ち出さない。
 */
export function shareLinkUrl(link: WatchLink): string {
  if (typeof window === 'undefined') return formatWatchLink(link);
  return `${window.location.origin}${window.location.pathname}${formatWatchLink(link)}`;
}

// ---------------------------------------------------------------------------
// The current link (browser history)
// ---------------------------------------------------------------------------

const listeners = new Set<() => void>();
const notify = (): void => listeners.forEach((listener) => listener());
const currentHash = (): string => (typeof window === 'undefined' ? '' : window.location.hash);

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  window.addEventListener('popstate', listener);
  window.addEventListener('hashchange', listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('popstate', listener);
    window.removeEventListener('hashchange', listener);
  };
}

export function readWatchLink(): WatchLink | null {
  return parseWatchLink(currentHash());
}

/** The link in the address bar, re-read on back / forward and on every change made here. */
export function useWatchLink(): WatchLink | null {
  const hash = useSyncExternalStore(subscribe, currentHash, () => '');
  return useMemo(() => parseWatchLink(hash), [hash]);
}

interface LinkState {
  /** How many entries this app pushed on top of the page it was opened on. */
  watchDepth?: number;
}

const depth = (): number => ((window.history.state as LinkState | null)?.watchDepth ?? 0);
const bare = (): string => `${window.location.pathname}${window.location.search}`;

/** Opens something from a list: a new history entry, so the browser's back returns to the list. */
export function pushWatchLink(link: WatchLink): void {
  window.history.pushState({ watchDepth: depth() + 1 } satisfies LinkState, '', formatWatchLink(link));
  notify();
}

/** Changes what the current entry points at (a game inside the open card, another season). */
export function replaceWatchLink(link: WatchLink | null): void {
  // Other keys on the entry (アレンジ練習's history mark) stay.
  const held = typeof window.history.state === 'object' && window.history.state !== null ? (window.history.state as Record<string, unknown>) : {};
  window.history.replaceState({ ...held, watchDepth: depth() } satisfies LinkState, '', link ? formatWatchLink(link) : bare());
  notify();
}

/**
 * Back to the list. An entry this app pushed is popped, exactly like the browser's back button;
 * a link opened directly (new tab, reload) has no list behind it, so its entry is rewritten to
 * `fallback` (the list the detail belongs to) instead of leaving the app.
 */
export function closeWatchLink(fallback: WatchLink | null): void {
  if (depth() > 0) window.history.back();
  else replaceWatchLink(fallback);
}

/** How many entries this app has pushed under the current one (0 = opened directly). */
export function currentWatchDepth(): number {
  return depth();
}

/**
 * Back to a list several entries down: the entry just under `openedAt` (the depth of the entry the
 * list opened, e.g. a league chosen from n01リーグ), however many entries were pushed on top of it
 * since (a card, a game). Without those entries (a reload, a link opened directly) the current
 * entry is rewritten to `fallback`, as `closeWatchLink` does.
 */
export function returnToWatchEntry(openedAt: number, fallback: WatchLink | null): void {
  const steps = depth() - openedAt + 1;
  if (openedAt > 0 && steps > 0 && steps <= depth()) window.history.go(-steps);
  else replaceWatchLink(fallback);
}

/** A tab another screen asks 観戦 to open on (分析 → スタッツ). Read once by the next 観戦 screen. */
let requestedTab: 'live' | 'results' | 'standings' | 'stats' | null = null;
export function requestWatchTab(tab: 'live' | 'results' | 'standings' | 'stats'): void {
  requestedTab = tab;
}
export function takeRequestedWatchTab(): 'live' | 'results' | 'standings' | 'stats' | null {
  const tab = requestedTab;
  requestedTab = null;
  return tab;
}

/** ほかの画面 (ウェルカム画面) の一覧・検索で選んだ観戦対象: 対戦表があれば「試合・結果」タブで開く。次の観戦画面が 1 回だけ読む。 */
let requestedDraw: string | null = null;
export function requestWatchDraw(id: string): void {
  requestedDraw = id;
}
export function takeRequestedWatchDraw(): string | null {
  const id = requestedDraw;
  requestedDraw = null;
  return id;
}

/**
 * 観戦のスタッツを開く。選んでいるリーグがあれば、そのリーグ (既定のシーズン) のスタッツを直接開く
 * (アドレスにタブも入るので、戻る・再読み込みでもスタッツのまま)。選んでいなければ観戦で対象を選ぶ画面に
 * 進み、選んだあとにスタッツが開く。
 */
export function openStatsOf(watch: WatchSettings | null, onNavigate: (page: 'watch') => void): void {
  requestWatchTab('stats');
  if (watch?.kind === 'league') pushWatchLink({ league: watch.id, tab: 'stats' });
  onNavigate('watch');
}
