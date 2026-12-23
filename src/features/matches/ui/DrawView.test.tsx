import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MatchesApi } from '../api';
import type { AnalyticsOperation, AnalyticsTransport } from '../../analytics/api/readApi';
import { RequestGovernor } from '../governor';
import { HUB_DRAW_MS, HUB_IDLE_MS, HUB_LIVE_MS, TournamentHub } from './CompetitionViews';
import { WatchShownContext } from './useScreenWake';

/**
 * 「試合」タブの対戦表 (TournamentHub → DrawView): 公式の表のまま並べ、ID で 1 つだけ対応する
 * 対戦だけを既存の試合ページへつなぐ。
 */

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const T = 't_Draw_0001';
const ENTRIES = [
  ['A', 'Alice'],
  ['B', 'Bob'],
  ['C', 'Carol'],
  ['D', 'Dave'],
] as const;

function docOf(extra: Record<string, unknown> = {}, status = 30) {
  return {
    result: 0,
    tournament: {
      tdid: T,
      title: 'Draw Open',
      status,
      team_games: 0,
      entry_list: ENTRIES.map(([tpid, name]) => ({ tpid, name })),
      t_table: [['A', 'B', 'C', 'D'], ['A', ''], ['']],
      t_result: [{ A: { B: { r: 3 } }, B: { A: { r: 1 } }, C: { D: { r: 0 } }, D: { C: { r: 0 } } }],
      ...extra,
    },
  };
}

const row = (mid: string, tmid: string, a: string, b: string, legs: [number, number], finished: boolean, extra: Record<string, unknown> = {}) => ({
  mid,
  tdid: T,
  tmid: `${T}_${tmid}`,
  match_type: '01',
  title: 'Draw Open',
  startTime: 1_800_000_000,
  endMatch: finished ? 1 : 0,
  statsData: [
    { name: a, tpid: a, winLegs: legs[0] },
    { name: b, tpid: b, winLegs: legs[1] },
  ],
  ...extra,
});

function apiOf(handler: (operation: AnalyticsOperation, params: Record<string, string>) => unknown) {
  const calls: AnalyticsOperation[] = [];
  const transport: AnalyticsTransport = {
    request: async (operation, params) => {
      calls.push(operation);
      const reply = handler(operation, params);
      if (reply instanceof Error) throw reply;
      return reply;
    },
  };
  return { api: new MatchesApi({ transport, governor: new RequestGovernor(100_000), pollPerMinute: 100_000 }), calls };
}

const flush = async (): Promise<void> => {
  await act(async () => {
    for (let i = 0; i < 10; i += 1) await Promise.resolve();
  });
};

// A-B: 終了、記録あり (tmid の並びは逆)。C-D: 進行中、記録あり (tmid の並びは逆)。決勝: 未定。
const ROWS = [row('m1', 't_0_B_A', 'B', 'A', [1, 3], true), row('m2', 't_0_D_C', 'D', 'C', [2, 1], false)];

function serve(doc: () => unknown = () => docOf(), rows: () => unknown[] = () => ROWS) {
  return apiOf((operation) => {
    if (operation === 'tournament/get') return doc();
    if (operation === 'tournament/standings') return { result: -51 };
    return { result: 0, list: rows() };
  });
}

const card = (name: RegExp) => screen.getAllByTestId('draw-match').find((element) => name.test(element.getAttribute('aria-label') ?? ''))!;

