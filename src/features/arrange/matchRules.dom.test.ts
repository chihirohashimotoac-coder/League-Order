import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  MATCH_RULES_STORAGE_KEY,
  N01_GAME,
  evaluationKey,
  inRuleOf,
  parseStoredRules,
  readStoredRules,
  resolveRules,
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
const none: ReadonlyMap<string, UserRules> = new Map();
const rev = (n: number): string => n.toString(16).padStart(16, '0');
const chosen = (out: UserRules['out'], bull: UserRules['bull'], mid = 'm1'): Map<string, UserRules> => new Map([[`match:${mid}`, { out, bull, rev: rev(1) }]]);
const stored = (scopes: Record<string, unknown>): void => localStorage.setItem(MATCH_RULES_STORAGE_KEY, JSON.stringify({ version: 2, scopes }));

beforeEach(() => localStorage.clear());
afterEach(() => vi.restoreAllMocks());

describe('ルール判定の優先順位', () => {
  it('n01 の 01 ゲームは、登録の無いリーグ・大会・オンラインでも標準ルールで評価する', () => {
    for (const context of [game(), game({ leagueId: null, slot: null }), { ...N01_GAME, mid: 'online-1' }, game({ softdarts: null })]) {
      expect(resolveRules(context, none)).toEqual({ kind: 'standard', rules: null });
    }
  });

  it('ATDO・TDO・TDA はオーナー確認 (公式文書による確認ではない)', () => {
    for (const [leagueId, name] of [['lg_l3hI_3397', 'ATDO'], [TDO, 'TDO'], ['lg_Ev9v_7379', 'TDA']]) {
      const verdict = resolveRules(game({ leagueId }), none);
      expect(verdict.kind === 'owner' && verdict.organization).toContain(name);
    }
  });

  it('上位の情報は下位で覆らない: 利用者の指定はオーナー確認を上書きしない', () => {
    expect(resolveRules(tdo(), chosen('master', 'fat')).kind).toBe('owner');
  });

  it('利用者の指定は標準より優先: 非対応ルールなら評価しない、対応ルールなら利用者指定', () => {
    for (const [out, bull] of [['master', null], [null, 'fat'], ['single', 'separate'], ['double', 'fat']] as const) {
      expect(resolveRules(game(), chosen(out, bull)).kind).toBe('unsupported');
    }
    expect(resolveRules(game(), chosen('double', 'separate')).kind).toBe('user');
    // A half-made choice that names no unsupported rule leaves the standard in place.
    expect(resolveRules(game(), chosen('double', null)).kind).toBe('standard');
    // Another game's choice is not this game's.
    expect(resolveRules(game({ mid: 'm2' }), chosen('master', 'separate')).kind).toBe('standard');
  });

  it('取得元が分からない試合・ソフトダーツの大会は判定不能 (指定はできる)', () => {
    const unknown = resolveRules(game({ source: null }), none);
    expect(unknown.kind === 'unknown' && unknown.choosable).toBe(true);
    expect(unknown.kind === 'unknown' && unknown.note).toMatch(/取得元/u);
    const soft = resolveRules(game({ softdarts: true }), none);
    expect(soft.kind === 'unknown' && soft.note).toMatch(/ソフトダーツ/u);
    expect(resolveRules(game({ softdarts: true }), chosen('double', 'separate')).kind).toBe('user');
    // A soft season of a confirmed league is not the confirmed (steel) one.
    expect(resolveRules(tdo({ softdarts: true }), none).kind).toBe('unknown');
    expect(resolveRules(null, none).kind).toBe('unknown');
  });

  it('記録と矛盾する明示的な情報 (日程では Cricket) は判定不能で、指定でも覆らない', () => {
    const verdict = resolveRules(tdo({ slot: { ...singles, matchType: 'cricket' } }), chosen('double', 'separate'));
    expect(verdict.kind === 'unknown' && !verdict.choosable).toBe(true);
  });

  it('評価の鍵: 指定の保存ごと・入り方ごとに変わり、評価しない状態には無い', () => {
    const standard = { kind: 'standard' as const, rules: null };
    expect(evaluationKey(standard, null)).toBe(evaluationKey({ kind: 'owner', organization: 'TDO' }, null));
    expect(evaluationKey(standard, 'double')).not.toBe(evaluationKey(standard, null));
    const user = (n: number) => ({ kind: 'user' as const, rules: { out: 'double' as const, bull: 'separate' as const, rev: rev(n) } });
    expect(evaluationKey(user(1), null)).not.toBe(evaluationKey(user(2), null));
    expect(evaluationKey(resolveRules(game({ source: null }), none), null)).toBeNull();
    expect(evaluationKey(resolveRules(game(), chosen('master', 'separate')), null)).toBeNull();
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

  it('高2: 確認範囲外の大会 (事務局の検証用 t_Aq5m_2340・新しいシーズン) や形式には当てはめない', () => {
    for (const context of [
      tdo({ tournamentId: 't_Aq5m_2340', slot: doublesSlot }),
      tdo({ tournamentId: 't_next_0001', slot: doublesSlot }),
      tdo({ slot: { ...doublesSlot, startScore: 701 } }),
      tdo({ slot: null }),
      game({ slot: doublesSlot }),
    ]) {
      expect(inRuleOf(context, start)).toBeNull();
    }
    // A leg whose start is not the slot's is not that format's leg.
    expect(inRuleOf(tdo({ slot: doublesSlot }), { start: [301, 501] })).toBeNull();
    expect(inRuleOf(tdo({ slot: doublesSlot }), { start: null })).toBeNull();
  });
});

describe('利用者の指定の保存 (この試合だけ)', () => {
  it('saves this game\'s key alone, keeps the others, and clears it', () => {
    stored({ 'match:other': { out: 'double', bull: 'separate', rev: rev(5) } });
    expect(saveUserRules('m1', { out: 'master', bull: null })).toBe(true);
    expect([...readStoredRules().keys()].sort()).toEqual(['match:m1', 'match:other']);
    expect(saveUserRules('m1', null)).toBe(true);
    expect([...readStoredRules().keys()]).toEqual(['match:other']);
    expect(saveUserRules('m1', { out: null, bull: null })).toBe(true);
    expect(readStoredRules().has('match:m1')).toBe(false);
  });

  it('a new save is a new key even with the same values (an earlier answer is never reused)', () => {
    saveUserRules('m1', { out: 'double', bull: 'separate' });
    const first = readStoredRules().get('match:m1')!.rev;
    saveUserRules('m1', { out: 'double', bull: 'separate' });
    expect(readStoredRules().get('match:m1')!.rev).not.toBe(first);
  });

  it('高1: 保存に失敗した指定は使わず、他タブの変更の後にも復活しない', () => {
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('quota');
    });
    expect(saveUserRules('m1', { out: 'master', bull: 'separate' })).toBe(false);
    expect(readStoredRules().has('match:m1')).toBe(false); // nothing unsaved is used
    setItem.mockRestore();
    // Another tab chooses for the same game, then clears it: the failed choice never comes back.
    stored({ 'match:m1': { out: 'double', bull: 'separate', rev: rev(9) } });
    expect(readStoredRules().get('match:m1')?.rev).toBe(rev(9));
    stored({});
    expect(readStoredRules().has('match:m1')).toBe(false);
    // A save for another game writes that game only (no failed choice rides along).
    expect(saveUserRules('m2', { out: 'double', bull: 'separate' })).toBe(true);
    expect([...readStoredRules().keys()]).toEqual(['match:m2']);
    // The user's next change in this tab is saved and used as it is.
    expect(saveUserRules('m1', { out: 'double', bull: null })).toBe(true);
    expect(readStoredRules().get('match:m1')?.out).toBe('double');
  });

  it('高1: 保存は保存済みの値を読み直す: 他タブが同時に書いた別の試合の指定を消さない', () => {
    readStoredRules(); // this tab's cache
    stored({ 'match:m9': { out: 'double', bull: 'separate', rev: rev(9) } }); // another tab, no event yet
    expect(saveUserRules('m1', { out: 'double', bull: 'separate' })).toBe(true);
    expect([...readStoredRules().keys()].sort()).toEqual(['match:m1', 'match:m9']);
  });

  it('never overwrites another version\'s format (a newer build in another tab)', () => {
    localStorage.setItem(MATCH_RULES_STORAGE_KEY, JSON.stringify({ version: 3, games: { m9: 'x' } }));
    expect(saveUserRules('m1', { out: 'double', bull: 'separate' })).toBe(false);
    expect(JSON.parse(localStorage.getItem(MATCH_RULES_STORAGE_KEY)!).version).toBe(3);
    localStorage.setItem(MATCH_RULES_STORAGE_KEY, '{');
    expect(saveUserRules('m1', { out: 'double', bull: 'separate' })).toBe(true); // a broken value is replaced
  });

  it('reads only well-formed entries of a game; the earlier shared keys are dropped', () => {
    expect(parseStoredRules('not json').size).toBe(0);
    expect(parseStoredRules(JSON.stringify({ version: 1, scopes: { 'match:m1': { out: 'double', bull: 'separate', savedAt: 1 } } })).size).toBe(0);
    const parsed = parseStoredRules(
      JSON.stringify({
        version: 2,
        scopes: {
          'match:m1': { out: 'double', bull: 'separate', rev: rev(1) },
          'season:t1:0:s4:501:1': { out: 'double', bull: 'separate', rev: rev(2) },
          'match:m2': { out: 'triple', bull: 'separate', rev: rev(4) },
          'match:m4': { out: 'double', bull: 'separate', rev: 'x' },
          'match:m5': { out: null, bull: null, rev: rev(6) },
          'match:a:b': { out: 'double', bull: 'separate', rev: rev(7) },
          __proto__: { out: 'double', bull: 'separate', rev: rev(8) },
        },
      }),
    );
    expect([...parsed.keys()]).toEqual(['match:m1']);
    localStorage.setItem(MATCH_RULES_STORAGE_KEY, '{');
    expect(readStoredRules().size).toBe(0);
  });
});
