import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ThrowLeg } from '../matches/parse';
import {
  MATCH_RULES_STORAGE_KEY,
  OFFICIAL_RULES,
  doubleInConsistent,
  evaluationGate,
  parseStoredRules,
  readStoredRules,
  resetStoredRulesForTests,
  resolveRules,
  ruleScopes,
  saveUserRules,
  seasonRuleContext,
  type GameRuleContext,
  type OfficialRuleSource,
  type UserRules,
} from './matchRules';

const TDO = 'lg_3qgW_6619';
const singles = { schid: 's4', label: 'シングルス1', matchType: '01', startScore: 501, numPart: 1 };
const doublesSlot = { schid: 's2', label: 'ダブルス1', matchType: '01', startScore: 501, numPart: 2 };
const context = (over: Partial<GameRuleContext> = {}): GameRuleContext => ({
  mid: 'm1',
  leagueId: TDO,
  tournamentId: 't_i3FQ_9507',
  seasonTitle: 'TDO 2026/3rd',
  softdarts: false,
  division: 0,
  slot: singles,
  ...over,
});
const none: ReadonlyMap<string, UserRules> = new Map();
const rev = (n: number): string => n.toString(16).padStart(16, '0');
const chosen = (key: string, out: UserRules['out'], bull: UserRules['bull'], n = 1): Map<string, UserRules> => new Map([[key, { out, bull, rev: rev(n) }]]);

/** A rulebook that settles every item (test only: no real source does today). */
const FULL: OfficialRuleSource = { ...OFFICIAL_RULES[0], id: 'test-full', leagueId: 'lg_test', bull: 'separate' };
const fullSources = [...OFFICIAL_RULES, FULL];

const leg = (start: [number, number] | null, firstScores: [number, number] = [100, 60]): Pick<ThrowLeg, 'start' | 'throws'> => ({
  start,
  throws: [
    { kind: '01', side: 0, round: 1, score: 0, left: start?.[0] ?? 0, darts: 3, finish: false, member: null },
    { kind: '01', side: 0, round: 2, score: firstScores[0], left: (start?.[0] ?? 0) - firstScores[0], darts: 3, finish: false, member: null },
    { kind: '01', side: 1, round: 1, score: firstScores[1], left: (start?.[1] ?? 0) - firstScores[1], darts: 3, finish: false, member: null },
  ],
});

beforeEach(() => {
  localStorage.clear();
  resetStoredRulesForTests();
});
afterEach(() => vi.restoreAllMocks());

