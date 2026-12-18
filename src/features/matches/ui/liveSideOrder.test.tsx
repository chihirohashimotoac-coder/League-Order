import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MatchesApi } from '../api';
import type { AnalyticsTransport } from '../../analytics/api/readApi';
import { RequestGovernor } from '../governor';
import { buildCards, cardScore, cardWithLive } from '../cards';
import { parseFixtures, parseGameRows, parseLive, parseSeasonDocument } from '../parse';
import type { LiveState } from '../parse';
import { TDID, fixtures, gameRow, list, liveBody, side, tournamentDoc } from '../testFixtures';
import { boardCards, officialScore } from './LiveTab';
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
    // 照合不能 (null): 名前 (Corks) からチームを推測せず、Leg 数・残り点数も出さない。
    expect(liveFlip(nameless, teams)).toBeNull();
    expect(liveFlip(null, teams)).toBe(false);
    expect(liveReturnText('シングルス1', nameless, liveFlip(nameless, teams))).toBe('シングルス1 ・ Leg 3');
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

/**
 * AUD-01 (Codex 監査の高): 左右のチーム ID の照合は、両側の ID で「正順・逆順・照合不能」の 3 つ。
 * 照合不能 (片側・両側の欠損、カードにない ID、重複) では、片側の ID からもう片側を推測せず、
 * スコア・成績をどちらのチームにも結び付けない (Leg 数・勝者・獲得ゲーム・出場者を出さない)。
 * n01 のデータは逆順 ([Corks 側, Arrows 側]) で、tpid だけを差し替える。カードは Arrows – Corks。
 */
