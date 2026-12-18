import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MatchesApi } from '../api';
import type { AnalyticsTransport } from '../../analytics/api/readApi';
import { RequestGovernor } from '../governor';
import { parseGameRows, parseLive, parseSeasonDocument } from '../parse';
import type { LiveState } from '../parse';
import { TDID, gameRow, list, liveBody, side, tournamentDoc } from '../testFixtures';
import { boardCards } from './LiveTab';
import { LiveSheet, type PlayerLevel } from './LiveSheet';
import { liveFlip, liveReturnText } from './MatchParts';

/**
 * AUD-01: ライブ観戦の左右。対戦カードは [Arrows, Corks] の順。n01 の `match/live` は同じゲームを
 * [Corks, Arrows] の順で返すことがある。表示はカードの順 (左 Arrows・右 Corks) にそろえ、計算は
 * n01 の順のまま (`flip` は表示だけを入れ替える)。左右で値が違うデータで確かめる (同じ値では反転が見えない)。
 */

afterEach(() => {
  cleanup();
});

type Throw = { p: 0 | 1; r: number; score: number; left: number; darts: number; finish?: number };

/** 501 の Leg: `scores[p]` を `first` から交互に投げる。0 になった側の勝ち。 */
function leg(index: number, first: 0 | 1, scores: [number[], number[]], ended: boolean): Record<string, unknown> {
  const left: [number, number] = [501, 501];
  const throws: Throw[] = [];
  for (let r = 0; r < Math.max(scores[0].length, scores[1].length); r += 1) {
    for (const p of first === 0 ? ([0, 1] as const) : ([1, 0] as const)) {
      const score = scores[p][r];
      if (score === undefined) continue;
      left[p] -= score;
      throws.push({ p, r: r + 1, score, left: left[p], darts: 3, ...(left[p] === 0 ? { finish: 1 } : {}) });
    }
  }
  const winner = left[0] === 0 ? 0 : left[1] === 0 ? 1 : null;
  return { leg: index, first, end: ended ? 1 : 0, winner, time: 1_800_000_000_000 + index, start: [501, 501], left, darts: [scores[0].length * 3, scores[1].length * 3], throws };
}

/** 同じ Leg を、n01 の左右を入れ替えて。 */
function swapLeg(entry: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...entry };
  for (const key of ['first', 'winner', 'thrower']) if (entry[key] === 0 || entry[key] === 1) out[key] = 1 - (entry[key] as number);
  for (const key of ['start', 'left', 'darts', 'score', 'marks']) if (Array.isArray(entry[key])) out[key] = [...(entry[key] as unknown[])].reverse();
  out.throws = (entry.throws as Throw[]).map((t) => ({ ...t, p: 1 - t.p }));
  return out;
}

// n01 の順 [Corks, Arrows]: Arrows が Leg 1・2 を取り、Leg 3 の途中 (Corks 残り 120・Arrows 残り 40、次は Corks)。
const N01_HISTORY = [leg(0, 0, [[60, 60, 60], [180, 180, 141]], true), leg(1, 1, [[100, 100, 100], [140, 140, 140, 81]], true)];
const N01_LIVE_LEG = { ...leg(2, 0, [[100, 140, 141], [180, 140, 141]], false), thrower: 0, round: 4, member: { oid: 'c1', name: 'C1' } };
const ARROWS = { name: 'Arrows', tpid: 'AAAA', order: [{ oid: 'a1', name: 'A1' }] };
const CORKS = { name: 'Corks', tpid: 'CCCC', order: [{ oid: 'c1', name: 'C1' }] };

/** n01 が返すライブの状態: `reversed` は [Corks, Arrows] (監査の例)、そうでなければカードの順。 */
function liveOf(reversed: boolean, extra: Record<string, unknown> = {}): LiveState {
  const body = liveBody({
    mid: 'm_sg01',
    current_leg: 2,
    format: { limit_leg: 3, limit_set: 1, draw_mode: 0, schedule: 1, start_score: 501 },
    show_sets: 0,
    players: [CORKS, ARROWS],
    sets: [2, 5],
    legs: [0, 2],
    stats: [{ avg: 50, score: 0, darts: 0 }, { avg: 90, score: 0, darts: 0 }],
    leg: N01_LIVE_LEG,
    ...extra,
  });
  const state = parseLive(
    reversed
      ? body
      : {
          ...body,
          players: [...(body.players as unknown[])].reverse(),
          sets: [...(body.sets as number[])].reverse(),
          legs: [...(body.legs as number[])].reverse(),
          stats: [...(body.stats as unknown[])].reverse(),
          leg: swapLeg(body.leg as Record<string, unknown>),
        },
  );
  if (!state.changed) throw new Error('unchanged');
  return state;
}

