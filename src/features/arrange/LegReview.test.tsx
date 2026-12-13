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

const SINGLES = { schid: 's4', matchType: '01', startScore: 501, numPart: 1 };
const DOUBLES = { schid: 's2', matchType: '01', startScore: 501, numPart: 2 };
/** TDO 2026/3rd シングルス1: 上がり方・ブルはオーナー確認、入り方は TDO の文書 (ストレートイン)。 */
const OFFICIAL_SINGLES = { mid: 'm1', source: 'n01' as const, leagueId: 'lg_3qgW_6619', tournamentId: 't_i3FQ_9507', softdarts: false, slot: SINGLES };
/** ルール表に無い n01 のリーグ (標準ルールで評価)。 */
const STANDARD = { mid: 'm2', source: 'n01' as const, leagueId: 'lg_other_1234', tournamentId: 't_other', softdarts: false, slot: { ...SINGLES, schid: 'a1' } };
/** n01 の大会・オンライン・Light League: リーグの情報が無い。 */
const N01_ONLY = { mid: 'm5', source: 'n01' as const, leagueId: null, tournamentId: null, softdarts: null, slot: null };

const ENGINE = { appVersion: 'v1.8.0', commit: 'aa12f54abcdef', protocolVersion: 1 };
const visits: [0 | 1, number, number, number, number?, boolean?][] = [
  [0, 1, 180, 321], [1, 1, 100, 401], [0, 2, 140, 181], [1, 2, 0, 401], [0, 3, 60, 121], [1, 3, 140, 261], [0, 4, 81, 40], [1, 4, 100, 161], [0, 5, 40, 0, 1, true],
];
const LEG: ThrowLeg = {
  index: 0, first: 0, ended: true, winner: 0, thrower: null, round: null, member: null, left: null, start: [501, 501], numbers: null, marks: null, points: null, bull: false, dartsTotal: null,
  throws: visits.map(([side, round, score, left, darts, finish]) => ({ kind: '01', side, round, score, left, darts: darts ?? 3, finish: !!finish, member: null })),
};
const answered = (): void => {
  requestEngine.mockResolvedValue({ data: { rounds: fixture.results }, engine: ENGINE, latest: true });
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
const KEY = 'league-order:arrange-rules:';
const stored = (): string[] => Object.keys(localStorage).filter((key) => key.startsWith(KEY));
const otherTab = (mid: string, value: string | null): void => {
  act(() => {
    if (value === null) localStorage.removeItem(KEY + mid);
    else localStorage.setItem(KEY + mid, value);
    window.dispatchEvent(new StorageEvent('storage', { key: KEY + mid }));
  });
};

beforeEach(() => {
  localStorage.clear();
  saveArrangeReviewEnabled(true);
  requestEngine.mockReset();
});
afterEach(cleanup);

describe('アレンジ評価 (Leg 履歴)', () => {
  it('n01 の 01 ゲームは、登録の無いリーグでも標準ルールで評価し、標準であって公式ではないと示す', async () => {
    answered();
    render(<LegReview leg={LEG} names={['青木', '加藤']} at={(side) => side} rules={STANDARD} />);
    expect(screen.getByTestId('leg-review').textContent).toContain('残し方・結果 (標準ルール)');
    open();
    await flush();
    expect(requestEngine).toHaveBeenCalledTimes(1);
    const status = screen.getByTestId('rule-status');
    expect(status.dataset.kind).toBe('standard');
    expect(status.textContent).toContain('標準ルールで評価');
    expect(screen.getByTestId('rule-source').textContent).toBe('n01 の 01 ゲームをセパレートブル・ダブルアウトとして評価しています。');
    expect(screen.getByTestId('leg-review').textContent).not.toMatch(/公式|オーナー確認/u);
    expect(screen.getByTestId('leg-review-engine').textContent).toContain('(標準ルール)');
    // The choice is an exception tool: folded away until asked for.
    expect(screen.queryByTestId('rule-picker')).toBeNull();
    fireEvent.click(screen.getByTestId('rule-edit'));
    expect(screen.getByTestId('rule-picker')).toBeTruthy();
  });

  it('n01 の大会・オンライン・Light League の試合 (リーグの情報なし) も標準ルールで評価する', async () => {
    answered();
    render(<LegReview leg={LEG} names={['青木', '加藤']} at={(side) => side} rules={N01_ONLY} />);
    open();
    await flush();
    expect(screen.getByTestId('rule-status').dataset.kind).toBe('standard');
    expect(requestEngine).toHaveBeenCalledTimes(1);
  });

  it('ATDO・TDO・TDA はオーナー確認と示し、指定欄は畳んでおく', async () => {
    answered();
    for (const [leagueId, name] of [['lg_l3hI_3397', 'ATDO'], ['lg_3qgW_6619', 'TDO'], ['lg_Ev9v_7379', 'TDA']]) {
      render(<LegReview leg={LEG} names={['青木', '加藤']} at={(side) => side} rules={{ ...OFFICIAL_SINGLES, leagueId }} />);
      expect(screen.getByTestId('leg-review').textContent).toContain('残し方・結果 (ルール確認済み・オーナー確認)');
      open();
      await flush();
      expect(screen.getByTestId('rule-status').dataset.kind).toBe('owner');
      expect(screen.getByTestId('rule-source').textContent).toMatch(new RegExp(`${name}.*オーナーが確認 \\(確認日 2026-12-13\\)`, 'u'));
      expect(screen.getByTestId('leg-review').textContent).not.toContain('公式ルール確認済み');
      expect(screen.getByTestId('rule-edit').textContent).toBe('ルールが違う場合');
      expect(screen.queryByTestId('rule-picker')).toBeNull();
      cleanup();
    }
  });

  it('TDO の確認済みシーズンでは、入り方とその出典 (文書) を別に示す', () => {
    answered();
    render(<LegReview leg={LEG} names={['青木', '加藤']} at={(side) => side} rules={OFFICIAL_SINGLES} />);
    open();
    expect(screen.getByTestId('rule-in').textContent).toMatch(/入り方: ストレートイン \(シングルスゲーム 501。出典: TDOリーグ競技規則 \(第4版\)・TDOパブリーグ規約/u);
    cleanup();
    render(<LegReview leg={LEG} names={['青木', '加藤']} at={(side) => side} rules={STANDARD} />);
    open();
    expect(screen.queryByTestId('rule-in')).toBeNull();
  });

  it('取得元が分からない試合は判定不能で、評価エンジンに問い合わせない', async () => {
    render(<LegReview leg={LEG} names={['青木', '加藤']} at={(side) => side} rules={{ ...STANDARD, source: null }} />);
    expect(screen.getByTestId('leg-review').textContent).toContain('判定不能 (ルールを確定できません)');
    open();
    expect(screen.getByTestId('rule-status').dataset.kind).toBe('unknown');
    expect(screen.getByTestId('rule-source').textContent).toMatch(/取得元/u);
    expect(screen.getByTestId('leg-review-rules').textContent).toContain('推測して評価することはしません');
    expect((screen.getByTestId('rule-out') as HTMLSelectElement).value).toBe('');
    expect((screen.getByTestId('rule-bull') as HTMLSelectElement).value).toBe('');
    await flush();
    expect(requestEngine).not.toHaveBeenCalled();
    cleanup();
    render(<LegReview leg={LEG} names={['青木', '加藤']} at={(side) => side} />);
    open();
    expect(screen.queryByTestId('rule-picker')).toBeNull(); // no game to save a choice for
  });

  it('ソフトダーツの大会は判定不能で、利用者が試合ごとに指定すると評価する', async () => {
    answered();
    render(<LegReview leg={LEG} names={['青木', '加藤']} at={(side) => side} rules={{ ...STANDARD, softdarts: true }} />);
    open();
    expect(screen.getByTestId('rule-source').textContent).toMatch(/ソフトダーツ/u);
    fireEvent.change(screen.getByTestId('rule-out'), { target: { value: 'double' } });
    await flush();
    expect(requestEngine).not.toHaveBeenCalled(); // the bull is still 未確認
    expect((screen.getByTestId('rule-out') as HTMLSelectElement).value).toBe('double');
    fireEvent.change(screen.getByTestId('rule-bull'), { target: { value: 'separate' } });
    open(); // the evaluable panel is a new <details>
    await flush();
    expect(requestEngine).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('rule-status').dataset.kind).toBe('user');
    expect(screen.getByTestId('rule-source').textContent).toContain('この試合だけに、この端末で指定したルールです。');
    expect(screen.getByTestId('leg-review-engine').textContent).toContain('(利用者指定)');
    expect(stored()).toEqual([`${KEY}m2`]);
  });

  it('非対応ルールの指定で評価をやめ (前の結果を残さない)、解除で標準に戻る', async () => {
    answered();
    render(<LegReview leg={LEG} names={['青木', '加藤']} at={(side) => side} rules={STANDARD} />);
    open();
    await flush();
    expect(screen.getByTestId('leg-review-engine')).toBeTruthy();
    fireEvent.click(screen.getByTestId('rule-edit'));
    fireEvent.change(screen.getByTestId('rule-out'), { target: { value: 'master' } });
    expect(screen.getByTestId('leg-review').textContent).toContain('評価対象外 (非対応ルール)');
    expect(screen.getByTestId('rule-status').dataset.kind).toBe('unsupported');
    expect(screen.queryByTestId('leg-review-engine')).toBeNull();
    expect(screen.queryByTestId('rule-edit')).toBeNull(); // the choice stays open to be fixed
    fireEvent.click(screen.getByTestId('rule-clear'));
    expect(screen.getByTestId('leg-review').textContent).toContain('残し方・結果 (標準ルール)');
    expect(stored()).toEqual([]);
  });

  it('標準ルールの試合で片方だけ指定しても、その選択を表示したまま残りを選べる', () => {
    answered();
    render(<LegReview leg={LEG} names={['青木', '加藤']} at={(side) => side} rules={STANDARD} />);
    open();
    fireEvent.click(screen.getByTestId('rule-edit'));
    fireEvent.change(screen.getByTestId('rule-out'), { target: { value: 'double' } });
    expect(screen.getByTestId('rule-status').dataset.kind).toBe('standard');
    expect((screen.getByTestId('rule-out') as HTMLSelectElement).value).toBe('double');
    fireEvent.change(screen.getByTestId('rule-bull'), { target: { value: 'separate' } });
    expect(screen.getByTestId('rule-status').dataset.kind).toBe('user');
  });

  it('高1: 保存に失敗した指定は使わず、そう示す (他タブの変更後にも復活しない)', async () => {
    answered();
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('quota');
    });
    render(<LegReview leg={LEG} names={['青木', '加藤']} at={(side) => side} rules={STANDARD} />);
    open();
    fireEvent.click(screen.getByTestId('rule-edit'));
    fireEvent.change(screen.getByTestId('rule-out'), { target: { value: 'master' } });
    setItem.mockRestore();
    expect(screen.getByTestId('rule-save-failed').textContent).toBe('この端末に保存できなかったため、指定は反映していません。');
    expect(screen.getByTestId('rule-status').dataset.kind).toBe('standard'); // the failed choice is not used
    expect((screen.getByTestId('rule-out') as HTMLSelectElement).value).toBe('');
    // Another tab chooses and then clears this game: the failed choice does not come back.
    otherTab('m2', JSON.stringify({ version: 3, out: 'double', bull: 'separate', rev: '00000000000000bb' }));
    expect(screen.getByTestId('rule-status').dataset.kind).toBe('user'); // another tab's choice is followed
    otherTab('m2', null);
    expect(screen.getByTestId('rule-status').dataset.kind).toBe('standard');
    expect(screen.getByTestId('leg-review').textContent).not.toContain('非対応ルール');
  });

  it('§5: オーナー確認のリーグでも、その試合だけ例外を指定でき、解除で元に戻る', async () => {
    answered();
    render(<LegReview leg={LEG} names={['青木', '加藤']} at={(side) => side} rules={OFFICIAL_SINGLES} />);
    open();
    await flush();
    fireEvent.click(screen.getByTestId('rule-edit'));
    fireEvent.change(screen.getByTestId('rule-bull'), { target: { value: 'fat' } });
    expect(screen.getByTestId('leg-review').textContent).toContain('評価対象外 (非対応ルール)');
    expect(screen.queryByTestId('leg-review-engine')).toBeNull();
    expect(stored()).toEqual([`${KEY}m1`]);
    fireEvent.click(screen.getByTestId('rule-clear'));
    expect(screen.getByTestId('rule-status').dataset.kind).toBe('owner');
    expect(screen.getByTestId('leg-review').textContent).toContain('残し方・結果 (ルール確認済み・オーナー確認)');
    cleanup();
    // Another game of the same league keeps the owner's confirmation.
    otherTab('m1', JSON.stringify({ version: 3, out: 'master', bull: null, rev: '00000000000000aa' }));
    render(<LegReview leg={LEG} names={['青木', '加藤']} at={(side) => side} rules={{ ...OFFICIAL_SINGLES, mid: 'm9' }} />);
    expect(screen.getByTestId('leg-review').textContent).toContain('ルール確認済み・オーナー確認');
  });

  it('§8.2: Leg の開始点がゲーム枠と違う記録は判定不能で、指定もできない', async () => {
    render(<LegReview leg={{ ...LEG, start: [301, 301] }} names={['青木', '加藤']} at={(side) => side} rules={OFFICIAL_SINGLES} />);
    open();
    expect(screen.getByTestId('rule-source').textContent).toMatch(/開始点 \(301・301\).*\(501\).*矛盾/u);
    expect(screen.queryByTestId('rule-picker')).toBeNull();
    await flush();
    expect(requestEngine).not.toHaveBeenCalled();
  });

  it('§4.4: 試合の情報の取得に失敗したら保留し、再取得を出す', async () => {
    const retry = vi.fn();
    render(<LegReview leg={LEG} names={['青木', '加藤']} at={(side) => side} rules={{ ...N01_ONLY, held: 'failed', retry }} />);
    expect(screen.getByTestId('leg-review').textContent).toContain('判定不能');
    open();
    expect(screen.getByTestId('rule-source').textContent).toMatch(/取得できなかったため、評価を保留/u);
    fireEvent.click(screen.getByTestId('rule-retry'));
    expect(retry).toHaveBeenCalledTimes(1);
    await flush();
    expect(requestEngine).not.toHaveBeenCalled();
  });

  it('記録と矛盾する明示的な情報 (日程では Cricket) は判定不能で、指定もできない', async () => {
    render(<LegReview leg={LEG} names={['青木', '加藤']} at={(side) => side} rules={{ ...OFFICIAL_SINGLES, slot: { ...SINGLES, matchType: 'cricket' } }} />);
    open();
    expect(screen.getByTestId('rule-source').textContent).toMatch(/01 ではない.*矛盾/u);
    expect(screen.queryByTestId('rule-picker')).toBeNull();
    await flush();
    expect(requestEngine).not.toHaveBeenCalled();
  });

  it('an answer that arrives after the rules changed is never shown', async () => {
    let answer: (value: unknown) => void = () => undefined;
    requestEngine.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    requestEngine.mockResolvedValue({ data: { rounds: fixture.results }, engine: ENGINE, latest: true });
    render(<LegReview leg={LEG} names={['青木', '加藤']} at={(side) => side} rules={{ ...STANDARD, softdarts: true }} />);
    open();
    fireEvent.change(screen.getByTestId('rule-out'), { target: { value: 'double' } });
    fireEvent.change(screen.getByTestId('rule-bull'), { target: { value: 'separate' } });
    open();
    await flush();
    expect(requestEngine).toHaveBeenCalledTimes(1);
    const firstId = requestEngine.mock.calls[0][1] as string;
    // Chosen again (same values, a new save): a new request; the first answer is stale.
    fireEvent.click(screen.getByTestId('rule-edit'));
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

  it('高2: TDO の確認済みシーズンのダブルスだけ、最初の得点をダブルインとして確かめる', async () => {
    answered();
    const doubles = { ...OFFICIAL_SINGLES, slot: DOUBLES };
    // The fixture's leg opens with 180: impossible with a double first.
    render(<LegReview leg={LEG} names={['青木', '加藤']} at={(side) => side} rules={doubles} />);
    open();
    await flush();
    expect(screen.getByTestId('leg-review').textContent).toContain('ダブルインでは出せない点数');
    expect(requestEngine).not.toHaveBeenCalled();
    cleanup();
    const opened = { ...LEG, throws: LEG.throws.map((row) => (row.kind === '01' && row.side === 0 && row.round === 1 ? { ...row, score: 140, left: 361 } : row.kind === '01' && row.side === 0 && row.round === 2 ? { ...row, score: 180 } : row)) };
    render(<LegReview leg={opened} names={['青木', '加藤']} at={(side) => side} rules={doubles} />);
    open();
    await flush();
    expect(requestEngine).toHaveBeenCalledTimes(1);
    cleanup();
    // 事務局の検証用大会 (t_Aq5m_2340) のダブルスには当てはめない: 入り方は不明のまま、上がり方・ブルで評価する。
    render(<LegReview leg={LEG} names={['青木', '加藤']} at={(side) => side} rules={{ ...doubles, tournamentId: 't_Aq5m_2340' }} />);
    open();
    await flush();
    expect(screen.queryByTestId('rule-in')).toBeNull();
    expect(screen.getByTestId('leg-review').textContent).not.toContain('ダブルインでは出せない点数');
    expect(requestEngine).toHaveBeenCalledTimes(2);
  });

  it('asks the engine only when opened, then shows each visit from 350 or below and the engine version', async () => {
    requestEngine.mockResolvedValue({ data: { rounds: fixture.results }, engine: ENGINE, latest: true });
    render(<LegReview leg={LEG} names={['青木', '加藤']} at={(side) => side} rules={OFFICIAL_SINGLES} />);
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
    render(<LegReview leg={LEG} names={['青木', '加藤']} at={(side) => side} rules={OFFICIAL_SINGLES} />);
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
    render(<LegReview leg={LEG} names={['青木', '加藤']} at={(side) => side} rules={OFFICIAL_SINGLES} />);
    open();
    await flush();
    expect(screen.getByTestId('leg-review-error').textContent).toContain('応答を読めません');
  });

  it('heads a visit with what the engine found, not the raw finish flag', async () => {
    const inconsistent = { id: '0:0:5', status: 'not-evaluated', reason: 'INCONSISTENT', noteJa: '記録のつじつまが合いません。', start: null, outcome: null, alternatives: [], improvementJa: null };
    requestEngine.mockResolvedValue({ data: { rounds: [...fixture.results.filter((r) => r.id !== '0:0:5'), inconsistent] }, engine: ENGINE, latest: true });
    render(<LegReview leg={LEG} names={['青木', '加藤']} at={(side) => side} rules={OFFICIAL_SINGLES} />);
    open();
    await flush();
    const text = screen.getByTestId('leg-review').textContent ?? '';
    expect(text).toContain('R5 ・ 40 → 記録の整合なし');
    expect(text).not.toContain('R5 ・ 40 → アガリ');
  });

  it('shows a leg with no visit to send without asking the engine', async () => {
    const noStart: ThrowLeg = { ...LEG, start: null, throws: [{ kind: '01', side: 1, round: 1, score: 60, left: 41, darts: 3, finish: false, member: null }] };
    render(<LegReview leg={noStart} names={['青木', '加藤']} at={(side) => side} rules={OFFICIAL_SINGLES} />);
    open();
    await flush();
    expect(requestEngine).not.toHaveBeenCalled();
    expect(screen.getByTestId('leg-review').textContent).toContain('R1 ・ 判定不能');
  });

  it('an unknown reason code shows a dash, and a finished leg without a visit says so', async () => {
    const odd = { id: '0:0:5', status: 'not-evaluated', reason: 'toString', noteJa: null, start: null, outcome: null, alternatives: [], improvementJa: null };
    requestEngine.mockResolvedValue({ data: { rounds: [...fixture.results.filter((r) => r.id !== '0:0:5'), odd] }, engine: ENGINE, latest: true });
    render(<LegReview leg={LEG} names={['青木', '加藤']} at={(side) => side} rules={OFFICIAL_SINGLES} />);
    open();
    await flush();
    expect(screen.getByTestId('leg-review').textContent).toContain('R5 ・ 40 → —');
    cleanup();

    render(<LegReview leg={{ ...LEG, throws: [] }} names={['青木', '加藤']} at={(side) => side} rules={OFFICIAL_SINGLES} />);
    open();
    await flush();
    expect(screen.getByTestId('leg-review-no-record').textContent).toContain('投擲の記録が無い');
    expect(requestEngine).toHaveBeenCalledTimes(1);
  });

  it('is hidden when turned off in the settings', () => {
    saveArrangeReviewEnabled(false);
    render(<LegReview leg={LEG} names={['青木', '加藤']} at={(side) => side} rules={OFFICIAL_SINGLES} />);
    expect(screen.queryByTestId('leg-review')).toBeNull();
  });

  it('says so when the engine could not be checked against the published one (offline, say)', async () => {
    requestEngine.mockResolvedValue({ data: { rounds: fixture.results }, engine: ENGINE, latest: false });
    render(<LegReview leg={LEG} names={['青木', '加藤']} at={(side) => side} rules={OFFICIAL_SINGLES} />);
    open();
    await flush();
    expect(screen.getByTestId('leg-review-engine').textContent).toContain('v1.8.0 (aa12f54)');
    expect(screen.getByTestId('leg-review-unverified').textContent).toMatch(/最新版か確認できません/u);
  });
});