describe('対戦表 (トーナメント表)', () => {
  it('「試合」タブの既定は対戦表。記録のある対戦は既存の試合ページへ、結果だけの対戦は押せない', async () => {
    const { api } = serve();
    const onGame = vi.fn();
    render(<TournamentHub api={api} tdid={T} tab="results" onGame={onGame} />);
    await flush();
    expect(screen.getByTestId('draw-view')).toBeTruthy();
    const done = card(/^Alice/);
    expect(done.tagName).toBe('BUTTON');
    expect(done.getAttribute('aria-label')).toBe('Alice 3 対 1 Bob、勝者 Alice。試合を開く');
    fireEvent.click(done);
    expect(onGame).toHaveBeenCalledWith('m1', expect.any(String));
    // 決勝 (未定): ボタンにしない。
    const final = card(/^未定|^Alice 対 未定/);
    expect(final.tagName).toBe('DIV');
    expect(screen.getByTestId('draw-champion').textContent).toBe('未定');
  });

  it('進行中は LIVE と記録中のスコア (ID で向きを合わせる)。公式の表で勝者が出た対戦は LIVE にしない', async () => {
    const { api } = serve(
      () => docOf({ t_table: [['A', 'B', 'C', 'D'], ['A', ''], ['']] }),
      () => [row('m1', 't_0_B_A', 'B', 'A', [1, 2], false), row('m2', 't_0_D_C', 'D', 'C', [2, 1], false)],
    );
    render(<TournamentHub api={api} tdid={T} tab="results" onGame={() => undefined} />);
    await flush();
    expect(card(/^Carol/).getAttribute('aria-label')).toBe('Carol 1 対 2 Dave、LIVE。試合を開く');
    expect(within(card(/^Carol/)).getByText('LIVE')).toBeTruthy();
    // A は公式の表で決勝に進んだ: 記録の行が終わっていなくても LIVE ではなく、公式のスコア。
    expect(card(/^Alice/).getAttribute('aria-label')).toBe('Alice 3 対 1 Bob、勝者 Alice。試合を開く');
  });

  it('試合記録のない大会: 表と結果だけ (押せる対戦はない)', async () => {
    const { api } = serve(
      () => docOf(),
      () => [],
    );
    render(<TournamentHub api={api} tdid={T} tab="results" onGame={() => undefined} />);
    await flush();
    expect(screen.getAllByTestId('draw-match').every((element) => element.tagName === 'DIV')).toBe(true);
    expect(card(/^Alice/).getAttribute('aria-label')).toBe('Alice 3 対 1 Bob、勝者 Alice');
    // C-D は両側 0 の結果があるが、勝者は表に無い: 確定表示しない。
    expect(card(/^Carol/).getAttribute('aria-label')).toBe('Carol 0 対 0 Dave、結果未確定');
  });

  it('試合一覧に切り替えられる (従来の表示)', async () => {
    const { api } = serve();
    render(<TournamentHub api={api} tdid={T} tab="results" onGame={() => undefined} />);
    await flush();
    fireEvent.click(within(screen.getByTestId('results-view')).getByRole('radio', { name: '試合一覧' }));
    expect(screen.queryByTestId('draw-view')).toBeNull();
    expect(screen.getAllByTestId('competition-match')).toHaveLength(2);
  });

  it('選手検索: 該当する対戦を強調し、表の対戦は減らさない', async () => {
    const { api } = serve();
    render(<TournamentHub api={api} tdid={T} tab="results" onGame={() => undefined} />);
    await flush();
    const before = screen.getAllByTestId('draw-match').length;
    fireEvent.change(screen.getByRole('searchbox', { name: '選手名で対戦表を検索' }), { target: { value: 'ｄａｖｅ' } });
    expect(screen.getByTestId('draw-hits').textContent).toBe('一致 1 件中 1 件目');
    expect(screen.getAllByTestId('draw-match')).toHaveLength(before);
    expect(card(/^Carol/).className).toContain('current');
    fireEvent.change(screen.getByRole('searchbox', { name: '選手名で対戦表を検索' }), { target: { value: 'Zed' } });
    expect(screen.getByTestId('draw-hits').textContent).toContain('一致する対戦はありません');
  });

  it('ラウンドへ移動するボタン (1回戦・決勝)', async () => {
    const { api } = serve();
    render(<TournamentHub api={api} tdid={T} tab="results" onGame={() => undefined} />);
    await flush();
    expect(within(screen.getByTestId('draw-round-chips')).getAllByRole('button').map((button) => button.textContent)).toEqual(['準決勝', '決勝']);
  });

  it('複数ゲームの対戦 (チーム戦・セット): 先頭のゲームを勝手に開かず、選ぶシートを出す', async () => {
    const { api } = serve(
      () => docOf({ team_games: 1 }),
      () => [row('g1', 't_0_A_B', 'A', 'B', [2, 0], true, { schid: 's1' }), row('g2', 't_0_A_B', 'A', 'B', [0, 2], true, { schid: 's2', startTime: 1_800_000_100 })],
    );
    const onGame = vi.fn();
    render(<TournamentHub api={api} tdid={T} tab="results" onGame={onGame} />);
    await flush();
    fireEvent.click(card(/^Alice/));
    expect(onGame).not.toHaveBeenCalled();
    const dialog = screen.getByRole('dialog');
    fireEvent.click(within(dialog).getAllByRole('button').filter((button) => button.className.includes('game-row'))[1]);
    expect(onGame).toHaveBeenCalledWith('g2', expect.any(String));
  });

  it('予選と決勝を切り替える。予選の対戦も ID で 1 つだけ対応すれば開ける', async () => {
    const { api } = serve(
      () => docOf({ rr_table: [['A', 'B', 'C']], rr_result: [{ A: { B: { r: 2 } }, B: { A: { r: 1 } } }], rr_title: ['Group 1'] }),
      () => [...ROWS, row('r1', 'rr_0_A_B', 'A', 'B', [2, 1], true)],
    );
    const onGame = vi.fn();
    render(<TournamentHub api={api} tdid={T} tab="results" onGame={onGame} />);
    await flush();
    // 決勝に選手がいるので決勝が既定。
    expect(screen.getByTestId('draw-bracket')).toBeTruthy();
    fireEvent.click(within(screen.getByTestId('draw-sections')).getByRole('radio', { name: '予選' }));
    const groups = screen.getByTestId('draw-groups');
    expect(within(groups).getByRole('heading', { name: 'Group 1' })).toBeTruthy();
    const matches = within(groups).getAllByTestId('draw-match');
    expect(matches).toHaveLength(3);
    expect(matches[0].tagName).toBe('BUTTON');
    expect(matches[1].getAttribute('aria-label')).toBe('Alice 対 Carol');
    fireEvent.click(matches[0]);
    expect(onGame).toHaveBeenCalledWith('r1', expect.any(String));
  });

  it('表を表示できない大会 (ダブルエリミネーション) は従来の一覧と案内', async () => {
    const { api } = serve(() => docOf({ t_table: [], t_result: [], dw_table: [['A', 'B']] }));
    render(<TournamentHub api={api} tdid={T} tab="results" onGame={() => undefined} />);
    await flush();
    expect(screen.queryByTestId('draw-view')).toBeNull();
    expect(screen.getByTestId('draw-skipped')).toBeTruthy();
    expect(screen.getAllByTestId('competition-match')).toHaveLength(2);
  });

  it('表示できる表と表示できない表がある大会は、表示できる表と、一部を表示していない案内', async () => {
    const { api } = serve(() => docOf({ dw_table: [['A', 'B']] }));
    render(<TournamentHub api={api} tdid={T} tab="results" onGame={() => undefined} />);
    await flush();
    expect(screen.getByTestId('draw-view')).toBeTruthy();
    expect(screen.getByTestId('draw-skipped').textContent).toContain('一部');
  });

  it('表示できない形式で記録された試合もない大会は、試合一覧ではなく n01 の大会ページへ案内する', async () => {
    const { api } = serve(
      () => ({ ...docOf({ t_table: [], t_result: [], dw_table: [['A', 'B']] }), url: 'https://n01darts.com/n01/tournament/?id=t_Draw_0001' }),
      () => [],
    );
    render(<TournamentHub api={api} tdid={T} tab="results" onGame={() => undefined} />);
    await flush();
    const note = screen.getByTestId('draw-skipped').textContent ?? '';
    expect(note).toContain('n01 の大会ページ');
    expect(note).not.toContain('試合一覧');
    expect(screen.getByRole('link', { name: 'n01 の大会ページを開く' })).toBeTruthy();
  });
});

