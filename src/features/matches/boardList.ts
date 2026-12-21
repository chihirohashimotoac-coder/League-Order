/**
 * The list of today's cards (観戦 › ライブ): the order the cards are listed in, and how many of
 * them a collapsed list shows. Pure functions over the little a card must say about itself.
 *
 * - Order: a card in progress first, then the card between games, then not started, then over.
 *   Within one state: the registered team's card, a followed player's card, the division — the
 *   rules the board has always used. (`pickOrder` is that old order, kept for the choice of the
 *   card shown first: listing the cards another way must not change which card is shown.)
 * - Collapsed: `limit` rows — the cards on show (the chosen one, and the second pane's), then the
 *   first cards of the list — so the choice never goes out of sight and the list is as tall
 *   whichever card is chosen. A single hidden card is shown instead of a button that costs as
 *   much room as the card itself.
 */

export interface ListedCard {
  tmid: string;
  teams: readonly [{ id: string }, { id: string }];
  divisionIndex: number;
  /** The game in progress (the card is live). */
  current: unknown;
  /** Today's card none of whose games has started. */
  pending?: boolean;
  finished: boolean;
}

/** 0 LIVE · 1 between games (休憩中) · 2 not started (開始前) · 3 over (終了). */
export function stateRank(card: Pick<ListedCard, 'current' | 'pending' | 'finished'>): 0 | 1 | 2 | 3 {
  return card.current ? 0 : card.pending ? 2 : card.finished ? 3 : 1;
}

const own = (card: ListedCard, registered: readonly string[]): number => Number(card.teams.some((team) => registered.includes(team.id)));

/** The order of the list: state, then the registered team, a followed player, the division. */
export function listOrder<T extends ListedCard>(cards: readonly T[], registered: readonly string[], followed: ReadonlySet<string>): T[] {
  return [...cards].sort(
    (x, y) => stateRank(x) - stateRank(y) || own(y, registered) - own(x, registered) || Number(followed.has(y.tmid)) - Number(followed.has(x.tmid)) || x.divisionIndex - y.divisionIndex,
  );
}

/** The order before the list was grouped by state: which card is shown first is decided by it. */
export function pickOrder<T extends ListedCard>(cards: readonly T[], registered: readonly string[], followed: ReadonlySet<string>): T[] {
  return [...cards].sort(
    (x, y) => own(y, registered) - own(x, registered) || Number(followed.has(y.tmid)) - Number(followed.has(x.tmid)) || Number(!!y.current) - Number(!!x.current) || x.divisionIndex - y.divisionIndex,
  );
}

export interface CollapsedList<T> {
  /** The cards listed, in list order. */
  shown: T[];
  /** The cards left out (`shown.length + hidden === cards.length`). 0 when nothing is left out. */
  hidden: number;
}

/**
 * The collapsed list: `limit` rows — the `pinned` cards (tmids on show) wherever they stand, then
 * the first cards of the list. So it is as tall whichever card is chosen, and the choice is in it.
 */
export function collapse<T extends { tmid: string }>(ordered: readonly T[], limit: number, pinned: readonly (string | null)[]): CollapsedList<T> {
  const keep = new Set(ordered.filter((card) => pinned.includes(card.tmid)).map((card) => card.tmid));
  for (const card of ordered) if (keep.size < limit) keep.add(card.tmid);
  const shown = ordered.filter((card) => keep.has(card.tmid));
  const hidden = ordered.length - shown.length;
  return hidden <= 1 ? { shown: [...ordered], hidden: 0 } : { shown, hidden };
}
