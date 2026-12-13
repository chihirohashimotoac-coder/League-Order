import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type * as EngineClient from './engineClient';
import type { ThrowLeg } from '../matches/parse';
import fixture from './legReview.fixture.json';

const requestEngine = vi.fn();
vi.mock('./engineClient', async (original) => ({ ...(await original<typeof EngineClient>()), requestEngine }));
const { EngineError } = await import('./engineClient');
const { LegReview } = await import('./LegReview');
const { saveArrangeReviewEnabled } = await import('./preference');
const { resetStoredRulesForTests } = await import('./matchRules');

/** TDO 2026/3rd シングルス1: 公式ルール確認済み (TDO リーグ競技規則・規約 第4版)。 */
const TDO_SINGLES = { mid: 'm1', leagueId: 'lg_3qgW_6619', tournamentId: 't_i3FQ_9507', seasonTitle: 'TDO 2026/3rd', softdarts: false, slot: { schid: 's4', label: 'シングルス1', matchType: '01', startScore: 501, numPart: 1 } };
/** ATDO のシーズン: 公式ルールを確認できていない。 */
const ATDO_SINGLES = { mid: 'm2', leagueId: 'lg_l3hI_3397', tournamentId: 't_atdo', seasonTitle: 'ATDO 2026 3rd', softdarts: false, slot: { schid: 'a1', label: 'シングルス1', matchType: '01', startScore: 501, numPart: 1 } };

const ENGINE = { appVersion: 'v1.8.0', commit: 'aa12f54abcdef', protocolVersion: 1 };
const visits: [0 | 1, number, number, number, number?, boolean?][] = [
  [0, 1, 180, 321], [1, 1, 100, 401], [0, 2, 140, 181], [1, 2, 0, 401], [0, 3, 60, 121], [1, 3, 140, 261], [0, 4, 81, 40], [1, 4, 100, 161], [0, 5, 40, 0, 1, true],
];
const LEG: ThrowLeg = {
  index: 0, first: 0, ended: true, winner: 0, thrower: null, round: null, member: null, left: null, start: [501, 501], numbers: null, marks: null, points: null, bull: false, dartsTotal: null,
  throws: visits.map(([side, round, score, left, darts, finish]) => ({ kind: '01', side, round, score, left, darts: darts ?? 3, finish: !!finish, member: null })),
};

const flush = async (): Promise<void> => {
  await act(async () => {
    for (let i = 0; i < 6; i += 1) await Promise.resolve();
  });
};
const open = (): void => {
  const details = screen.getByTestId('leg-review') as HTMLDetailsElement;
  details.open = true;
  fireEvent(details, new Event('toggle'));
};

beforeEach(() => {
  localStorage.clear();
  resetStoredRulesForTests();
  saveArrangeReviewEnabled(true);
  requestEngine.mockReset();
});
afterEach(cleanup);

