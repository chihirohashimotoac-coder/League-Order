import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MatchesApi } from '../api';
import type { AnalyticsTransport } from '../../analytics/api/readApi';
import { RequestGovernor } from '../governor';
import type { MatchesApiFactory } from '../environment';
import { LAST_PHASE, SET_LABELS, SET_SCID, setMatchReply, setMid } from '../../../test/n01/setMatch';
import { saveArrangeReviewEnabled } from '../../arrange/preference';
import type { SetMatchOptions } from '../../../test/n01/setMatch';
import { SETS_REFRESH_MS, SetMatchPage } from './SetMatchPage';

/**
 * 「いま n01 で進行中」 → a set-format match on its own page (2026-11-16, Light League: the page
 * stayed on ダブルス1 after ダブルス2 began, and the earlier sets could not be opened).
 */

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function world(options: SetMatchOptions & { phase: number }) {
  const calls: string[] = [];
  const transport: AnalyticsTransport = {
    request: async (operation, params) => {
      calls.push(`${operation}?${new URLSearchParams(params).toString()}`);
      const reply = setMatchReply(operation, params, options.phase, options);
      if (reply === undefined) return { result: -1, error: 'not found' };
      return reply;
    },
  };
  const factory: MatchesApiFactory = (opts) => new MatchesApi({ transport, governor: new RequestGovernor(100_000), pollPerMinute: 100_000, ...opts });
  return { factory, calls, options };
}

const flush = async (ms = 0): Promise<void> => {
  await act(async () => {
    if (ms) await vi.advanceTimersByTimeAsync(ms);
    for (let i = 0; i < 20; i += 1) await Promise.resolve();
  });
};

function open(w: ReturnType<typeof world>, mid: string, onShown = vi.fn()) {
  const view = render(<SetMatchPage mid={mid} factory={w.factory} onBack={() => undefined} onShown={onShown} />);
  return { ...view, onShown };
}

const items = () => screen.getAllByTestId('set-item');
// A chip: its set's name (its title), LIVE first while it is being played.
const labels = () => items().map((item) => `${item.classList.contains('is-live') ? 'LIVE' : ''}${item.getAttribute('title')}`);