describe('公式ルールによる自動判定', () => {
  it('TDO: the out rule is official, the bull is not in the documents (never inferred)', () => {
    const verdict = resolveRules(context(), none);
    expect(verdict.kind).toBe('unknown');
    if (verdict.kind !== 'unknown') return;
    expect(verdict.reason).toBe('PARTIAL');
    expect(verdict.official?.source.out).toBe('double');
    expect(verdict.official?.source.bull).toBeNull();
    expect(verdict.note).toMatch(/ダブルアウト.*ブルの得点/u);
    expect(verdict.official?.source.documents.map((doc) => doc.url)).toEqual([
      'https://www.tokyodarts.org/html/download/tdo_league_rule_v4.pdf',
      'https://www.tokyodarts.org/html/download/tdo_kiyaku.pdf',
    ]);
    expect(verdict.official?.game.in).toBe('straight');
    const doubles = resolveRules(context({ slot: doublesSlot }), none);
    expect(doubles.kind === 'unknown' && doubles.official?.game.in).toBe('double');
  });

  it('a rulebook that settles every item needs no choice', () => {
    const verdict = resolveRules(context({ leagueId: 'lg_test' }), none, fullSources);
    expect(verdict.kind).toBe('official');
    expect(evaluationGate(verdict, context(), leg([501, 501]))).toEqual({ key: 'o-test-full' });
  });

  it('every official entry names a document and a check date', () => {
    for (const source of OFFICIAL_RULES) {
      expect(source.documents.length).toBeGreaterThan(0);
      for (const doc of source.documents) expect(doc.url).toMatch(/^https:\/\//u);
      expect(source.checkedOn).toMatch(/^\d{4}-\d{2}-\d{2}$/u);
      expect(Object.keys(source.seasons).length).toBeGreaterThan(0);
    }
  });

  it('does not reach a season, league or discipline the rulebook was not checked against', () => {
    for (const over of [{ tournamentId: 't_Aq5m_2340' }, { tournamentId: 't_RlQN_7254' }, { leagueId: 'lg_l3hI_3397' }, { leagueId: null, tournamentId: null, slot: null }] as Partial<GameRuleContext>[]) {
      const verdict = resolveRules(context(over), none);
      expect(verdict.kind === 'unknown' && verdict.reason).toBe('NO_SOURCE');
    }
  });

  it('stops when n01 contradicts the rulebook (soft darts, an unknown game format, cricket)', () => {
    for (const over of [{ softdarts: true }, { softdarts: null }, { slot: { ...singles, startScore: 701 } }, { slot: { ...singles, matchType: 'cricket' } }, { slot: null }] as Partial<GameRuleContext>[]) {
      const verdict = resolveRules(context(over), none);
      expect(verdict.kind === 'unknown' && verdict.reason).toBe('CONFLICT');
    }
  });

  it('a user choice never overrides an official item', () => {
    const key = ruleScopes(context()).match!.key;
    // The out rule is official: the user's master out is not used, their bull is.
    const verdict = resolveRules(context(), chosen(key, 'master', 'separate'));
    expect(verdict.kind).toBe('user');
    expect(verdict.kind === 'user' && verdict.out).toBe('double');
    expect(resolveRules(context({ leagueId: 'lg_test' }), chosen(key, 'master', 'fat'), fullSources).kind).toBe('official');
  });

  it('looks the game up in its division\'s own schedule only', () => {
    const season = {
      leagueId: TDO,
      tournamentId: 't_i3FQ_9507',
      title: 'TDO 2026/3rd',
      softdarts: false,
      slots: [singles],
      divisionSlots: new Map([[1, [{ ...doublesSlot, schid: 'x9', pt: 0, order: 1 }]]]),
    } as unknown as Parameters<typeof seasonRuleContext>[0];
    expect(seasonRuleContext(season, 'x9', 1).slot?.numPart).toBe(2);
    // The game id is another division's: not this game (no fallback to the other schedule).
    expect(seasonRuleContext(season, 's4', 1).slot).toBeNull();
    expect(seasonRuleContext(season, 'x9', 0).slot).toBeNull();
  });
});

describe('利用者による手動指定', () => {
  const atdo = context({ leagueId: 'lg_l3hI_3397', tournamentId: 't_atdo', seasonTitle: 'ATDO 2026 3rd' });
  const scopes = ruleScopes(atdo);

  it('is unknown until both items are chosen, and only double out / separate bull is evaluated', () => {
    const key = scopes.match!.key;
    expect(resolveRules(atdo, chosen(key, 'double', null)).kind).toBe('unknown');
    expect(resolveRules(atdo, chosen(key, 'double', 'separate')).kind).toBe('user');
    for (const [out, bull] of [['master', 'separate'], ['single', 'separate'], ['double', 'fat']] as const) {
      const verdict = resolveRules(atdo, chosen(key, out, bull));
      expect(verdict.kind === 'unsupported' && verdict.by).toBe('user');
    }
    // TDO: the user's fat bull makes it unsupported by the user, not by the rulebook.
    const tdo = resolveRules(context(), chosen(ruleScopes(context()).match!.key, null, 'fat'));
    expect(tdo.kind === 'unsupported' && tdo.by).toBe('user');
  });

  it('applies to this game alone by default', () => {
    saveUserRules([[scopes.match!.key, { out: 'double', bull: 'separate' }]]);
    const stored = readStoredRules();
    expect(resolveRules(atdo, stored).kind).toBe('user');
    expect(resolveRules({ ...atdo, mid: 'another-match-of-the-slot' }, stored).kind).toBe('unknown');
  });

  it('shared only when chosen, and only with the same season, division, game slot and format', () => {
    expect(scopes.shared!.key).toBe('season:t_atdo:0:s4:501:1');
    saveUserRules([[scopes.shared!.key, { out: 'double', bull: 'separate' }]]);
    const stored = readStoredRules();
    expect(resolveRules({ ...atdo, mid: 'another-match-of-the-slot' }, stored).kind).toBe('user');
    for (const over of [
      { slot: { ...singles, schid: 's5' } },
      { slot: { ...singles, startScore: 701 } }, // a 701 game is never given the 501 choice
      { slot: { ...singles, numPart: 2 } },
      { division: 1 },
      { tournamentId: 't_atdo_next' },
    ] as Partial<GameRuleContext>[]) {
      expect(resolveRules({ ...atdo, ...over }, stored).kind).toBe('unknown');
    }
    // The game's own choice wins over the shared one.
    saveUserRules([[scopes.match!.key, { out: 'master', bull: 'separate' }]]);
    expect(resolveRules(atdo, readStoredRules()).kind).toBe('unsupported');
    // A game outside any season can only be chosen for itself.
    const lone = context({ leagueId: null, tournamentId: null, seasonTitle: null, slot: null, mid: 'm9' });
    expect(ruleScopes(lone)).toEqual({ match: { key: 'match:m9', label: 'この試合 (ゲーム) だけ' }, shared: null });
  });

  it('is saved, restored and cleared; a new choice is a new evaluation key even within the same millisecond', () => {
    vi.spyOn(Date, 'now').mockReturnValue(1000);
    const key = scopes.match!.key;
    expect(saveUserRules([[key, { out: 'double', bull: 'separate' }]])).toBe(true);
    resetStoredRulesForTests();
    const first = resolveRules(atdo, readStoredRules());
    expect(first.kind).toBe('user');
    saveUserRules([[key, null]]);
    expect(resolveRules(atdo, readStoredRules()).kind).toBe('unknown');
    saveUserRules([[key, { out: 'double', bull: 'separate' }]]);
    const second = resolveRules(atdo, readStoredRules());
    const gateA = evaluationGate(first, atdo, leg([501, 501]));
    const gateB = evaluationGate(second, atdo, leg([501, 501]));
    expect('key' in gateA && 'key' in gateB && gateA.key !== gateB.key).toBe(true);
  });

  it('a failed save holds only that choice in this tab, says so, and keeps reading the others from storage', () => {
    const other = 'match:m-other';
    localStorage.setItem(MATCH_RULES_STORAGE_KEY, JSON.stringify({ version: 2, scopes: { [scopes.match!.key]: { out: 'double', bull: 'separate', rev: rev(1) } } }));
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('quota');
    });
    expect(saveUserRules([[scopes.match!.key, null]])).toBe(false);
    expect(resolveRules(atdo, readStoredRules()).kind).toBe('unknown'); // the clearing holds in this tab
    setItem.mockRestore();
    // Another tab writes another game's choice: it shows; the clearing still holds.
    localStorage.setItem(
      MATCH_RULES_STORAGE_KEY,
      JSON.stringify({ version: 2, scopes: { [scopes.match!.key]: { out: 'double', bull: 'separate', rev: rev(1) }, [other]: { out: 'double', bull: 'separate', rev: rev(2) } } }),
    );
    expect(readStoredRules().has(other)).toBe(true);
    expect(readStoredRules().has(scopes.match!.key)).toBe(false);
    // The next save that works writes the held clearing too.
    expect(saveUserRules([['match:m3', { out: 'double', bull: null }]])).toBe(true);
    resetStoredRulesForTests();
    expect([...readStoredRules().keys()].sort()).toEqual(['match:m-other', 'match:m3']);
  });

  it('reads only well-formed entries back from storage', () => {
    expect(parseStoredRules('not json').size).toBe(0);
    // The earlier format (version 1, a season key without its format) is not read.
    expect(parseStoredRules(JSON.stringify({ version: 1, scopes: { 'match:m1': { out: 'double', bull: 'separate', savedAt: 1 } } })).size).toBe(0);
    const parsed = parseStoredRules(
      JSON.stringify({
        version: 2,
        scopes: {
          'match:m1': { out: 'double', bull: 'separate', rev: rev(1) },
          'season:t1:0:s4:501:1': { out: 'double', bull: 'separate', rev: rev(2) },
          'season:t1:s4': { out: 'double', bull: 'separate', rev: rev(3) },
          'match:m2': { out: 'triple', bull: 'separate', rev: rev(4) },
          'other:m3': { out: 'double', bull: 'separate', rev: rev(5) },
          'match:m4': { out: 'double', bull: 'separate', rev: 'x' },
          'match:m5': { out: null, bull: null, rev: rev(6) },
          __proto__: { out: 'double', bull: 'separate', rev: rev(7) },
        },
      }),
    );
    expect([...parsed.keys()]).toEqual(['match:m1', 'season:t1:0:s4:501:1']);
    localStorage.setItem(MATCH_RULES_STORAGE_KEY, '{');
    expect(readStoredRules().size).toBe(0);
  });
});

