import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  N01_GAME,
  evaluationKey,
  inRuleOf,
  parseStoredRule,
  readStoredRule,
  resolveRules,
  ruleStorageKey,
  saveUserRules,
  seasonRuleContext,
  type GameRuleContext,
  type UserRules,
} from './matchRules';

const TDO = 'lg_3qgW_6619';
const singles = { schid: 's4', matchType: '01', startScore: 501, numPart: 1 };
const doublesSlot = { schid: 's2', matchType: '01', startScore: 501, numPart: 2 };
/** An n01 league no rule table names (AKDO, say). */
const game = (over: Partial<GameRuleContext> = {}): GameRuleContext => ({ mid: 'm1', source: 'n01', leagueId: 'lg_Amgb_5525', tournamentId: 't_Oyyg_8973', softdarts: false, slot: singles, ...over });
const tdo = (over: Partial<GameRuleContext> = {}): GameRuleContext => game({ leagueId: TDO, tournamentId: 't_i3FQ_9507', ...over });
const rev = (n: number): string => n.toString(16).padStart(16, '0');
const chosen = (out: UserRules['out'], bull: UserRules['bull']): UserRules => ({ out, bull, rev: rev(1) });
const START: [number, number] = [501, 501];

beforeEach(() => localStorage.clear());
afterEach(() => vi.restoreAllMocks());