describe('SetMatchPage', () => {
  it('follows the match across sets without reopening, and stops at the end of the match', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    const w = world({ phase: 2 }); // ダブルス1 in play
    const { onShown } = open(w, setMid(1));
    await flush(10);
    await flush(10);
    expect(screen.getByTestId('set-page-title').textContent).toBe('【デモリーグ】R3 Alpha Darts vs Bravo Arrows');
    expect(labels()).toEqual(['シングルス1', 'LIVEダブルス1']);
    expect(screen.getByTestId('shown-set').textContent).toContain('ダブルス1');
    expect(screen.getByTestId('set-legs').textContent).toBe('1 - 1');
    expect(screen.getByTestId('sets-won').textContent).toContain('1 - 0');

    w.options.phase = 3; // ダブルス1 over: the next set is awaited, not the end
    await flush(1600);
    expect(screen.getByTestId('set-wait')).toBeTruthy();
    expect(screen.getByTestId('set-legs').textContent).toBe('1 - 2');
    expect(screen.getByTestId('set-page-status').textContent).not.toContain('終了');

    w.options.phase = 4; // ダブルス2 began: shown at once, its own players and legs
    await flush(1600);
    expect(screen.getByTestId('shown-set').textContent).toContain('ダブルス2');
    expect(screen.getByTestId('set-legs').textContent).toBe('1 - 1');
    expect(screen.getByTestId('set-score').textContent).toContain('Alpha 選手3-1');
    expect(screen.getByTestId('set-score').textContent).not.toContain('Alpha 選手2-1');
    expect(onShown).toHaveBeenLastCalledWith(setMid(2));
    expect(labels()).toContain('LIVEダブルス2');

    w.options.phase = 7; // the match is over
    await flush(1600);
    await flush(1600);
    await flush(1600);
    expect(screen.getByTestId('set-page-status').textContent).toContain('終了');
    const before = w.calls.filter((call) => call.startsWith('match/live')).length;
    await flush(10_000);
    expect(w.calls.filter((call) => call.startsWith('match/live')).length).toBe(before);
    expect(labels()).toEqual(['シングルス1', 'ダブルス1', 'ダブルス2', 'シングルス2']);
    expect(screen.getByTestId('sets-won').textContent).toContain('2 - 2');
  });

  it('opens an earlier set while the live set keeps updating, and one tap returns to it', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    const w = world({ phase: 4 });
    open(w, setMid(2));
    await flush(10);
    fireEvent.click(items()[0]);
    await flush(10);
    expect(screen.getByTestId('shown-set').textContent).toContain('シングルス1');
    expect(screen.getByTestId('set-legs').textContent).toBe('2 - 0');
    expect(screen.getByTestId('set-score').textContent).toContain('Alpha 選手1-1');
    expect(items()[0].getAttribute('aria-pressed')).toBe('true');

    w.options.phase = 6; // シングルス2 began meanwhile: the choice is kept, the list moves on
    await flush(1600);
    await flush(10);
    expect(screen.getByTestId('shown-set').textContent).toContain('シングルス1');
    expect(labels()).toContain('LIVEシングルス2');

    fireEvent.click(screen.getByTestId('back-to-live'));
    await flush(10);
    expect(screen.getByTestId('shown-set').textContent).toContain('シングルス2');
    expect(screen.queryByTestId('back-to-live')).toBeNull();
  });

  it('a link to a set that is over opens that set, even with the match further on', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    const w = world({ phase: 4 });
    const { onShown } = open(w, setMid(0));
    await flush(10);
    await flush(1600);
    expect(screen.getByTestId('shown-set').textContent).toContain('シングルス1');
    expect(onShown).not.toHaveBeenCalled();
    expect(screen.getByTestId('back-to-live')).toBeTruthy();
  });

  it('the latest score updates while the list of sets lags or fails, and says so in the list', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    const w = world({ phase: 2, listFails: true });
    open(w, setMid(1));
    await flush(10);
    expect(screen.getByTestId('sets-error').textContent).toContain('最新のスコアは更新を続けています');
    expect(screen.getByTestId('set-legs').textContent).toBe('1 - 1');
    w.options.phase = 4;
    await flush(1600);
    expect(screen.getByTestId('shown-set').textContent).toContain('ダブルス2');
    // Back: the list comes back on its next read.
    w.options.listFails = false;
    await flush(SETS_REFRESH_MS);
    expect(screen.queryByTestId('sets-error')).toBeNull();
    expect(labels()).toEqual(['シングルス1', 'ダブルス1', 'LIVEダブルス2']);
  });

  it('the sets are chosen with the arrow keys', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    const w = world({ phase: 4 });
    open(w, setMid(2));
    await flush(10);
    const group = screen.getByRole('list', { name: 'セット' });
    const live = within(group).getByRole('button', { pressed: true });
    expect(live.getAttribute('tabindex')).toBe('0');
    live.focus();
    fireEvent.keyDown(group, { key: 'Home' });
    await flush(10);
    expect(screen.getByTestId('shown-set').textContent).toContain('シングルス1');
  });

  it('a game without scid is followed by its mid, without a list of sets', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    const w = world({ phase: 2 });
    const plain = { ...w };
    const transport: AnalyticsTransport = {
      request: async (operation, params) => {
        plain.calls.push(`${operation}?${new URLSearchParams(params).toString()}`);
        const reply = setMatchReply(operation, params, 2) as { list?: Record<string, unknown>[]; scid?: string } | undefined;
        if (reply === undefined) return { result: -1, error: 'not found' };
        // The same game, sent without scid.
        if (reply.list) return { ...reply, list: reply.list.map((row) => ({ ...row, scid: undefined })) };
        return { ...reply, scid: undefined };
      },
    };
    const factory: MatchesApiFactory = (opts) => new MatchesApi({ transport, governor: new RequestGovernor(100_000), pollPerMinute: 100_000, ...opts });
    render(<SetMatchPage mid={setMid(1)} factory={factory} onBack={() => undefined} onShown={() => undefined} />);
    await flush(10);
    await flush(1600);
    expect(screen.queryByTestId('set-list')).toBeNull();
    expect(plain.calls.some((call) => call.startsWith('match/live') && call.includes(`mid=${setMid(1)}`))).toBe(true);
    expect(plain.calls.some((call) => call.includes(`scid=${SET_SCID}`))).toBe(false);
  });

  it('a linked set the lagging list leaves out keeps its own name, players and legs', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    const transport: AnalyticsTransport = {
      request: async (operation, params) => {
        const reply = setMatchReply(operation, params, 4) as { list?: { mid: string }[] } | undefined;
        if (reply === undefined) return { result: -1, error: 'not found' };
        // The list by scid does not hold シングルス1 (yet).
        if (params.scid && reply.list) return { ...reply, list: reply.list.filter((row) => row.mid !== setMid(0)) };
        return reply;
      },
    };
    const factory: MatchesApiFactory = (opts) => new MatchesApi({ transport, governor: new RequestGovernor(100_000), pollPerMinute: 100_000, ...opts });
    render(<SetMatchPage mid={setMid(0)} factory={factory} onBack={() => undefined} onShown={() => undefined} />);
    await flush(10);
    await flush(1600);
    expect(screen.getByTestId('shown-set').textContent).toContain('シングルス1');
    expect(screen.getByTestId('shown-set').textContent).not.toContain('ダブルス2');
    expect(screen.getByTestId('set-legs').textContent).toBe('2 - 0');
    expect(screen.getByTestId('set-score').textContent).toContain('Alpha 選手1-1');
    expect(screen.getByTestId('set-score').textContent).not.toContain('Alpha 選手3-1');
  });

  it('the address and the set shown stay together through the browser’s back and forward', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    const w = world({ phase: 4 });
    const onShown = vi.fn();
    const props = { factory: w.factory, onBack: () => undefined, onShown };
    const view = render(<SetMatchPage mid={setMid(2)} {...props} />);
    await flush(10);
    await flush(10);
    fireEvent.click(items()[0]); // A = シングルス1, written to the address
    await flush(10);
    expect(onShown).toHaveBeenLastCalledWith(setMid(0));
    view.rerender(<SetMatchPage mid={setMid(0)} {...props} />);
    await flush(10);
    view.rerender(<SetMatchPage mid={setMid(1)} {...props} />); // B from the browser
    await flush(10);
    expect(screen.getByTestId('shown-set').textContent).toContain('ダブルス1');
    view.rerender(<SetMatchPage mid={setMid(0)} {...props} />); // back to A
    await flush(10);
    expect(screen.getByTestId('shown-set').textContent).toContain('シングルス1');
  });

  it('a set seen ending keeps its result after the next set begins, while the list fails or lags', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    const w = world({ phase: 2, listFails: true });
    open(w, setMid(1));
    await flush(10);
    await flush(10);
    w.options.phase = 3; // ダブルス1 over, 1 - 2
    await flush(1600);
    w.options.phase = 4; // ダブルス2 began
    await flush(1600);
    await flush(10);
    const doubles1 = items().find((item) => item.getAttribute('data-key') === setMid(1))!;
    expect(doubles1.textContent).toContain('1-2');
    expect(doubles1.textContent).toContain('Bravo Arrows 勝ち');
    expect(doubles1.textContent).not.toContain('進行中');
  });

  it('both lists failing from the first set: the sets followed live stay in n01’s order, and the lists coming back add no duplicate nor move the choice', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    // 「いま n01 で進行中」 → シングルス1: read by `mid` without `currentSet` (not in the fields asked for).
    const w = world({ phase: 0, archiveFails: true, liveListFails: true });
    open(w, setMid(0));
    await flush(10);
    await flush(10);
    expect(w.calls.some((call) => call.startsWith('match/list?mid=') && !call.includes('currentSet'))).toBe(true);
    w.options.phase = 1; // シングルス1 over
    await flush(1600);
    w.options.phase = 2; // ダブルス1 in play
    await flush(1600);
    await flush(10);
    expect(labels()).toEqual(['シングルス1', 'LIVEダブルス1']);
    w.options.phase = 4; // ダブルス2 in play
    await flush(1600);
    await flush(10);
    expect(labels()).toEqual(['シングルス1', 'ダブルス1', 'LIVEダブルス2']);
    expect(screen.getByTestId('sets-error')).toBeTruthy();

    // An earlier set chosen, then both lists come back.
    fireEvent.click(items()[1]);
    expect(screen.getByTestId('shown-set').textContent).toContain('ダブルス1');
    w.options.archiveFails = false;
    w.options.liveListFails = false;
    await flush(SETS_REFRESH_MS + 100);
    await flush(10);
    expect(screen.queryByTestId('sets-error')).toBeNull();
    expect(labels()).toEqual(['シングルス1', 'ダブルス1', 'LIVEダブルス2']);
    expect(screen.getByTestId('shown-set').textContent).toContain('ダブルス1');
  });

  it('a finished set opens on its last leg played, even with an unstarted leg held after it', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    const w = world({ phase: 4, unstartedLegAfterEnd: true });
    open(w, setMid(2));
    await flush(10);
    await flush(10);
    fireEvent.click(items()[1]); // ダブルス1: 3 legs played, a 4th held with no throw
    await flush(10);
    await flush(10);
    const chips = within(screen.getByTestId('leg-chips')).getAllByRole('tab');
    expect(chips).toHaveLength(4);
    expect(screen.getByTestId('leg-sheet').textContent).toContain('Leg 3 のスコア表');
    // 各チップは Leg 番号 → 勝者名 → 本数。選択中は selected、始まっていない Leg はその旨を表示。
    expect(chips[2].textContent).toMatch(/^Leg 3\S+ \d+本$/u);
    expect(chips[2].getAttribute('aria-selected')).toBe('true');
    expect(chips[3].textContent).toBe('Leg 4未実施');
    // 終了したセットの見出しは、勝者を文字でも示す。
    expect(screen.getByTestId('shown-set').closest('header')?.querySelectorAll('.won-tag')).toHaveLength(1);
    // 終了した Leg の 01 表は履歴の見た目で描く。
    expect(screen.getByTestId('leg-sheet').querySelector('table.is-history')).not.toBeNull();
    // The viewer's own choice of leg still works.
    fireEvent.click(chips[0]);
    await flush(10);
    expect(screen.getByTestId('leg-sheet').textContent).toContain('Leg 1 のスコア表');
  });

  it('11 sets in the archive and the live list failing: all 11 stay listed, the score keeps updating, and the retry reads only the live list', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    const w = world({ phase: 20, sets: 11, liveListFails: true }); // ダブルス5 (set 11) in play
    open(w, setMid(10));
    await flush(10);
    await flush(10);
    expect(items()).toHaveLength(11);
    expect(screen.getByTestId('sets-error').textContent).toContain('進行中のセットの一覧を取得できませんでした');
    expect(screen.getByTestId('sets-error').textContent).not.toContain('終了したセット');
    expect(screen.getByTestId('set-legs').textContent).toBe('1 - 1');
    w.options.phase = 21; // the last set (and the match) over: archive 11
    await flush(1600);
    await flush(10);
    expect(items()).toHaveLength(11);
    expect(screen.getByTestId('set-legs').textContent).toBe('2 - 1');
    const before = w.calls.length;
    w.options.liveListFails = false;
    fireEvent.click(within(screen.getByTestId('sets-error')).getByRole('button', { name: '再取得' }));
    await flush(10);
    const retried = w.calls.slice(before).filter((call) => call.startsWith('match/list'));
    expect(retried).toHaveLength(1);
    expect(retried[0]).toContain('live=1');
    expect(screen.queryByTestId('sets-error')).toBeNull();
    expect(new Set(items().map((item) => item.getAttribute('data-key'))).size).toBe(11);
  });

  it('the archive failing after a good read keeps the sets it brought; an empty live list is not a failure', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    const w = world({ phase: 4 });
    open(w, setMid(2));
    await flush(10);
    await flush(10);
    expect(items()).toHaveLength(3);
    w.options.archiveFails = true;
    w.options.phase = 5; // ダブルス2 over, nothing in play: the live list is read empty
    await flush(1600);
    await flush(10);
    expect(items()).toHaveLength(3);
    expect(screen.getByTestId('sets-error').textContent).toContain('終了したセットの一覧を取得できませんでした');
    expect(screen.getByTestId('sets-error').textContent).not.toContain('進行中のセット');
    w.options.phase = 6; // シングルス2 began: shown, the earlier sets still listed
    await flush(1600);
    await flush(10);
    expect(labels()).toEqual(['シングルス1', 'ダブルス1', 'ダブルス2', 'LIVEシングルス2']);
  });

  it('reads of another match are dropped: opening another game aborts the reads still on their way', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    const signals: { params: Record<string, string>; signal?: AbortSignal }[] = [];
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const transport: AnalyticsTransport = {
      request: async (operation, params, signal) => {
        if (params.scid && operation === 'match/list') {
          signals.push({ params, signal });
          await gate;
        }
        return setMatchReply(operation, params, 4) ?? { result: 0, list: [] };
      },
    };
    const factory: MatchesApiFactory = (opts) => new MatchesApi({ transport, governor: new RequestGovernor(100_000), pollPerMinute: 100_000, ...opts });
    const props = { factory, onBack: () => undefined, onShown: () => undefined };
    const view = render(<SetMatchPage mid={setMid(2)} {...props} />);
    await flush(10);
    await flush(10);
    expect(signals.length).toBeGreaterThan(0);
    view.rerender(<SetMatchPage mid="Other_1800009999000" {...props} />);
    await flush(10);
    expect(signals.every((entry) => entry.signal?.aborted)).toBe(true);
    release();
    await flush(10);
    expect(screen.queryByTestId('set-item')).toBeNull();
  });
});