describe('対戦表の検索 (表の外の対戦)', () => {
  it('3 位決定戦の一致を選ぶと、表の外にあるそのカードへ移動する', async () => {
    const scrolled: string[] = [];
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push(this.getAttribute('aria-label') ?? '');
    };
    try {
      const { api } = serve(() => docOf({ t3_table: [['B', 'C'], ['']] }));
      render(<TournamentHub api={api} tdid={T} tab="results" onGame={() => undefined} />);
      await flush();
      fireEvent.change(screen.getByRole('searchbox', { name: '選手名で対戦表を検索' }), { target: { value: 'Carol' } });
      // 1 回戦 (表の中) と 3 位決定戦 (表の外) の 2 件。
      expect(screen.getByTestId('draw-hits').textContent).toBe('一致 2 件中 1 件目');
      fireEvent.click(screen.getByRole('button', { name: '次の一致' }));
      expect(scrolled.some((label) => label.startsWith('Bob 対 Carol'))).toBe(true);
    } finally {
      Element.prototype.scrollIntoView = original;
    }
  });
});

describe('対戦表の更新', () => {
  it('ほかの試合の進行中も、対戦表を見ていれば大会文書を読み直して勝ち上がりを反映する。失敗しても前の表を残す', async () => {
    // 読み直しは、前回から HUB_DRAW_MS たった後の最初の更新。更新の間隔は乱数で最大 HUB_LIVE_MS の 1.2 倍。
    const DRAW_REREAD_MS = HUB_DRAW_MS + HUB_LIVE_MS * 1.25;
    vi.useFakeTimers();
    let doc: unknown = docOf();
    const { api, calls } = serve(() => doc);
    render(<TournamentHub api={api} tdid={T} tab="results" onGame={() => undefined} />);
    await flush();
    expect(card(/^未定|^Alice 対 未定/)).toBeTruthy();
    doc = docOf({ t_table: [['A', 'B', 'C', 'D'], ['A', 'D'], ['']] });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(HUB_LIVE_MS * 1.25);
    });
    await flush();
    expect(card(/^Alice 対 Dave/)).toBeTruthy();
    const reads = calls.filter((operation) => operation === 'tournament/get').length;
    // 30 秒以内の次の更新では読み直さない。
    await act(async () => {
      await vi.advanceTimersByTimeAsync(HUB_LIVE_MS * 1.25);
    });
    expect(calls.filter((operation) => operation === 'tournament/get').length).toBe(reads);
    doc = new Error('down');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(DRAW_REREAD_MS);
    });
    await flush();
    expect(calls.filter((operation) => operation === 'tournament/get').length).toBeGreaterThan(reads);
    expect(card(/^Alice 対 Dave/)).toBeTruthy();
    // 文書が更新できていないことは、試合一覧が読めても表示したまま (次の読み直しまで)。
    expect(screen.getByTestId('tournament-hub').textContent).toContain('更新エラー');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(HUB_LIVE_MS * 1.25);
    });
    expect(screen.getByTestId('tournament-hub').textContent).toContain('更新エラー');
    doc = docOf({ t_table: [['A', 'B', 'C', 'D'], ['A', 'D'], ['']] });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(DRAW_REREAD_MS);
    });
    await flush();
    expect(screen.getByTestId('tournament-hub').textContent).not.toContain('更新エラー');
  });

  it('試合一覧を読んでいる間に非表示になったら、大会文書の読み直しを始めない', async () => {
    vi.useFakeTimers();
    let hidden = false;
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => (hidden ? 'hidden' : 'visible'));
    try {
      const { api, calls } = apiOf((operation) => {
        if (operation === 'tournament/get') return docOf();
        if (operation === 'tournament/standings') return { result: -51 };
        // 2 回目以降の試合一覧の応答を待つ間に、タブが非表示になる。
        if (calls.filter((entry) => entry === 'match/list').length > 1) hidden = true;
        return { result: 0, list: ROWS };
      });
      render(<TournamentHub api={api} tdid={T} tab="results" onGame={() => undefined} />);
      await flush();
      const reads = calls.filter((operation) => operation === 'tournament/get').length;
      await act(async () => {
        await vi.advanceTimersByTimeAsync(HUB_DRAW_MS * 1.3);
      });
      expect(hidden).toBe(true);
      expect(calls.filter((operation) => operation === 'tournament/get').length).toBe(reads);
    } finally {
      visibility.mockRestore();
    }
  });

  it('試合ページの下で隠れている間・一覧表示の間は、進行中に対戦表のための読み直し (30 秒) はしない。大会の状態の確認だけ 60 秒ごと', async () => {
    vi.useFakeTimers();
    const { api, calls } = serve();
    render(
      <WatchShownContext.Provider value={false}>
        <TournamentHub api={api} tdid={T} tab="results" onGame={() => undefined} />
      </WatchShownContext.Provider>,
    );
    await flush();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(HUB_DRAW_MS * 1.3);
    });
    expect(calls.filter((operation) => operation === 'tournament/get')).toHaveLength(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(HUB_IDLE_MS);
    });
    expect(calls.filter((operation) => operation === 'tournament/get')).toHaveLength(2);
  });

  it('終了した大会に未終了の記録が残っていても、大会文書を読み直して終了を確かめたら更新を止める', async () => {
    vi.useFakeTimers();
    // 記録の行が終わっていない (中断などで残った) 終了大会。
    const { api, calls } = serve(() => docOf({}, 40));
    render(<TournamentHub api={api} tdid={T} tab="results" onGame={() => undefined} />);
    await flush();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(HUB_DRAW_MS * 3);
    });
    // 開いたときの文書 (保存済みかもしれない) と、終了を確かめる新しい読み直し 1 回だけ。
    expect(calls.filter((operation) => operation === 'tournament/get')).toHaveLength(2);
    const settled = calls.length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10 * 60_000);
    });
    expect(calls.length).toBe(settled);
    // 終了大会では LIVE を出さない。
    expect(screen.queryByText('LIVE')).toBeNull();
  });

  it('古い「終了」の文書で、読み直しが失敗している間は、進行中の試合を隠さず更新も止めない (読み直せたら終了を信じる)', async () => {
    vi.useFakeTimers();
    let reads = 0;
    // 1 回目 (開いたときの文書) だけ終了。以降の読み直しは、失敗してから実際の状態 (開催中 → 終了) を返す。
    const { api, calls } = serve(() => {
      reads += 1;
      if (reads === 1) return docOf({}, 40);
      if (reads <= 3) return new Error('down');
      return docOf({}, reads <= 5 ? 30 : 40);
    });
    render(<TournamentHub api={api} tdid={T} tab="live" onGame={() => undefined} />);
    await flush();
    expect(screen.getAllByTestId('competition-match').length).toBeGreaterThan(0);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(HUB_LIVE_MS * 1.5);
    });
    expect(reads).toBeGreaterThanOrEqual(2);
    expect(screen.getAllByTestId('competition-match').length).toBeGreaterThan(0);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(HUB_IDLE_MS * 2.5);
    });
    // 開催中と確かめられた間は更新が続き、終了を確かめたら止まって、進行中として出さない。
    expect(reads).toBeGreaterThanOrEqual(6);
    expect(screen.queryAllByTestId('competition-match')).toHaveLength(0);
    const settled = calls.length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10 * 60_000);
    });
    expect(calls.length).toBe(settled);
  });

  it('大会文書の読み直しの応答が来なくても、読めた試合一覧は先に表示する', async () => {
    vi.useFakeTimers();
    let docReads = 0;
    const opened = Date.now();
    // 新しい試合は、60 秒ごとの大会状態の確認 (応答が来ない) に当たる更新から現れる。
    const { api } = serve(
      () => (++docReads === 1 ? docOf({}, 30) : new Promise(() => undefined)),
      () => (Date.now() - opened >= HUB_IDLE_MS ? [...ROWS, row('m3', 't_0_F_E', 'F', 'E', [0, 0], false)] : ROWS),
    );
    render(<TournamentHub api={api} tdid={T} tab="live" onGame={() => undefined} />);
    await flush();
    const before = screen.getAllByTestId('competition-match').length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(HUB_IDLE_MS * 1.5);
    });
    expect(docReads).toBeGreaterThanOrEqual(2);
    expect(screen.getAllByTestId('competition-match').length).toBe(before + 1);
  });

  it('開催中の大会は、未終了の記録が続いている間は更新を続け、終了に変わったら止める', async () => {
    vi.useFakeTimers();
    let status = 30;
    const { api, calls } = serve(() => docOf({}, status));
    render(<TournamentHub api={api} tdid={T} tab="results" onGame={() => undefined} />);
    await flush();
    const lists = () => calls.filter((operation) => operation === 'match/list').length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(HUB_IDLE_MS * 2);
    });
    expect(lists()).toBeGreaterThan(8);
    status = 40;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(HUB_IDLE_MS * 1.5);
    });
    const settled = calls.length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10 * 60_000);
    });
    expect(calls.length).toBe(settled);
  });

  it('対戦表を表示できるか、文書を読んだとき 1 度だけ知らせる', async () => {
    const { api } = serve();
    const onDraw = vi.fn();
    render(<TournamentHub api={api} tdid={T} tab="live" onGame={() => undefined} onDraw={onDraw} />);
    await flush();
    expect(onDraw).toHaveBeenCalledTimes(1);
    expect(onDraw).toHaveBeenCalledWith(true);
  });
});