describe('ルール判定の優先順位', () => {
  it('n01 の 01 ゲームは、登録の無いリーグ・大会・オンラインでも標準ルールで評価する (JDO を含む)', () => {
    for (const context of [game(), game({ leagueId: null, slot: null }), { ...N01_GAME, mid: 'online-1' }, game({ softdarts: null }), game({ leagueId: 'lg_Jdo_2026' })]) {
      expect(resolveRules(context, null, START)).toEqual({ kind: 'standard', rules: null });
    }
  });

  it('ATDO・TDO・TDA はオーナー確認 (公式文書による確認ではない)', () => {
    for (const [leagueId, name] of [['lg_l3hI_3397', 'ATDO'], [TDO, 'TDO'], ['lg_Ev9v_7379', 'TDA']]) {
      const verdict = resolveRules(game({ leagueId }), null, START);
      expect(verdict.kind === 'owner' && verdict.organization).toContain(name);
    }
  });

  it('§5: オーナー確認のリーグでも、その試合の例外を指定できる (非対応なら評価しない、解除で戻る)', () => {
    expect(resolveRules(tdo(), chosen('master', 'fat'), START).kind).toBe('unsupported');
    expect(resolveRules(tdo(), chosen('double', 'separate'), START).kind).toBe('user');
    expect(resolveRules(tdo(), chosen('double', null), START)).toMatchObject({ kind: 'owner', rules: { out: 'double', bull: null } }); // a partial choice is only shown
    expect(resolveRules(tdo(), null, START).kind).toBe('owner');
  });

  it('利用者の指定は標準より優先: 非対応ルールなら評価しない、対応ルールなら利用者指定', () => {
    for (const [out, bull] of [['master', null], [null, 'fat'], ['single', 'separate'], ['double', 'fat']] as const) {
      expect(resolveRules(game(), chosen(out, bull), START).kind).toBe('unsupported');
    }
    expect(resolveRules(game(), chosen('double', 'separate'), START).kind).toBe('user');
    expect(resolveRules(game(), chosen('double', null), START).kind).toBe('standard');
    expect(resolveRules(game({ mid: null }), chosen('master', 'separate'), START).kind).toBe('standard'); // no game, no choice
  });

  it('§4.3: ソフトダーツの大会は自動評価しない (指定したときだけ評価)', () => {
    const soft = resolveRules(game({ softdarts: true }), null, START);
    expect(soft.kind === 'unknown' && soft.choosable && soft.note).toMatch(/ソフトダーツ/u);
    expect(resolveRules(game({ softdarts: true }), chosen('double', 'separate'), START).kind).toBe('user');
    expect(resolveRules(tdo({ softdarts: true }), null, START).kind).toBe('unknown'); // a soft season of a confirmed league too
  });

  it('§4.4: 試合の情報の読み込み中・取得失敗は保留 (情報が無い試合とは区別する)', () => {
    const loading = resolveRules({ ...N01_GAME, mid: 'm1', held: 'loading' }, null, START);
    expect(loading.kind === 'unknown' && loading.note).toMatch(/読み込み中/u);
    const failed = resolveRules({ ...N01_GAME, mid: 'm1', held: 'failed' }, null, START);
    expect(failed.kind === 'unknown' && failed.choosable && failed.note).toMatch(/取得できなかった.*保留/u);
    expect(resolveRules({ ...N01_GAME, mid: 'm1', held: 'failed' }, chosen('double', 'separate'), START).kind).toBe('user');
    // 読み込み中はゲーム枠 (開始点の照合) が分からないため、指定があっても評価を始めない。
    const waiting = resolveRules({ ...N01_GAME, mid: 'm1', held: 'loading' }, chosen('double', 'separate'), START);
    expect(waiting.kind === 'unknown' && waiting.choosable && waiting.rules?.out).toBe('double');
    expect(resolveRules({ ...N01_GAME, mid: 'm1', held: null }, null, START).kind).toBe('standard');
  });

  it('取得元が分からない試合は判定不能 (指定はできる)、試合の情報が無ければ指定もできない', () => {
    const unknown = resolveRules(game({ source: null }), null, START);
    expect(unknown.kind === 'unknown' && unknown.choosable && unknown.note).toMatch(/取得元/u);
    expect(resolveRules(null, null, START)).toMatchObject({ kind: 'unknown', choosable: false });
  });

  it('§8.2: 記録と矛盾する明示的な情報 (日程では Cricket・開始点が違う) は判定不能で、指定でも覆らない', () => {
    expect(resolveRules(tdo({ slot: { ...singles, matchType: 'cricket' } }), chosen('double', 'separate'), START)).toMatchObject({ kind: 'unknown', choosable: false });
    const start = resolveRules(game(), chosen('double', 'separate'), [301, 301]);
    expect(start.kind === 'unknown' && !start.choosable && start.note).toMatch(/開始点 \(301・301\).*\(501\)/u);
    expect(resolveRules(game({ slot: null }), null, [301, 301]).kind).toBe('standard'); // no slot to disagree with
    expect(resolveRules(game(), null, null).kind).toBe('standard');
  });

  it('評価の鍵: 指定の保存ごと・入り方ごとに変わり、評価しない状態には無い', () => {
    const standard = { kind: 'standard' as const, rules: null };
    expect(evaluationKey(standard, null)).toBe(evaluationKey({ kind: 'owner', organization: 'TDO', rules: null }, null));
    expect(evaluationKey(standard, 'double')).not.toBe(evaluationKey(standard, null));
    const user = (n: number) => ({ kind: 'user' as const, rules: { out: 'double' as const, bull: 'separate' as const, rev: rev(n) } });
    expect(evaluationKey(user(1), null)).not.toBe(evaluationKey(user(2), null));
    expect(evaluationKey(resolveRules(game({ source: null }), null, START), null)).toBeNull();
    expect(evaluationKey(resolveRules(game(), chosen('master', 'separate'), START), null)).toBeNull();
  });

  it('looks the game up in its division\'s own schedule only', () => {
    const season = {
      leagueId: TDO,
      tournamentId: 't_i3FQ_9507',
      softdarts: false,
      slots: [singles],
      divisionSlots: new Map([[1, [{ ...doublesSlot, schid: 'x9', label: 'ダブルス1', pt: 0, order: 1 }]]]),
    } as unknown as Parameters<typeof seasonRuleContext>[0];
    expect(seasonRuleContext(season, 'x9', 1).slot?.numPart).toBe(2);
    expect(seasonRuleContext(season, 's4', 1).slot).toBeNull();
    expect(seasonRuleContext(season, 'x9', 0).slot).toBeNull();
    expect(seasonRuleContext(season, 'x9', 1).source).toBe('n01');
  });
});

describe('入り方 (上がり方・ブルと別に決める)', () => {
  const start = { start: [501, 501] as [number, number] };

  it('TDO の確認済みシーズンの、文書の形式だけ (シングルス・チームはストレート、ダブルスはダブル)', () => {
    expect(inRuleOf(tdo(), start)?.rule).toBe('straight');
    expect(inRuleOf(tdo({ slot: doublesSlot }), start)?.rule).toBe('double');
    expect(inRuleOf(tdo({ slot: { ...singles, startScore: 1001, numPart: 4 } }), { start: [1001, 1001] })?.rule).toBe('straight');
  });

  it('高2・§6: 確認範囲外 (事務局の検証用 t_Aq5m_2340・新しいシーズン) や形式には当てはめない (入り方は不明のまま、評価は続く)', () => {
    for (const context of [
      tdo({ tournamentId: 't_Aq5m_2340', slot: doublesSlot }),
      tdo({ tournamentId: 't_next_0001', slot: doublesSlot }),
      tdo({ slot: { ...doublesSlot, startScore: 701 } }),
      tdo({ slot: null }),
      game({ slot: doublesSlot }),
    ]) {
      expect(inRuleOf(context, start)).toBeNull();
    }
    for (const context of [tdo({ tournamentId: 't_Aq5m_2340', slot: doublesSlot }), tdo({ tournamentId: 't_next_0001', slot: doublesSlot }), tdo({ slot: null }), game({ slot: doublesSlot })]) {
      expect(evaluationKey(resolveRules(context, null, [501, 501]), null)).not.toBeNull();
    }
    expect(inRuleOf(tdo({ slot: doublesSlot }), { start: [301, 501] })).toBeNull();
    expect(inRuleOf(tdo({ slot: doublesSlot }), { start: null })).toBeNull();
  });
});

