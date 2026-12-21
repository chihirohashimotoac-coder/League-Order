import { expect, type Page } from '@playwright/test';
import { N01_API_BASE_URL } from '../src/integrations/n01/endpoints';
import { LGID, SLOTS, TDID, gameRow, liveBody, list, side, tournamentDoc } from '../src/features/matches/testFixtures';
import { SG01_LIVE, leg } from './liveNight';

/**
 * A league night with any number of cards on today's board (canned n01, no network), for the
 * 本日の対戦 list (U-15): one card, a few, or many; each in its own state.
 *
 * - `live`: ガロン・ダブルス1・2 over, シングルス1 in progress (its `match/live` answers).
 * - `break`: ガロン over, nothing in progress (休憩中).
 * - `finished`: all five games over (終了).
 * - `pending`: no game yet; its fixture is dated today (開始前).
 *
 * Card `i` is in division `floor(i / 2)`; each division has four teams (16 teams, 8 cards at most).
 * Card `i` plays teams `4d + 2 (i mod 2)` and `4d + 2 (i mod 2) + 1`, lsid `c10i`. Team `k` is `TEAMS[k]`
 * (id: its letter four times: AAAA, BBBB, …). Game rows are served in the order of `starts`,
 * so a test can reorder the board's input (n01 lists games by start time, not by card).
 */
export const TEAMS = ['Arrows', 'Bulls', 'Corks', 'Doubles', 'Eagles', 'Falcons', 'Giants', 'Hawks', 'Ibis', 'Jets', 'Kings', 'Lions', 'Maples', 'Nets', 'Owls', 'Pikes'] as const;
export const teamId = (index: number): string => String.fromCharCode(65 + index).repeat(4);
export type CardState = 'live' | 'break' | 'finished' | 'pending';

const SURNAMES = ['青木', '井上', '上田', '遠藤', '加藤', '木村', '工藤', '小林', '佐藤', '鈴木', '瀬川', '曽根', '田中', '千葉', '津田', '寺田'];
const members = (team: number): [string, string][] => [0, 1, 2, 3].map((j) => [`${teamId(team)}${j + 1}`, `${SURNAMES[(team + j * 3) % 16]} ${TEAMS[team]}${j + 1}`]);

export interface BoardWorldCard {
  state: CardState;
  /** Games won by the first / second team in the finished games (default 2-1 for the first). */
  won?: [number, number];
}

export interface BoardWorldOptions {
  /** The cards of the night, in the order their first game was started (index = card). A function: read on every request (a card can start, break or end meanwhile; the count stays). */
  cards: BoardWorldCard[] | (() => BoardWorldCard[]);
  /** Arrows is the user's own team (a team made from ATDO, `kalavinka`): the league id is ATDO's. */
  ownTeam?: string;
}

export const lsidOf = (index: number): string => `c10${index}`;
export const teamsOf = (index: number): [number, number] => {
  const first = Math.floor(index / 2) * 4 + (index % 2) * 2;
  return [first, first + 1];
};
export const tmidOf = (index: number): string => `${TDID}_lg_${Math.floor(index / 2)}_${lsidOf(index)}_${teamId(teamsOf(index)[0])}_${teamId(teamsOf(index)[1])}`;

/** Today's date in JST as a fixture title (`第2戦 11月27日`). */
const todayTitle = (now: number): string => {
  const d = new Date(now + 9 * 3_600_000);
  return `第2戦 ${d.getUTCMonth() + 1}月${d.getUTCDate()}日`;
};