describe('SetMatchPage (アレンジ評価のルール、高3)', () => {
  const TDID = 't_Demo_1234';
  // ゲーム枠: セット 1 は 01、セット 2 は日程では Cricket (記録と矛盾 → 判定不能)。ほかは 01。
  const schedule = SET_LABELS.map((label, set) => ({ schid: `sch${set}`, subTitle: label, num_part: 1, match_type: set === 1 ? 'cricket' : '01', startScore: 501 }));
  const season = {
    result: 0,
    tournament: {
      tdid: TDID,
      title: 'TDO 2026/3rd',
      lgid: 'lg_3qgW_6619',
      status: 30,
      softdarts: 0,
      entry_list: [{ tpid: 'tA', name: 'Alpha Darts' }, { tpid: 'tB', name: 'Bravo Arrows' }],
      lg_table: [['tA', 'tB']],
      lg_title: ['1部'],
      lg_setting: { schedule },
    },
  };
  const withGame = (set: Record<string, unknown>): Record<string, unknown> => {
    const index = [0, 1, 2, 3].find((n) => set.mid === setMid(n));
    return index === undefined ? set : { ...set, tmid: `${TDID}_lg_0_ab12_tA_tB`, schid: `sch${index}` };
  };

  function leagueWorld(phase: number, state = { seasonDown: false }) {
    const transport: AnalyticsTransport = {
      request: async (operation, params) => {
        if (operation === 'tournament/get' && params.tdid === TDID) {
          if (state.seasonDown) throw new Error('season down');
          return season;
        }
        const reply = setMatchReply(operation, params, phase, {}) as Record<string, unknown> | undefined;
        if (reply === undefined) return { result: -1, error: 'not found' };
        if (Array.isArray(reply.list)) return { ...reply, list: (reply.list as Record<string, unknown>[]).map(withGame) };
        return operation === 'match/live' ? withGame(reply) : reply;
      },
    };
    const factory: MatchesApiFactory = (opts) => new MatchesApi({ transport, governor: new RequestGovernor(100_000), pollPerMinute: 100_000, ...opts });
    return factory;
  }

  it('each set is judged under its own game slot, not the first set\'s', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    saveArrangeReviewEnabled(true);
    render(<SetMatchPage mid={setMid(0)} factory={leagueWorld(LAST_PHASE)} onBack={() => undefined} onShown={() => undefined} />);
    await flush(10);
    await flush(10);
    const notes = () => screen.getAllByTestId('leg-review').map((el) => el.querySelector('.summary-note')?.textContent);
    expect(screen.getByTestId('shown-set').textContent).toContain(SET_LABELS[0]);
    const first = notes()[0];
    expect(first).toBe('残し方・結果 (ルール確認済み・オーナー確認)');
    fireEvent.click(items()[1]); // the set whose slot is Cricket in the schedule
    await flush(10);
    await flush(10);
    expect(screen.getByTestId('shown-set').textContent).toContain(SET_LABELS[1]);
    expect(notes()[0]).not.toBe(first); // not the first set's verdict
    expect(notes()[0]).toBe('判定不能 (ルールを確定できません)');
    fireEvent.click(items()[2]);
    await flush(10);
    await flush(10);
    expect(notes()[0]).toBe(first); // a 01 slot of the same league, like the first set
    localStorage.clear();
  });

  it('§4.4: 大会・シーズンを取得できなければ保留し、再取得で評価に戻る', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    saveArrangeReviewEnabled(true);
    const state = { seasonDown: true };
    render(<SetMatchPage mid={setMid(0)} factory={leagueWorld(LAST_PHASE, state)} onBack={() => undefined} onShown={() => undefined} />);
    await flush(10);
    await flush(10);
    const note = () => screen.getAllByTestId('leg-review')[0].querySelector('.summary-note')?.textContent;
    expect(note()).toBe('判定不能 (ルールを確定できません)');
    const panel = screen.getAllByTestId('leg-review')[0] as HTMLDetailsElement;
    panel.open = true;
    fireEvent(panel, new Event('toggle'));
    expect(screen.getByTestId('rule-source').textContent).toMatch(/取得できなかったため、評価を保留/u);
    state.seasonDown = false;
    fireEvent.click(screen.getByTestId('rule-retry'));
    await flush(10);
    await flush(10);
    expect(note()).toBe('残し方・結果 (ルール確認済み・オーナー確認)');
    localStorage.clear();
  });

  it('§4.1: 大会の情報が無い試合 (Light League) は、n01 の記録として標準ルールで評価する', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    saveArrangeReviewEnabled(true);
    open(world({ phase: LAST_PHASE }), setMid(1));
    await flush(10);
    await flush(10);
    expect(screen.getAllByTestId('leg-review')[0].querySelector('.summary-note')?.textContent).toBe('残し方・結果 (標準ルール)');
    localStorage.clear();
  });
});