describe('利用者の指定の保存 (試合ごとのキー)', () => {
  it('saves and clears this game\'s own key only', () => {
    localStorage.setItem(ruleStorageKey('other'), JSON.stringify({ version: 3, out: 'double', bull: 'separate', rev: rev(5) }));
    expect(saveUserRules('m1', { out: 'master', bull: null })).toBe(true);
    expect(readStoredRule('m1')).toMatchObject({ out: 'master', bull: null });
    expect(saveUserRules('m1', null)).toBe(true);
    expect(localStorage.getItem(ruleStorageKey('m1'))).toBeNull();
    expect(saveUserRules('m1', { out: null, bull: null })).toBe(true);
    expect(localStorage.getItem(ruleStorageKey('m1'))).toBeNull();
    expect(readStoredRule('other')?.rev).toBe(rev(5));
  });

  it('a new save is a new key even with the same values (an earlier answer is never reused)', () => {
    saveUserRules('m1', { out: 'double', bull: 'separate' });
    const first = readStoredRule('m1')!.rev;
    saveUserRules('m1', { out: 'double', bull: 'separate' });
    expect(readStoredRule('m1')!.rev).not.toBe(first);
  });

  it('高1・§8.1: 保存に失敗した指定は使わず、他タブの変更の後にも復活しない', () => {
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('quota');
    });
    expect(saveUserRules('m1', { out: 'master', bull: 'separate' })).toBe(false);
    expect(readStoredRule('m1')).toBeNull();
    setItem.mockRestore();
    // Another tab chooses for the same game, then clears it: the failed choice never comes back.
    localStorage.setItem(ruleStorageKey('m1'), JSON.stringify({ version: 3, out: 'double', bull: 'separate', rev: rev(9) }));
    expect(readStoredRule('m1')?.rev).toBe(rev(9));
    localStorage.removeItem(ruleStorageKey('m1'));
    expect(readStoredRule('m1')).toBeNull();
    expect(saveUserRules('m1', { out: 'double', bull: null })).toBe(true);
    expect(readStoredRule('m1')?.out).toBe('double');
  });

  it('§8.1: 別々の試合の保存は互いの値を読まない (古い読み取りで別の試合の指定を消すことがない)', () => {
    // Tab B wrote m9 a moment ago; this tab saves m1 and clears m2 without reading anything else.
    localStorage.setItem(ruleStorageKey('m9'), JSON.stringify({ version: 3, out: 'double', bull: 'separate', rev: rev(9) }));
    const getItem = vi.spyOn(Storage.prototype, 'getItem');
    expect(saveUserRules('m1', { out: 'double', bull: 'separate' })).toBe(true);
    expect(saveUserRules('m2', null)).toBe(true);
    expect(getItem).not.toHaveBeenCalled();
    getItem.mockRestore();
    expect(readStoredRule('m9')?.rev).toBe(rev(9));
    expect(readStoredRule('m1')?.out).toBe('double');
  });

  it('reads only a well-formed value of the current format', () => {
    expect(parseStoredRule('not json')).toBeNull();
    expect(parseStoredRule(JSON.stringify({ version: 2, out: 'double', bull: 'separate', rev: rev(1) }))).toBeNull();
    expect(parseStoredRule(JSON.stringify({ version: 3, out: 'triple', bull: 'separate', rev: rev(1) }))).toBeNull();
    expect(parseStoredRule(JSON.stringify({ version: 3, out: 'double', bull: 'separate', rev: 'x' }))).toBeNull();
    expect(parseStoredRule(JSON.stringify({ version: 3, out: null, bull: null, rev: rev(1) }))).toBeNull();
    expect(parseStoredRule(JSON.stringify({ version: 3, out: 'double', bull: null, rev: rev(1) }))).toEqual({ out: 'double', bull: null, rev: rev(1) });
    localStorage.setItem(ruleStorageKey('m1'), '{');
    expect(readStoredRule('m1')).toBeNull();
  });
});