describe('Leg ごとの判定', () => {
  const atdo = context({ leagueId: 'lg_l3hI_3397', tournamentId: 't_atdo' });
  const user = resolveRules(atdo, chosen(ruleScopes(atdo).match!.key, 'double', 'separate'));
  const tdoSingles = resolveRules(context(), chosen('match:m1', null, 'separate'));
  const tdoDoubles = resolveRules(context({ slot: doublesSlot }), chosen('match:m1', null, 'separate'));

  it('a leg whose start is not the game slot\'s is not evaluated under its rules', () => {
    expect(tdoSingles.kind).toBe('user');
    expect('key' in evaluationGate(tdoSingles, context(), leg([501, 501]))).toBe(true);
    const gate = evaluationGate(tdoSingles, context(), leg([301, 301]));
    expect('blocked' in gate && gate.blocked).toMatch(/開始点 \(301・301\).*\(501\)/u);
    expect('blocked' in evaluationGate(tdoSingles, context(), leg([501, 301]))).toBe(true);
  });

  it('without a confirmed straight in, only a leg from above 350 is evaluated', () => {
    const noSlot = { ...atdo, slot: null };
    const free = resolveRules(noSlot, chosen('match:m1', 'double', 'separate'));
    expect('blocked' in evaluationGate(free, noSlot, leg([301, 301]))).toBe(true);
    expect('blocked' in evaluationGate(user, atdo, leg(null))).toBe(true);
    expect('key' in evaluationGate(user, atdo, leg([501, 501]))).toBe(true);
  });

  it('double in (official): each side\'s first scoring visit must be one double in allows', () => {
    expect(tdoDoubles.kind).toBe('user');
    expect('key' in evaluationGate(tdoDoubles, context({ slot: doublesSlot }), leg([501, 501], [100, 170]))).toBe(true);
    const gate = evaluationGate(tdoDoubles, context({ slot: doublesSlot }), leg([501, 501], [180, 60]));
    expect('blocked' in gate && gate.blocked).toMatch(/ダブルイン/u);
    expect('blocked' in evaluationGate(tdoDoubles, context({ slot: doublesSlot }), leg([501, 501], [100, 169]))).toBe(true);
  });

  it('knows which first visits double in allows', () => {
    const ok = (score: number): boolean => doubleInConsistent(leg([501, 501], [score, 2]));
    expect([2, 50, 100, 140, 167, 170].every(ok)).toBe(true);
    expect([1, 169, 171, 180].some(ok)).toBe(false);
    // Visits before the first score (0) do not count.
    expect(doubleInConsistent({ throws: [] })).toBe(true);
  });
});
