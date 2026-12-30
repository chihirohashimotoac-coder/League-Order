import type { Fixture, GameRow, LiveState, SeasonDocument, SeasonSlot } from './parse';
import { gameRowOfLive, parseLeagueTmid, slotsFor } from './parse';

/**
 * Match cards (対戦カード) of one season: a fixture, n01's official card result, and the games
 * played under it — each game placed on the schedule slot it was played for.
 *
 * States are kept apart and never inferred from one another:
 * - card `official`: n01 has a card result (`lg_result`) — the score shown is n01's.
 * - card `live`: a game of the card is being played.
 * - card `unrecorded`: games were played, every one finished, but no card result is entered.
 * - card `scheduled`: no game and no result — not played yet (n01 gives no date to tell
 *   "not yet" from "never").
 * - game `finished` / `live` / `notPlayed` (no game for the slot) / `unreadable`.
 */

export type CardState = 'official' | 'live' | 'unrecorded' | 'scheduled';
export type GameState = 'finished' | 'live' | 'notPlayed';

export interface CardGame {
  slot: SeasonSlot;
  state: GameState;
  game: GameRow | null;
  /** Side index in *card* order (0 = `teams[0]`), `null` when not decided or not played. */
  winner: 0 | 1 | null;
  /** Legs won per card side. */
  legs: [number | null, number | null];
  /** 01: 3-dart average; Cricket: MPR. Per card side, `null` when n01 gives none. */
  rate: [number | null, number | null];
  members: [string[], string[]];
  /**
   * True when the game row lists the card's second team first; `null` when its sides cannot be
   * matched to the card's teams by id (`cardFlip`) — then no winner, legs, rate or members per team.
   */
  flip: boolean | null;
}

/**
 * n01 の 2 つの side とカードの 2 チームの対応を、両側のチーム ID だけで照合する。false = 同じ順、
 * true = 逆順、null = 照合できない (片側・両側の ID がない、カードにない ID、同じ ID が 2 つ)。
 * 片側の ID からもう片側を推測しない (n01 のデータに、両側の tpid がそろう保証は見当たらない)。
 */
export function cardFlip(sides: readonly [{ teamId: string | null }, { teamId: string | null }], teams: readonly [{ id: string }, { id: string }]): boolean | null {
  const [left, right] = [sides[0].teamId, sides[1].teamId];
  if (!left || !right || teams[0].id === teams[1].id) return null;
  if (left === teams[0].id && right === teams[1].id) return false;
  if (left === teams[1].id && right === teams[0].id) return true;
  return null;
}

export interface MatchCard {
  key: string;
  tournamentId: string;
  divisionIndex: number;
  divisionTitle: string;
  lsid: string;
  title: string;
  teams: [{ id: string; name: string }, { id: string; name: string }];
  state: CardState;
  /** n01's card score (`lg_result.r`), only when official. */
  official: [number, number] | null;
  /** Games won counted from the game rows (League Order's own count). */
  counted: [number, number];
  /**
   * `counted` は League Order の集計で、チームと照合できない終了ゲーム (`CardGame.flip` が null) を
   * 含む: 対戦全体の獲得ゲームとしては不完全 (集計未確定)。照合できるライブの獲得セット数なら false。
   */
  incomplete?: boolean;
  /** n01's card averages, when official. */
  officialAvg: [number | null, number | null];
  games: CardGame[];
  /** First and last game start (epoch s), `null` when no game was played. */
  playedFrom: number | null;
  playedTo: number | null;
  /** Latest `updateTime` (ms) of the card's games. */
  updatedAt: number | null;
  /** The `tmid` n01 uses for the card (from a game row), `null` until a game exists. */
  tmid: string | null;
}

/** 3-dart average (01) or MPR (Cricket) of one side of one game; `null` without darts. */
export function sideRate(game: GameRow, side: 0 | 1): number | null {
  const row = game.sides[side];
  if (row.darts === null || row.darts <= 0) return null;
  if (game.matchType === 'cricket') return row.marks === null ? null : (row.marks / row.darts) * 3;
  return row.score === null ? null : (row.score / row.darts) * 3;
}