/** このゲームの `match/throws` (ライブの状態と同じ n01 の順)。 */
function apiOf(reversed: boolean): MatchesApi {
  const transport: AnalyticsTransport = {
    request: async (operation) => {
      if (operation !== 'match/throws') throw new Error(`unexpected ${operation}`);
      const legs = [...N01_HISTORY, N01_LIVE_LEG];
      return { result: 0, changed: 1, mid: 'm_sg01', updateTime: 1_800_000_000_100, current_leg: 2, end_match: 0, leg_data: reversed ? legs : legs.map(swapLeg) };
    },
  };
  return new MatchesApi({ transport, governor: new RequestGovernor(100_000), pollPerMinute: 100_000 });
}

const flush = async (): Promise<void> => {
  await act(async () => {
    for (let i = 0; i < 12; i += 1) await Promise.resolve();
  });
};

const clean = (text: string | null): string => (text ?? '').replace(/\s+/gu, ' ').trim();
/** 各ノードの文字列。表の行はセルを空白でつなぐ。 */
const texts = (nodes: Iterable<Element>): string[] =>
  [...nodes].map((node) => (node.tagName === 'TR' ? clean([...node.children].map((cell) => cell.textContent).join(' ')) : clean(node.textContent)));
const level = (oid: string, name: string, teamId: string, average: number): PlayerLevel => ({ oid, name, teamId, average, legs: 30, legsWon: 20 });
/** シーズン成績を、状態の n01 の順で (LiveTab と同じ組み立て方)。 */
const levelsOf = (live: LiveState): [PlayerLevel[], PlayerLevel[]] =>
  [0, 1].map((i) => (live.sides[i].teamId === 'AAAA' ? [level('a1', 'A1', 'AAAA', 75.15)] : [level('c1', 'C1', 'CCCC', 48.5)])) as [PlayerLevel[], PlayerLevel[]];

/** スコアボードの表示を、左から右へ。 */
function shown(): Record<string, unknown> {
  const board = screen.getByTestId('live-board');
  const sheet = within(board.querySelector('[data-testid="live-scroll"]') as HTMLElement).getByTestId('score-sheet');
  return {
    names: texts(board.querySelectorAll('[data-testid="ns-name"]')),
    left: texts(board.querySelectorAll('.ns-big')),
    next: texts(board.querySelectorAll('[data-testid="next-thrower"]')),
    nextColumn: board.querySelector('[data-testid="next-thrower"]')!.closest('.ns-col')!.className,
    legs: board.querySelector('.ns-legs')!.getAttribute('aria-label'),
    sheet: texts(sheet.querySelectorAll('tbody tr')).slice(0, 4),
    stats: texts(screen.getByLabelText('このゲームのスタッツ').querySelectorAll('tr')),
    recent: texts(board.querySelectorAll('.ns-form tr')),
    race: texts(board.querySelectorAll('.race-key')),
    finish: texts(board.querySelectorAll('.fc-row')),
    levels: texts(board.querySelectorAll('[data-testid="player-levels"] ul')),
    legTabs: texts(board.querySelectorAll('.leg-tab')),
    legList: texts(board.querySelectorAll('ol.ns-legs li')),
    route: board.querySelector('[data-testid="checkout-route"]')?.textContent ?? null,
  };
}

const chances = (): { text: string[]; width: string[] } => ({
  text: texts(screen.getByTestId('live-board').querySelectorAll('.ns-chance > span:last-child')),
  width: [...screen.getByTestId('live-board').querySelectorAll<HTMLElement>('.ns-chance .bar i')].map((bar) => bar.style.width),
});

async function renderSheet(reversed: boolean, flip: boolean, onPlayer?: (player: { oid: string; name: string; teamId: string | null }) => void) {
  const live = liveOf(reversed);
  const view = render(<LiveSheet api={apiOf(reversed)} live={live} levels={levelsOf(live)} onPlayer={onPlayer} flip={flip} />);
  await flush();
  await flush();
  return view;
}