export async function serveBoard(page: Page, options: BoardWorldOptions): Promise<string[]> {
  const log: string[] = [];
  const now = Date.now();
  const cardsNow = (): BoardWorldCard[] => (typeof options.cards === 'function' ? options.cards() : options.cards);
  const count = cardsNow().length;
  const names = [...TEAMS].map((name, index) => (index === 0 && options.ownTeam ? options.ownTeam : name));
  const divisions = Math.max(1, Math.ceil(count / 2));
  const teamCount = divisions * 4;
  const doc = tournamentDoc(
    {},
    {
      entry_list: Array.from({ length: teamCount }, (_, k) => ({ tpid: teamId(k), name: names[k] })),
      lg_title: Array.from({ length: divisions }, (_, d) => `${String.fromCharCode(65 + d)} Division`),
      lg_table: Array.from({ length: divisions }, (_, d) => [0, 1, 2, 3].map((k) => teamId(d * 4 + k))),
    },
  );
  const docText = options.ownTeam ? JSON.stringify(doc).replaceAll(LGID, 'lg_l3hI_3397') : JSON.stringify(doc);
  const fixtureBody = {
    result: 0,
    tdid: TDID,
    swiss: 0,
    schedule: Array.from({ length: divisions }, (_, d) =>
      [0, 1]
        .map((half) => d * 2 + half)
        .filter((i) => i < count)
        .map((i) => ({ p: teamsOf(i).map(teamId), lsid: lsidOf(i), t: todayTitle(now) })),
    ),
  };
  const slotIds = SLOTS.map((slot) => slot.schid);
  const doneCount = (card: BoardWorldCard): number => (card.state === 'finished' ? 5 : card.state === 'live' ? 3 : card.state === 'break' ? 1 : 0);
  const rows = (): unknown[] =>
    cardsNow().flatMap((card, i) => {
      const [a, b] = teamsOf(i);
      const done = doneCount(card);
      const won = card.won ?? [2, 1];
      // The games' winners: the first team wins the first `won[0]` finished games, the second the rest.
      const winnerOf = (n: number): 0 | 1 => (n < won[0] ? 0 : 1);
      return slotIds.slice(0, card.state === 'live' ? 4 : done).map((schid, n) => {
        const people = (team: number): [string, string][] => (schid === 'tm01' ? members(team) : schid.startsWith('db') ? members(team).slice(0, 2) : members(team).slice(0, 1));
        const unfinished = card.state === 'live' && n === 3;
        const w = winnerOf(n);
        const legs = unfinished ? [1, 1] : w === 0 ? [2, 0] : [0, 2];
        const row = gameRow(lsidOf(i), teamId(a), teamId(b), schid, [side(teamId(a), people(a), legs[0], 800 + n, 45), side(teamId(b), people(b), legs[1], 700 + n, 45)], {
          start: 1_800_000_000 + i * 10_000 + n * 600,
          finished: !unfinished,
          mid: `${lsidOf(i)}_${schid}`,
        });
        return { ...(row as object), tmid: tmidOf(i) };
      });
    });
  await page.route(`${N01_API_BASE_URL}/**`, async (route) => {
    const url = new URL(route.request().url());
    const operation = url.pathname.replace(/^.*\/api\/v1\//u, '');
    const q = url.searchParams;
    log.push(`${operation}?${q.toString()}`);
    let body: unknown = null;
    if (operation === 'league/tournament/list') body = { result: 0, league: { lgid: 'lg_l3hI_3397', title: 'ATDO' }, list: [{ tdid: TDID, title: 'Test League 1st', status: 30, t_date: 1_800_000_000, createTime: 1_790_000_000 }] };
    else if (operation === 'tournament/get') body = JSON.parse(docText);
    else if (operation === 'league/schedule/get') body = fixtureBody;
    else if (operation === 'tournament/standings') body = { result: -51 };
    else if (operation === 'match/list') body = list(rows());
    else if (operation === 'match/live') {
      const index = cardsNow().findIndex((_, i) => tmidOf(i) === q.get('tmid'));
      const card = cardsNow()[index];
      if (card?.state === 'live') {
        const [a, b] = teamsOf(index);
        body = liveBody({
          mid: `${lsidOf(index)}_sg01`,
          scid: `scid_${lsidOf(index)}`,
          tmid: tmidOf(index),
          schid: 'sg01',
          title: 'Test League A Division シングルス1',
          sets: [2, 1],
          legs: [1, 1],
          current_leg: 2,
          players: [
            { name: names[a], tpid: teamId(a), order: members(a).slice(0, 1).map(([oid, name]) => ({ oid, name })) },
            { name: names[b], tpid: teamId(b), order: members(b).slice(0, 1).map(([oid, name]) => ({ oid, name })) },
          ],
          leg: { ...SG01_LIVE, thrower: 1, round: 4, member: { oid: members(b)[0][0], name: members(b)[0][1] } },
        });
      }
    } else if (operation === 'match/throws') {
      const mid = q.get('mid') ?? '';
      const live = mid.endsWith('_sg01');
      body = { result: 0, changed: 1, mid, match_type: '01', end_match: live ? 0 : 1, current_leg: live ? 2 : undefined, updateTime: 1_800_000_500_000, leg_data: live ? [leg(0, 0, [[100, 140, 60, 100, 61, 40], [60, 81, 45, 100, 60]], 0), leg(1, 1, [[45, 60, 85, 41, 100], [140, 100, 95, 100, 34, 32]], 1), SG01_LIVE] : [] };
    } else if (operation === 'team/order/list') body = { result: 0, list: [] };
    else if (operation === 'tournament/stats') body = { result: 0, stats: {} };
    else if (operation === 'team/player/list') body = { result: 0, list: [] };
    if (body === null) return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ result: -1, error: 'not found' }) });
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body), headers: { 'access-control-allow-origin': '*' } });
  });
  return log;
}

/**
 * The switch line is docked and under the pointer: in the frame it shows, the page below can still
 * answer a hit-test, and a click then makes the browser scroll to look for the button.
 */
export async function switchReady(page: Page): Promise<void> {
  await expect(page.getByTestId('board-dock')).toHaveAttribute('data-docked', 'true');
  await expect
    .poll(() =>
      page.evaluate(() => {
        const b = document.querySelector('[data-testid="board-switch"]')!.getBoundingClientRect();
        return !!document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2)?.closest('[data-testid="board-switch"]');
      }),
    )
    .toBe(true);
}

/** Taps row `index` of the opened panel the way a finger does: where the row is, once it is under the pointer. */
export async function tapPanelRow(page: Page, index: number): Promise<void> {
  const row = page.getByTestId('panel-tile').nth(index);
  await expect
    .poll(() =>
      row.evaluate((el) => {
        const b = el.getBoundingClientRect();
        return !!document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2)?.closest('[data-testid="panel-tile"]');
      }),
    )
    .toBe(true);
  const at = (await row.boundingBox())!;
  await page.mouse.click(at.x + at.width / 2, at.y + at.height / 2);
}

/** The page has its full height (the card's sheets are read): a scroll asked for now is not cut short. */
export async function settled(page: Page): Promise<void> {
  let last = -1;
  await expect
    .poll(async () => {
      const now = await page.evaluate(() => document.documentElement.scrollHeight);
      const same = now === last;
      last = now;
      await page.waitForTimeout(250);
      return same;
    })
    .toBe(true);
}