/** Winner of a finished game by legs (n01's `winLegs`), in the row's own side order. */
export function gameWinner(game: GameRow): 0 | 1 | null {
  if (!game.finished) return null;
  const [a, b] = [game.sides[0].legsWon, game.sides[1].legsWon];
  if (a === null || b === null || a === b) return null;
  return a > b ? 0 : 1;
}

/** 行が入るカードと枠 (`schid`)。分からなければ `null`。 */
export function slotKey(season: SeasonDocument, game: GameRow): string | null {
  const parts = parseLeagueTmid(game.tmid, season.tournamentId);
  return parts && game.schid ? `${parts.divisionIndex}_${parts.lsid}|${game.schid}` : null;
}

/**
 * 同じカードの同じ枠 (`schid`) に行が複数あれば、開始時刻の新しい行だけを選ぶ (再試合が古い行を置き換える)。
 * カード・単年と通算の Elo+ が共用する。枠やカードの分からない行は、どれが再試合か言えないのですべて残す。
 * `unusable` の行は、同じ枠にほかの行がないときだけ選ぶ (`countableRows`)。
 */
export function latestRows(season: SeasonDocument, games: readonly GameRow[], unusable: (game: GameRow) => boolean = () => false): GameRow[] {
  const newest = new Map<string, GameRow>();
  const oldestFirst = [...games].sort((a, b) => (a.startTime ?? 0) - (b.startTime ?? 0));
  for (const game of [...oldestFirst.filter(unusable), ...oldestFirst.filter((each) => !unusable(each))]) {
    const key = slotKey(season, game);
    if (key) newest.set(key, game);
  }
  return games.filter((game) => {
    const key = slotKey(season, game);
    return key === null || newest.get(key) === game;
  });
}

export function buildCards(season: SeasonDocument, fixtures: readonly Fixture[], games: readonly GameRow[]): MatchCard[] {
  const current = new Set(latestRows(season, games));
  const byCard = new Map<string, GameRow[]>();
  for (const game of games) {
    const parts = parseLeagueTmid(game.tmid, season.tournamentId);
    if (!parts) continue;
    const key = `${parts.divisionIndex}_${parts.lsid}`;
    const list = byCard.get(key) ?? [];
    list.push(game);
    byCard.set(key, list);
  }
  const title = (index: number): string => season.divisions[index]?.title ?? `Division ${index + 1}`;
  return fixtures.map((fixture) => {
    const key = `${fixture.divisionIndex}_${fixture.lsid}`;
    const teams: MatchCard['teams'] = [
      { id: fixture.teamIds[0], name: season.teams.get(fixture.teamIds[0]) ?? fixture.teamIds[0] },
      { id: fixture.teamIds[1], name: season.teams.get(fixture.teamIds[1]) ?? fixture.teamIds[1] },
    ];
    const rows = byCard.get(key) ?? [];
    // The newest row per slot wins (a replayed game supersedes an abandoned one).
    const bySlot = new Map<string, GameRow>();
    for (const row of rows) if (row.schid && current.has(row)) bySlot.set(row.schid, row);
    const counted: [number, number] = [0, 0];
    const cardGames: CardGame[] = slotsFor(season, fixture.divisionIndex).map((slot) => {
      const game = bySlot.get(slot.schid) ?? null;
      if (!game) return { slot, state: 'notPlayed', game: null, winner: null, legs: [null, null], rate: [null, null], members: [[], []], flip: false };
      // Card order may differ from the row's side order.
      const flip = cardFlip(game.sides, teams);
      if (flip === null) return { slot, state: game.finished ? 'finished' : 'live', game, winner: null, legs: [null, null], rate: [null, null], members: [[], []], flip };
      const idx = (cardSide: 0 | 1): 0 | 1 => (flip ? ((1 - cardSide) as 0 | 1) : cardSide);
      const rowWinner = gameWinner(game);
      const winner = rowWinner === null ? null : ((flip ? 1 - rowWinner : rowWinner) as 0 | 1);
      if (winner !== null) counted[winner] += 1;
      return {
        slot,
        state: game.finished ? 'finished' : 'live',
        game,
        winner,
        legs: [game.sides[idx(0)].legsWon, game.sides[idx(1)].legsWon],
        rate: [sideRate(game, idx(0)), sideRate(game, idx(1))],
        members: [game.sides[idx(0)].members.map((m) => m.name), game.sides[idx(1)].members.map((m) => m.name)],
        flip,
      };
    });
    const result = season.results.get(key);
    const official: [number, number] | null = result && result.get(teams[0].id) && result.get(teams[1].id) ? [result.get(teams[0].id)!.r, result.get(teams[1].id)!.r] : null;
    const anyLive = cardGames.some((game) => game.state === 'live');
    const anyPlayed = cardGames.some((game) => game.state !== 'notPlayed');
    const state: CardState = official ? 'official' : anyLive ? 'live' : anyPlayed ? 'unrecorded' : 'scheduled';
    const starts = rows.map((row) => row.startTime).filter((time): time is number => time !== null);
    const updates = rows.map((row) => row.updateTime).filter((time): time is number => time !== null);
    return {
      key,
      tournamentId: season.tournamentId,
      divisionIndex: fixture.divisionIndex,
      divisionTitle: title(fixture.divisionIndex),
      lsid: fixture.lsid,
      title: fixture.title,
      teams,
      state,
      official,
      counted,
      incomplete: unmatchedEnd(cardGames),
      officialAvg: [result?.get(teams[0].id)?.avg ?? null, result?.get(teams[1].id)?.avg ?? null],
      games: cardGames,
      playedFrom: starts.length ? Math.min(...starts) : null,
      playedTo: starts.length ? Math.max(...starts) : null,
      updatedAt: updates.length ? Math.max(...updates) : null,
      tmid: rows[0]?.tmid ?? null,
    };
  });
}