describe('AUD-01: チーム ID の照合 (正順・逆順・照合不能)', () => {
  const teams = [{ id: 'AAAA' }, { id: 'CCCC' }] as const;
  // [条件, n01 の [左, 右] の tpid, 期待する判定 (false = 正順、true = 逆順、null = 照合不能)]
  const CASES: [string, [string | undefined, string | undefined], boolean | null][] = [
    ['正順', ['AAAA', 'CCCC'], false],
    ['逆順', ['CCCC', 'AAAA'], true],
    ['左側のみ ID 欠損', [undefined, 'AAAA'], null],
    ['右側のみ ID 欠損', ['CCCC', undefined], null],
    ['両側 ID 欠損', [undefined, undefined], null],
    ['対戦カードに属さない ID', ['ZZZZ', 'AAAA'], null],
    ['重複した ID', ['CCCC', 'CCCC'], null],
  ];
  const liveWith = ([left, right]: [string | undefined, string | undefined]): LiveState => liveOf(true, { players: [{ ...CORKS, tpid: left }, { ...ARROWS, tpid: right }] });
  const season = () => parseSeasonDocument(tournamentDoc(), TDID);
  /** シングルス1 の終了した行: n01 の左 (C1) が 1 Leg、右 (A1) が 3 Leg。 */
  const rowWith = ([left, right]: [string | undefined, string | undefined]) => {
    const sides = [side('CCCC', [['c1', 'C1']], 1, 400, 30), side('AAAA', [['a1', 'A1']], 3, 501, 27)].map((entry, i) => ({ ...(entry as object), tpid: [left, right][i] })) as [unknown, unknown];
    return parseGameRows(list([gameRow('c003', 'AAAA', 'CCCC', 'sg01', sides)])).games;
  };
  const sg01 = (card: ReturnType<typeof buildCards>[number]) => card.games.find((entry) => entry.slot.schid === 'sg01')!;
  const c003 = (rows: ReturnType<typeof rowWith>) => buildCards(season(), parseFixtures(fixtures()), rows).find((card) => card.lsid === 'c003')!;

  it('同じゲームの一覧の行とライブ: Leg 数はチーム ID で重ね、ライブが照合不能ならライブ自身の行 (n01 の順と名前) で見せる', () => {
    // 一覧はカードの順 [Arrows, Corks]、ライブは n01 の逆順 [Corks, Arrows] (Arrows が 2 Leg)。
    const rows = parseGameRows(list([gameRow('c003', 'AAAA', 'CCCC', 'sg01', [side('AAAA', [['a1', 'A1']], 0, 0, 0), side('CCCC', [['c1', 'C1']], 0, 0, 0)], { finished: false, mid: 'm_sg01' })])).games;
    const matched = liveOf(true);
    const overlaid = sg01(cardWithLive(c003(rows), new Map([['sg01', matched]]), matched)).game!;
    expect(overlaid.sides.map((entry) => [entry.teamId, entry.legsWon])).toEqual([['AAAA', 2], ['CCCC', 0]]);
    // ライブの右の ID が欠けた: 一覧の名前 (カードの順) に n01 の順の数値を重ねない。
    const unmatched = liveWith(['CCCC', undefined]);
    const game = sg01(cardWithLive(c003(rows), new Map([['sg01', unmatched]]), unmatched));
    expect(game.flip).toBeNull();
    expect(game.game!.sides.map((entry) => [entry.name, entry.legsWon])).toEqual([['Corks', 0], ['Arrows', 2]]);
  });

  it('ボードのカード見出し: 照合できない行 (ID の重複) の名前でチーム名を補わない', () => {
    const named = { ...season(), teams: new Map<string, string>() };
    const rows = rowWith(['CCCC', 'CCCC']);
    rows[0].sides[0].name = 'Corks';
    rows[0].sides[1].name = 'Arrows';
    expect(boardCards(named, rows)[0].teams).toEqual([{ id: 'AAAA', name: 'AAAA' }, { id: 'CCCC', name: 'CCCC' }]);
  });

  for (const [label, ids, expected] of CASES) {
    it(`${label}: ライブの判定と「ライブに戻る」`, () => {
      const live = liveWith(ids);
      expect(liveFlip(live, teams)).toBe(expected);
      // ライブの n01 の値: Leg [0, 2]、残り [120, 40]。
      const text = { false: 'シングルス1 ・ Leg 3 ・ 0-2 ・ 残り 120 / 40', true: 'シングルス1 ・ Leg 3 ・ 2-0 ・ 残り 40 / 120', null: 'シングルス1 ・ Leg 3' }[String(expected)];
      expect(liveReturnText('シングルス1', live, liveFlip(live, teams))).toBe(text);
    });

    it(`${label}: 日程・結果のカード (試合一覧の行)`, () => {
      const card = c003(rowWith(ids));
      const game = sg01(card);
      expect(game.state).toBe('finished');
      expect(game.flip).toBe(expected);
      if (expected === null) {
        expect([game.winner, game.legs, game.rate, game.members]).toEqual([null, [null, null], [null, null], [[], []]]);
        expect(card.counted).toEqual([0, 0]);
      } else {
        // 勝者は A1 (Arrows = カードの 0)。
        expect(game.winner).toBe(expected ? 0 : 1);
        expect(game.legs).toEqual(expected ? [3, 1] : [1, 3]);
        expect(game.members).toEqual(expected ? [['A1'], ['C1']] : [['C1'], ['A1']]);
      }
    });

    it(`${label}: 日程・結果のカード (ライブの状態を重ねる)`, () => {
      const live = liveWith(ids);
      const card = cardWithLive(c003([]), new Map([['sg01', live]]), live);
      const game = sg01(card);
      expect(game.flip).toBe(expected);
      if (expected === null) {
        expect([game.winner, game.legs, game.members]).toEqual([null, [null, null], [[], []]]);
        // カードの獲得ゲームも、照合できない n01 の sets からは取らない。
        expect(card.counted).toEqual([0, 0]);
      } else {
        expect(game.legs).toEqual(expected ? [2, 0] : [0, 2]);
        expect(game.members).toEqual(expected ? [['A1'], ['C1']] : [['C1'], ['A1']]);
        expect(card.counted).toEqual(expected ? [5, 2] : [2, 5]);
      }
    });

    it(`${label}: ライブのボード (獲得ゲーム)`, () => {
      const board = boardCards(season(), rowWith(ids))[0];
      expect(board.teams.map((team) => team.id)).toEqual(['AAAA', 'CCCC']);
      expect(board.won).toEqual(expected === null ? [0, 0] : expected ? [1, 0] : [0, 1]);
    });
  }
});

/**
 * AUD-01: 対戦全体の獲得ゲーム。情報源は (1) n01 の公式結果 (2) 両チームを照合できるライブの獲得セット数
 * (3) League Order のゲーム結果の集計 の順。(3) に照合できない終了ゲームがあれば不完全 (集計未確定) とし、
 * 確定スコアとして出さず、順位予測にも使わない。カードは Arrows – Corks、ゲームは一覧の行。
 */