describe('AUD-01: the live sheet in the card’s order', () => {
  it('n01’s order reversed: left is the card’s first team — names, points left, legs, who throws next, the sheet', async () => {
    await renderSheet(true, true);
    const view = shown();
    expect(view.names).toEqual(['A1', '* C1']);
    expect(view.left).toEqual(['40', '120C1']);
    expect(view.next).toEqual(['120C1']);
    expect(view.nextColumn).toContain('side-1');
    expect(view.legs).toBe('Leg 2 対 0');
    // 開始行、次に 1 ラウンド目: 左に Arrows 180 / 321、右に Corks 100 / 401 (中央はダーツ数 3)。
    expect((view.sheet as string[])[0]).toBe('501 501');
    expect((view.sheet as string[])[1]).toBe('180 321 3 100 401');
    // 各 Leg の勝者 (n01 の side) と、投げる側 (Corks、残り 120) のルートは、名前が正しいまま。
    expect(view.legTabs).toEqual(['Leg 1A1 9本', 'Leg 2A1 12本', 'Leg 3 進行中']);
    expect(view.route).toContain('C1 残り 120');
  });

  it('the same game in the card’s own order (flip false) shows the same screen', async () => {
    await renderSheet(true, true);
    const reversed = shown();
    cleanup();
    await renderSheet(false, false);
    expect(shown()).toEqual(reversed);
  });

  it('figures, charts and season figures follow the columns (the left column is Arrows)', async () => {
    await renderSheet(true, true);
    const view = shown();
    // Arrows は 30 本で 1463 点、Corks は 27 本で 861 点。
    expect((view.stats as string[])[0]).toBe('146.30 3 Darts 95.67');
    expect((view.stats as string[]).find((row) => row.includes('High Finish'))).toBe('141 High Finish —');
    expect(view.race).toEqual(['A1', 'C1']);
    // 線も凡例と同じ順: c0 (Arrows、残り 40) の最後の点は c1 (Corks、残り 120) より下 (y が大きい)。
    const lastY = (line: string): number => Number([...screen.getByTestId('race-chart').querySelectorAll(`.line.${line} circle`)].at(-1)!.getAttribute('cy'));
    expect(lastY('c0')).toBeGreaterThan(lastY('c1'));
    expect((view.finish as string[])[0]).toMatch(/^A1/u);
    expect((view.finish as string[])[1]).toMatch(/^C1/u);
    expect((view.levels as string[])[0]).toContain('A1');
    expect((view.levels as string[])[0]).toContain('75.15');
    expect((view.levels as string[])[1]).toContain('C1');
    expect((view.recent as string[])[0]).toBe('153.7 ↑ 直近3ラウンド平均 127.0 ↑');
  });

  it('the reference chances swap their sides with their rounded figures intact (the bar is the left side’s)', async () => {
    await renderSheet(true, false);
    const n01 = chances();
    cleanup();
    await renderSheet(true, true);
    const card = chances();
    expect(n01.text.length).toBe(2);
    const swap = (text: string): string => text.split(' - ').reverse().join(' - ');
    expect(card.text).toEqual(n01.text.map(swap));
    card.text.forEach((text, i) => expect(card.width[i]).toBe(text.split(' - ')[0]));
    // 左の Arrows が残り 40 対 120 でリード: 左が優勢。
    expect(Number.parseInt(card.text[0], 10)).toBeGreaterThan(50);
  });

  it('a player’s name opens their card with their own id and team, whichever column they are in', async () => {
    const onPlayer = vi.fn();
    await renderSheet(true, true, onPlayer);
    const lists = screen.getByTestId('player-levels').querySelectorAll('ul');
    fireEvent.click(within(lists[0] as HTMLElement).getByRole('button', { name: 'A1' }));
    fireEvent.click(within(lists[1] as HTMLElement).getByRole('button', { name: 'C1' }));
    expect(onPlayer.mock.calls).toEqual([[{ oid: 'a1', name: 'A1', teamId: 'AAAA' }], [{ oid: 'c1', name: 'C1', teamId: 'CCCC' }]]);
  });

  it('an earlier leg opens in the card’s order and one tap returns to the live leg', async () => {
    await renderSheet(true, true);
    fireEvent.click(screen.getAllByRole('button', { name: /^Leg 1/u })[0]);
    const past = screen.getByTestId('past-leg');
    const rows = texts(within(past).getByTestId('score-sheet').querySelectorAll('tbody tr'));
    // Leg 1: Corks (n01 の side 0) が先攻。左に Arrows の 180、右に Corks の 60。
    expect(rows[1]).toBe('180 321 3 60 441');
    fireEvent.click(screen.getByTestId('back-to-live-leg'));
    expect(screen.queryByTestId('past-leg')).toBeNull();
    expect(shown().left).toEqual(['40', '120C1']);
  });

  it('doubles and cricket: members, points and marks in the card’s order', async () => {
    const cricketLeg = {
      leg: 0,
      first: 0,
      end: 0,
      winner: null,
      thrower: 1,
      numbers: [20, 19, 18, 17, 16, 15, 25],
      marks: [
        [0, 1, 0, 0, 0, 0, 0],
        [3, 3, 2, 0, 0, 0, 0],
      ],
      score: [0, 40],
      member: { oid: 'a2', name: 'A2' },
      throws: [
        { p: 0, r: 1, h: [[19, 1]], marks: 1, points: 0 },
        { p: 1, r: 1, h: [[20, 3], [19, 3], [18, 2]], marks: 8, points: 40 },
      ],
    };
    const live = parseLive(
      liveBody({
        mid: 'm_db02',
        match_type: 'cricket',
        current_leg: 0,
        legs: [0, 1],
        players: [
          { name: 'Corks', tpid: 'CCCC', order: [{ oid: 'c1', name: 'C1' }, { oid: 'c2', name: 'C2' }] },
          { name: 'Arrows', tpid: 'AAAA', order: [{ oid: 'a1', name: 'A1' }, { oid: 'a2', name: 'A2' }] },
        ],
        leg: cricketLeg,
      }),
    );
    if (!live.changed) throw new Error('unchanged');
    const transport: AnalyticsTransport = { request: async () => ({ result: 0, changed: 1, mid: 'm_db02', updateTime: 1, current_leg: 0, end_match: 0, leg_data: [cricketLeg] }) };
    render(<LiveSheet api={new MatchesApi({ transport, governor: new RequestGovernor(100_000), pollPerMinute: 100_000 })} live={live} flip />);
    await flush();
    const board = screen.getByTestId('live-board');
    expect(texts(board.querySelectorAll('[data-testid="ns-name"]'))).toEqual(['A1 / A2', '* C1 / C2']);
    expect(texts(board.querySelectorAll('.ns-big'))).toEqual(['40A2', '0']);
    expect(board.querySelector('.ns-legs')!.getAttribute('aria-label')).toBe('Leg 1 対 0');
    // 20: 左の Arrows はクローズ (Ⓧ)、Corks はなし。19: Arrows Ⓧ、Corks /。
    const rows = texts(within(board).getByTestId('score-sheet').querySelectorAll('tr'));
    expect(rows[0]).toBe('Ⓧ 20');
    expect(rows[1]).toBe('Ⓧ 19 /');
  });
});