/**
 * The card as n01's live states of it say it is now, over the season's (slower) game list:
 * `states` holds the last live state seen of each of its games (by `schid`), `latest` the one
 * the live poller is on. A game the list does not hold yet, or holds as less far on, is shown
 * from its live state; a game the list still has in progress is over once the card has moved
 * on to another game or ended. The card ends with `end_schedule` (`cardEnded`) only — a game
 * ending is not the card ending — and its score is n01's count of games won (`sets` of a team
 * schedule) while it has one. n01's official result, when the list has it, is kept as it is.
 */
export function cardWithLive(card: MatchCard, states: ReadonlyMap<string, LiveState>, latest: LiveState | null): MatchCard {
  if (!latest || card.official) return card;
  // A live state the list has gone past (its slot replayed as a newer game) says nothing of the
  // card now: not that a game ended, nor the card, nor its score.
  const current = liveSuperseded(card, latest) ? null : latest;
  const games = card.games.map((entry): CardGame => {
    const state = states.get(entry.slot.schid);
    const row = entry.game;
    // The live state is shown when it is newer than the list's row: a later update, or (the same
    // game) its end the list does not have yet. A row of another game (a replay of the slot) is
    // kept when it is the newer one.
    const ahead =
      state !== undefined &&
      (!row || row.updateTime === null || state.updateTime > row.updateTime || (row.mid === state.mid && state.gameEnded && !row.finished));
    // Over: n01 said so, or it has moved on from this game, or the card is over.
    const over = (mid: string): boolean => current !== null && (current.cardEnded || current.mid !== mid);
    if (!ahead || !state) {
      return entry.state === 'live' && row && over(row.mid) ? { ...entry, state: 'finished', game: { ...row, finished: true } } : entry;
    }
    const flip = cardFlip(state.sides, card.teams);
    const pick = <T>(pair: readonly [T, T]): [T, T] => (flip ? [pair[1], pair[0]] : [pair[0], pair[1]]);
    const ended = state.gameEnded || over(state.mid);
    const legs = flip === null ? null : pick(state.legs);
    const winner = state.gameEnded && legs && legs[0] !== legs[1] ? (legs[0] > legs[1] ? 0 : 1) : null;
    const same = row?.mid === state.mid;
    const fromLive = gameRowOfLive(state);
    // 同じゲームの一覧の行には、ライブの Leg 数をチーム ID で重ねる (位置では重ねない)。チームと照合できない
    // ライブは、ライブ自身の行 (n01 の順と名前: 投擲記録と同じ順) で見せる。
    const game: GameRow =
      same && row && flip !== null ? { ...row, sides: row.sides.map((side) => ({ ...side, legsWon: fromLive.sides.find((other) => other.teamId === side.teamId)?.legsWon ?? null })) as GameRow['sides'] } : fromLive;
    return {
      ...entry,
      state: ended ? 'finished' : 'live',
      game: { ...game, finished: ended },
      winner,
      legs: legs ?? [null, null],
      rate: same && flip !== null ? entry.rate : [null, null],
      members: flip === null ? [[], []] : pick([state.sides[0].members, state.sides[1].members]),
      flip,
    };
  });
  const counted: [number, number] = [0, 0];
  for (const game of games) if (game.winner !== null) counted[game.winner] += 1;
  if (!current) return { ...card, games, counted, incomplete: unmatchedEnd(games) };
  const latestFlip = cardFlip(current.sides, card.teams);
  const sets = current.isSchedule && latestFlip !== null;
  const won: [number, number] = sets ? (latestFlip ? [current.sets[1], current.sets[0]] : [current.sets[0], current.sets[1]]) : counted;
  const state: CardState = current.cardEnded ? 'unrecorded' : 'live';
  return { ...card, games, counted: won, incomplete: !sets && unmatchedEnd(games), state, updatedAt: Math.max(card.updatedAt ?? 0, current.updateTime) };
}