describe('アレンジ評価 (Leg 履歴)', () => {
  it('without the match rules confirmed (n01 never records them), says why and never asks the engine', async () => {
    render(<LegReview leg={LEG} names={['青木', '加藤']} at={(side) => side} rules={ATDO_SINGLES} />);
    expect(screen.getByTestId('leg-review').textContent).toMatch(/評価対象外 \(ルール未確認\)/u);
    open();
    expect(screen.getByTestId('leg-review-rules').textContent).toMatch(/公式ルールも確認できていません.*推測して評価することはしません/u);
    expect(screen.getByTestId('rule-status').dataset.kind).toBe('unknown');
    // Nothing is pre-selected: both start as 未確認.
    expect((screen.getByTestId('rule-out') as HTMLSelectElement).value).toBe('');
    expect((screen.getByTestId('rule-bull') as HTMLSelectElement).value).toBe('');
    expect(screen.getByTestId('rule-picker').textContent).toContain('ATDO 2026 3rd ・ シングルス1');
    await flush();
    expect(requestEngine).not.toHaveBeenCalled();
    expect(screen.queryByTestId('leg-review-engine')).toBeNull();
  });

  it('an officially confirmed game needs no choice and names its source', async () => {
    requestEngine.mockResolvedValue({ data: { rounds: fixture.results }, engine: ENGINE, latest: true });
    render(<LegReview leg={LEG} names={['青木', '加藤']} at={(side) => side} rules={TDO_SINGLES} />);
    expect(screen.getByTestId('leg-review').textContent).toContain('公式ルール確認済み');
    open();
    await flush();
    const status = screen.getByTestId('rule-status');
    expect(status.dataset.kind).toBe('official');
    expect(status.textContent).toContain('TDOリーグ競技規則 (第4版)');
    expect(screen.queryByTestId('rule-picker')).toBeNull();
    expect(screen.getByTestId('leg-review-engine').textContent).toContain('(公式ルール)');
  });

  it('evaluates under the rules the user chose, labelled as theirs, and drops the evaluation when they change or are cleared', async () => {
    requestEngine.mockResolvedValue({ data: { rounds: fixture.results }, engine: ENGINE, latest: true });
    render(<LegReview leg={LEG} names={['青木', '加藤']} at={(side) => side} rules={ATDO_SINGLES} />);
    open();
    fireEvent.change(screen.getByTestId('rule-out'), { target: { value: 'double' } });
    await flush();
    expect(requestEngine).not.toHaveBeenCalled(); // the bull is still 未確認
    fireEvent.change(screen.getByTestId('rule-bull'), { target: { value: 'separate' } });
    // The panel is now the evaluable one: open it again (a new <details>).
    open();
    await flush();
    expect(requestEngine).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('rule-status').dataset.kind).toBe('user');
    expect(screen.getByTestId('rule-status').textContent).toContain('公式ルールの確認ではありません');
    expect(screen.getByTestId('leg-review').textContent).not.toContain('公式ルール確認済み');
    expect(screen.getByTestId('leg-review-engine').textContent).toContain('(利用者による指定)');

    // An unsupported choice stops the evaluation: no earlier answer stays on screen.
    fireEvent.click(screen.getByTestId('rule-edit'));
    fireEvent.change(screen.getByTestId('rule-out'), { target: { value: 'master' } });
    await flush();
    expect(screen.getByTestId('leg-review').textContent).toMatch(/評価対象外 \(01AS 非対応のルール\)/u);
    expect(screen.queryByTestId('leg-review-engine')).toBeNull();
    expect(requestEngine).toHaveBeenCalledTimes(1);

    // Cleared: back to 未確認.
    expect(screen.queryByTestId('rule-edit')).toBeNull(); // the choice stays open to be fixed
    fireEvent.click(screen.getByTestId('rule-clear'));
    expect(screen.getByTestId('leg-review').textContent).toMatch(/評価対象外 \(ルール未確認\)/u);
    expect(localStorage.getItem('league-order:arrange-rules')).toBe('{"version":1,"scopes":{}}');
  });

  it('an answer that arrives after the rules changed is never shown', async () => {
    let answer: (value: unknown) => void = () => undefined;
    requestEngine.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    requestEngine.mockResolvedValue({ data: { rounds: fixture.results }, engine: ENGINE, latest: true });
    render(<LegReview leg={LEG} names={['青木', '加藤']} at={(side) => side} rules={ATDO_SINGLES} />);
    open();
    fireEvent.change(screen.getByTestId('rule-out'), { target: { value: 'double' } });
    fireEvent.change(screen.getByTestId('rule-bull'), { target: { value: 'separate' } });
    open();
    await flush();
    expect(requestEngine).toHaveBeenCalledTimes(1);
    const firstId = requestEngine.mock.calls[0][1] as string;
    // Chosen again (same values, a new choice): a new request; the first answer is stale.
    fireEvent.click(screen.getByTestId('rule-edit'));
    fireEvent.change(screen.getByTestId('rule-out'), { target: { value: '' } });
    fireEvent.change(screen.getByTestId('rule-out'), { target: { value: 'double' } });
    open();
    await flush();
    expect(requestEngine).toHaveBeenCalledTimes(2);
    expect(requestEngine.mock.calls[1][1]).not.toBe(firstId);
    await act(async () => answer({ data: { rounds: [] }, engine: { ...ENGINE, commit: 'stale000' }, latest: true }));
    await flush();
    expect(screen.getByTestId('leg-review-engine').textContent).toContain('aa12f54');
    expect(screen.queryByTestId('leg-review-error')).toBeNull();
  });

  it('a double-in game is evaluated only from a start above 350 (the in rule is outside the engine)', async () => {
    requestEngine.mockResolvedValue({ data: { rounds: fixture.results }, engine: ENGINE, latest: true });
    const doubles = { ...TDO_SINGLES, slot: { schid: 's2', label: 'ダブルス1', matchType: '01', startScore: 501, numPart: 2 } };
    render(<LegReview leg={LEG} names={['青木', '加藤']} at={(side) => side} rules={doubles} />);
    open();
    await flush();
    expect(requestEngine).toHaveBeenCalledTimes(1);
    cleanup();
    render(<LegReview leg={{ ...LEG, start: [301, 301] }} names={['青木', '加藤']} at={(side) => side} rules={doubles} />);
    open();
    await flush();
    expect(screen.getByTestId('leg-review').textContent).toMatch(/入り方を確認できません/u);
    expect(requestEngine).toHaveBeenCalledTimes(1);
  });

  it('asks the engine only when opened, then shows each visit from 350 or below and the engine version', async () => {
    requestEngine.mockResolvedValue({ data: { rounds: fixture.results }, engine: ENGINE, latest: true });
    render(<LegReview leg={LEG} names={['青木', '加藤']} at={(side) => side} rules={TDO_SINGLES} />);
    expect(requestEngine).not.toHaveBeenCalled();
    open();
    await flush();
    expect(requestEngine).toHaveBeenCalledTimes(1);
    const [, , body] = requestEngine.mock.calls[0] as [string, string, { rules: unknown; rounds: unknown[] }];
    expect(body.rules).toEqual({ out: 'double', bull: 'separate' });
    expect(body.rounds).toEqual(fixture.rounds);
    const text = screen.getByTestId('leg-review').textContent ?? '';
    expect(text).toContain('R2 ・ 321 → 181');
    expect(text).toContain('R5 ・ 40 → アガリ');
    expect(text).toContain('チェックアウト機会');
    expect(text).toContain('351 以上から始まったラウンド (1 件) は対象外です。');
    expect(text).not.toContain('R1 ・ 501');
    expect(text).not.toMatch(/判断ミス|GOOD DECISION|判断精度/u);
    expect(screen.getByTestId('leg-review-engine').textContent).toContain('v1.8.0 (aa12f54)');
    expect(screen.queryByTestId('leg-review-unverified')).toBeNull();
  });

  it('shows a failure with a retry, and the rest stays as it is', async () => {
    requestEngine.mockRejectedValueOnce(new EngineError('TIMEOUT', '評価エンジンから応答がありませんでした。'));
    render(<LegReview leg={LEG} names={['青木', '加藤']} at={(side) => side} rules={TDO_SINGLES} />);
    open();
    await flush();
    expect(screen.getByTestId('leg-review-error').textContent).toContain('評価できませんでした');
    requestEngine.mockResolvedValue({ data: { rounds: fixture.results }, engine: ENGINE, latest: true });
    fireEvent.click(screen.getByRole('button', { name: '再試行' }));
    await flush();
    expect(screen.queryByTestId('leg-review-error')).toBeNull();
    expect(screen.getByTestId('leg-review-engine')).toBeTruthy();
  });

  it('a malformed answer is not shown as an evaluation', async () => {
    requestEngine.mockResolvedValue({ data: { rounds: fixture.results.slice(1) }, engine: ENGINE, latest: true });
    render(<LegReview leg={LEG} names={['青木', '加藤']} at={(side) => side} rules={TDO_SINGLES} />);
    open();
    await flush();
    expect(screen.getByTestId('leg-review-error').textContent).toContain('応答を読めません');
  });

  it('heads a visit with what the engine found, not the raw finish flag', async () => {
    const inconsistent = { id: '0:0:5', status: 'not-evaluated', reason: 'INCONSISTENT', noteJa: '記録のつじつまが合いません。', start: null, outcome: null, alternatives: [], improvementJa: null };
    requestEngine.mockResolvedValue({ data: { rounds: [...fixture.results.filter((r) => r.id !== '0:0:5'), inconsistent] }, engine: ENGINE, latest: true });
    render(<LegReview leg={LEG} names={['青木', '加藤']} at={(side) => side} rules={TDO_SINGLES} />);
    open();
    await flush();
    const text = screen.getByTestId('leg-review').textContent ?? '';
    expect(text).toContain('R5 ・ 40 → 記録の整合なし');
    expect(text).not.toContain('R5 ・ 40 → アガリ');
  });

  it('shows a leg with no visit to send without asking the engine', async () => {
    const noStart: ThrowLeg = { ...LEG, start: null, throws: [{ kind: '01', side: 1, round: 1, score: 60, left: 41, darts: 3, finish: false, member: null }] };
    render(<LegReview leg={noStart} names={['青木', '加藤']} at={(side) => side} rules={TDO_SINGLES} />);
    open();
    await flush();
    expect(requestEngine).not.toHaveBeenCalled();
    expect(screen.getByTestId('leg-review').textContent).toContain('R1 ・ 判定不能');
  });

  it('an unknown reason code shows a dash, and a finished leg without a visit says so', async () => {
    const odd = { id: '0:0:5', status: 'not-evaluated', reason: 'toString', noteJa: null, start: null, outcome: null, alternatives: [], improvementJa: null };
    requestEngine.mockResolvedValue({ data: { rounds: [...fixture.results.filter((r) => r.id !== '0:0:5'), odd] }, engine: ENGINE, latest: true });
    render(<LegReview leg={LEG} names={['青木', '加藤']} at={(side) => side} rules={TDO_SINGLES} />);
    open();
    await flush();
    expect(screen.getByTestId('leg-review').textContent).toContain('R5 ・ 40 → —');
    cleanup();

    render(<LegReview leg={{ ...LEG, throws: [] }} names={['青木', '加藤']} at={(side) => side} rules={TDO_SINGLES} />);
    open();
    await flush();
    expect(screen.getByTestId('leg-review-no-record').textContent).toContain('投擲の記録が無い');
    expect(requestEngine).toHaveBeenCalledTimes(1);
  });

  it('is hidden when turned off in the settings', () => {
    saveArrangeReviewEnabled(false);
    render(<LegReview leg={LEG} names={['青木', '加藤']} at={(side) => side} rules={TDO_SINGLES} />);
    expect(screen.queryByTestId('leg-review')).toBeNull();
  });

  it('says so when the engine could not be checked against the published one (offline, say)', async () => {
    requestEngine.mockResolvedValue({ data: { rounds: fixture.results }, engine: ENGINE, latest: false });
    render(<LegReview leg={LEG} names={['青木', '加藤']} at={(side) => side} rules={TDO_SINGLES} />);
    open();
    await flush();
    expect(screen.getByTestId('leg-review-engine').textContent).toContain('v1.8.0 (aa12f54)');
    expect(screen.getByTestId('leg-review-unverified').textContent).toMatch(/最新版か確認できません/u);
  });
});