describe('AUD-01: 対戦全体の獲得ゲーム (照合できない終了ゲームを含む集計は未確定)', () => {
  const season = (results = {}) => parseSeasonDocument(tournamentDoc(results), TDID);
  type Ids = [string | undefined, string | undefined];
  /** 終了した行。`ids` は n01 の [左, 右] の tpid、`aWins` は Arrows (AAAA の側) の勝ち。 */
  const row = (schid: string, ids: Ids, aWins: boolean, finished = true) => {
    const legs: [number, number] = aWins ? [2, 0] : [0, 2];
    // n01 の左が Corks の行 (逆順) なら Leg 数も入れ替える。
    const order = ids[0] === 'AAAA' || (ids[0] === undefined && ids[1] !== 'AAAA') ? legs : ([legs[1], legs[0]] as [number, number]);
    const sides = [side('XXXX', [['x1', 'X1']], order[0], 0, 0), side('YYYY', [['y1', 'Y1']], order[1], 0, 0)].map((entry, i) => ({ ...(entry as object), tpid: ids[i] })) as [unknown, unknown];
    return gameRow('c003', 'AAAA', 'CCCC', schid, sides, { finished, start: 1_800_000_000 + Number(schid.slice(-1)) });
  };
  const c003 = (rows: unknown[], results = {}) => buildCards(season(results), parseFixtures(fixtures()), parseGameRows(list(rows)).games).find((card) => card.lsid === 'c003')!;
  const FORWARD: Ids = ['AAAA', 'CCCC'];
  const REVERSED: Ids = ['CCCC', 'AAAA'];
  const UNMATCHED: Ids = [undefined, 'AAAA'];

  it('正順・逆順の正常な対戦: League Order の集計をそのまま (従来どおり)', () => {
    expect(cardScore(c003([row('tm01', FORWARD, true), row('db01', REVERSED, false), row('db02', REVERSED, true)]))).toEqual({ score: [2, 1], source: 'counted' });
  });

  it('照合できない終了ゲームを含む対戦: 集計未確定 (確定スコアとして出さない)', () => {
    const card = c003([row('tm01', FORWARD, true), row('db01', UNMATCHED, false), row('db02', REVERSED, true)]);
    expect(card.counted).toEqual([2, 0]);
    expect(cardScore(card)).toEqual({ score: null, source: 'incomplete' });
  });

  it('すべての終了ゲームが照合できない対戦: 集計未確定 (0-0 にしない)', () => {
    expect(cardScore(c003([row('tm01', UNMATCHED, true), row('db01', ['ZZZZ', 'AAAA'], false)]))).toEqual({ score: null, source: 'incomplete' });
  });

  it('公式結果があれば、照合できないゲームがあっても公式結果', () => {
    const card = c003([row('tm01', UNMATCHED, true)], { '0_c003': { AAAA: { CCCC: { r: 3 } }, CCCC: { AAAA: { r: 2 } } } });
    expect(cardScore(card)).toEqual({ score: [3, 2], source: 'official' });
  });

  it('照合できるライブの獲得セット数があれば、それを (照合できない終了ゲームがあっても)', () => {
    const card = c003([row('tm01', FORWARD, true), row('db01', UNMATCHED, false)]);
    // ライブは逆順 [Corks, Arrows] で照合でき、sets [2, 5] (Arrows 5)。
    const live = liveOf(true);
    expect(cardScore(cardWithLive(card, new Map([['sg01', live]]), live))).toEqual({ score: [5, 2], source: 'counted' });
    // ライブも照合できなければ、集計は未確定のまま。
    const unmatched = liveOf(true, { players: [{ ...CORKS, tpid: undefined }, ARROWS] });
    expect(cardScore(cardWithLive(card, new Map([['sg01', unmatched]]), unmatched))).toEqual({ score: null, source: 'incomplete' });
  });

  it('通常の進行中の 0-0: 終了ゲームがなければ 0-0 のまま (未確定にしない)', () => {
    const card = c003([row('tm01', UNMATCHED, true, false)]);
    expect(card.state).toBe('live');
    expect(cardScore(card)).toEqual({ score: [0, 0], source: 'counted' });
  });

  it('照合できないデータから正常なデータに更新されたら、集計に戻る', () => {
    expect(cardScore(c003([row('tm01', UNMATCHED, true)]))?.source).toBe('incomplete');
    expect(cardScore(c003([row('tm01', FORWARD, true)]))).toEqual({ score: [1, 0], source: 'counted' });
  });

  it('ライブのボード: 照合できない終了ゲームがあるカードは未確定の印を持つ', () => {
    const rows = parseGameRows(list([row('tm01', FORWARD, true), row('db01', UNMATCHED, false)])).games;
    expect(boardCards(season(), rows)[0]).toMatchObject({ won: [1, 0], incomplete: true });
    expect(boardCards(season(), parseGameRows(list([row('tm01', FORWARD, true), row('db01', REVERSED, false)])).games)[0]).toMatchObject({ won: [1, 1], incomplete: false });
  });

  it('ライブのボード: 公式結果はボードのチームの順にそろえる (ボードと対戦カードの左右が逆でも)', () => {
    const results = { '0_c003': { AAAA: { CCCC: { r: 3 } }, CCCC: { AAAA: { r: 2 } } } };
    const cards = buildCards(season(results), parseFixtures(fixtures()), []);
    const board = boardCards(season(results), parseGameRows(list([row('tm01', UNMATCHED, true)])).games)[0];
    const score = (teams: typeof board.teams) => Object.fromEntries(officialScore(cards, { ...board, teams })!.map((value, i) => [teams[i].id, value]));
    expect(score(board.teams)).toEqual({ AAAA: 3, CCCC: 2 });
    expect(score([board.teams[1], board.teams[0]])).toEqual({ AAAA: 3, CCCC: 2 });
    expect(officialScore(buildCards(season(), parseFixtures(fixtures()), []), board)).toBeNull();
  });
});