/**
 * The live state is of an older game than the one the list holds for the same slot of the same
 * card (the slot replayed): another `mid`, and the list's row updated after it.
 */
export function liveSuperseded(card: MatchCard, latest: LiveState): boolean {
  const row = card.games.find((entry) => entry.slot.schid === latest.schid)?.game;
  return row !== null && row !== undefined && row.mid !== latest.mid && row.updateTime !== null && row.updateTime > latest.updateTime;
}

/** チームと照合できない終了ゲームがある (League Order の集計は不完全)。 */
export function unmatchedEnd(games: readonly { state: GameState; flip: boolean | null }[]): boolean {
  return games.some((game) => game.state === 'finished' && game.flip === null);
}

/**
 * The score to show and whose it is: n01's official score, else League Order's count (n01's live
 * sets when they can be matched to the teams). A count missing a game that cannot be matched to
 * the teams is not shown as the card's score: `incomplete` (集計未確定).
 */
export function cardScore(card: MatchCard): { score: [number, number]; source: 'official' | 'counted' } | { score: null; source: 'incomplete' } | null {
  if (card.official) return { score: card.official, source: 'official' };
  if (card.state === 'scheduled') return null;
  if (card.incomplete) return { score: null, source: 'incomplete' };
  return { score: card.counted, source: 'counted' };
}

export const CARD_STATE_LABELS: Record<CardState, string> = {
  official: '結果確定 (n01)',
  live: '進行中',
  unrecorded: '結果未入力',
  scheduled: '未開催',
};

/** `Team 1001`, `Doubles 501`, `Singles Cricket` from the slot. */
export function slotKindLabel(slot: SeasonSlot): string {
  const people = slot.numPart === 1 ? 'Singles' : slot.numPart === 2 ? 'Doubles' : slot.numPart === 3 ? 'Trios' : /gallon|ガロン/iu.test(slot.label) ? 'Gallon' : 'Team';
  const game = slot.matchType === 'cricket' ? 'Cricket' : slot.startScore ? String(slot.startScore) : '01';
  return `${people} ${game}`;
}

export function slotStructure(slot: SeasonSlot): 'SINGLES' | 'DOUBLES' | 'TRIOS' | 'GALLON' | 'TEAM' {
  if (/gallon|ガロン/iu.test(slot.label)) return 'GALLON';
  return slot.numPart === 1 ? 'SINGLES' : slot.numPart === 2 ? 'DOUBLES' : slot.numPart === 3 ? 'TRIOS' : 'TEAM';
}