describe('AUD-01: ライブに戻る (LiveReturn) in the card’s order', () => {
  it('legs and points left of the live game, flipped only when n01’s left is the card’s second team', () => {
    const live = liveOf(true);
    expect(liveReturnText('シングルス1', live, true)).toBe('シングルス1 ・ Leg 3 ・ 2-0 ・ 残り 40 / 120');
    expect(liveReturnText('シングルス1', live, false)).toBe('シングルス1 ・ Leg 3 ・ 0-2 ・ 残り 120 / 40');
    expect(liveReturnText('シングルス1', liveOf(false), false)).toBe('シングルス1 ・ Leg 3 ・ 2-0 ・ 残り 40 / 120');
  });

  it('flip by team id only: n01’s order reversed flips, the same order does not, a missing team id is not guessed from a name', () => {
    const teams = [{ id: 'AAAA' }, { id: 'CCCC' }] as const;
    expect(liveFlip(liveOf(true), teams)).toBe(true);
    expect(liveFlip(liveOf(false), teams)).toBe(false);
    const nameless = liveOf(true, { players: [{ ...CORKS, tpid: undefined }, { ...ARROWS, tpid: undefined }] });
    expect(nameless.sides[0].teamId).toBeNull();
    expect(nameless.sides[0].name).toBe('Corks');
    expect(liveFlip(nameless, teams)).toBe(false);
    expect(liveFlip(null, teams)).toBe(false);
    expect(liveReturnText('シングルス1', nameless, liveFlip(nameless, teams))).toBe('シングルス1 ・ Leg 3 ・ 0-2 ・ 残り 120 / 40');
  });

  it('ボードのカード見出し: シーズンにチーム名がなければ、同じチーム ID の側の名前を使う (位置では取らない)', () => {
    const season = { ...parseSeasonDocument(tournamentDoc(), TDID), teams: new Map<string, string>() };
    // n01 の一覧は [Corks, Arrows] の順、カード (tmid) は Arrows – Corks。
    const rows = parseGameRows(list([{ ...(gameRow('c003', 'AAAA', 'CCCC', 'sg01', [side('CCCC', [['c1', 'C1']], 0, 0, 3), side('AAAA', [['a1', 'A1']], 1, 0, 3)]) as object) }])).games;
    rows[0].sides[0].name = 'Corks';
    rows[0].sides[1].name = 'Arrows';
    expect(boardCards(season, rows)[0].teams).toEqual([{ id: 'AAAA', name: 'Arrows' }, { id: 'CCCC', name: 'Corks' }]);
  });
});
