import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ThrowLeg } from '../matches/parse';
import {
  MATCH_RULES_STORAGE_KEY,
  OFFICIAL_RULES,
  doubleInConsistent,
  evaluationGate,
  isUnsaved,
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

const TDO_RULES = OFFICIAL_RULES.find((source) => source.leagueId === TDO)!;
/** A rulebook that settles only the out rule (test only: every real entry settles both). */
const PARTIAL: OfficialRuleSource = { ...TDO_RULES, id: 'test-partial', leagueId: 'lg_part', bull: null };
const partialSources = [...OFFICIAL_RULES, PARTIAL];
const OTHER = 'lg_other_1234';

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
  it('ATDO, TDO, TDA: double out and separate bull as the owner confirmed, for every season', () => {
    for (const leagueId of ['lg_l3hI_3397', TDO, 'lg_Ev9v_7379']) {
      const verdict = resolveRules(context({ leagueId, tournamentId: 't_any_1' }), none);
      expect(verdict.kind).toBe('official');
      if (verdict.kind !== 'official') continue;
      expect(verdict.source.basis).toBe('owner');
      expect([verdict.source.out, verdict.source.bull]).toEqual(['double', 'separate']);
    }
    expect(evaluationGate(resolveRules(context(), none), context(), leg([501, 501]))).toEqual({ key: 'o-tdo-owner-2026-12-13' });
  });

  it('TDO: the in rule comes from its documents, and only for the formats they name', () => {
    expect(TDO_RULES.documents.map((doc) => doc.url)).toEqual([
      'https://www.tokyodarts.org/html/download/tdo_league_rule_v4.pdf',
      'https://www.tokyodarts.org/html/download/tdo_kiyaku.pdf',
    ]);
    const game = (over: Partial<GameRuleContext>) => {
      const verdict = resolveRules(context(over), none);
      return verdict.kind === 'official' ? verdict.game?.in ?? null : 'not official';
    };
    expect(game({})).toBe('straight');
    expect(game({ slot: doublesSlot })).toBe('double');
    expect(game({ slot: { ...singles, startScore: 701 } })).toBeNull();
    expect(game({ slot: null })).toBeNull();
  });

  it('JDO: only a league n01 marks as a JDO event (never guessed from its title)', () => {
    const jdo = resolveRules(context({ leagueId: 'lg_mZGG_6253', jdoEvent: true }), none);
    expect(jdo.kind === 'official' && jdo.source.id).toBe('jdo-owner-2026-12-13');
    for (const jdoEvent of [false, null, undefined]) {
      const verdict = resolveRules(context({ leagueId: 'lg_mZGG_6253', seasonTitle: 'JDO 2026', jdoEvent }), none);
      expect(verdict.kind === 'unknown' && verdict.reason).toBe('NO_SOURCE');
    }
  });

  it('every official entry names its basis and a check date', () => {
    for (const source of OFFICIAL_RULES) {
      expect(source.quotes.length).toBeGreaterThan(0);
      if (source.basis === 'owner') expect(source.quotes[0]).toMatch(/^オーナーの確認/u);
      else expect(source.documents.length).toBeGreaterThan(0);
      for (const doc of source.documents) expect(doc.url).toMatch(/^https:\/\//u);
      expect(source.checkedOn).toMatch(/^\d{4}-\d{2}-\d{2}$/u);
    }
  });

  it('does not reach a league the rules were not confirmed for', () => {
    for (const over of [{ leagueId: OTHER }, { leagueId: null, tournamentId: null, slot: null }] as Partial<GameRuleContext>[]) {
      const verdict = resolveRules(context(over), none);
      expect(verdict.kind === 'unknown' && verdict.reason).toBe('NO_SOURCE');
    }
  });

  it('stops when n01 contradicts the rules (soft darts, unknown discipline, cricket)', () => {
    for (const over of [{ softdarts: true }, { softdarts: null }, { slot: { ...singles, matchType: 'cricket' } }] as Partial<GameRuleContext>[]) {
      const verdict = resolveRules(context(over), none);
      expect(verdict.kind === 'unknown' && verdict.reason).toBe('CONFLICT');
    }
  });

  it('a game the rules contradict takes only its own choice, never a shared one', () => {
    const conflicting = context({ softdarts: true });
    expect(ruleScopes(conflicting).shared).toBeNull();
    const shared = ruleScopes(context()).shared!.key;
    expect(resolveRules(conflicting, chosen(shared, 'double', 'separate')).kind).toBe('unknown');
    expect(resolveRules(conflicting, chosen('match:m1', 'double', 'separate')).kind).toBe('user');
  });

  it('two official sources for the same game are a conflict, not the first one\'s rules', () => {
    const twice = [...OFFICIAL_RULES, { ...TDO_RULES, id: 'test-dup', bull: 'fat' as const }];
    const verdict = resolveRules(context(), none, twice);
    expect(verdict.kind === 'unknown' && verdict.reason).toBe('CONFLICT');
  });

  it('a partly settled game asks for the rest, and a user choice never overrides an official item', () => {
    const part = context({ leagueId: 'lg_part' });
    const partial = resolveRules(part, none, partialSources);
    expect(partial.kind === 'unknown' && partial.reason).toBe('PARTIAL');
    expect(partial.kind === 'unknown' && partial.note).toMatch(/ダブルアウト.*ブルの得点/u);
    // The out rule is official: the user's master out is not used, their bull is.
    const verdict = resolveRules(part, chosen('match:m1', 'master', 'separate'), partialSources);
    expect(verdict.kind === 'user' && verdict.out).toBe('double');
    expect(resolveRules(context(), chosen('match:m1', 'master', 'fat')).kind).toBe('official');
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
  const atdo = context({ leagueId: OTHER, tournamentId: 't_atdo', seasonTitle: 'Other 2026 3rd' });
  const scopes = ruleScopes(atdo);

  it('is unknown until both items are chosen, and only double out / separate bull is evaluated', () => {
    const key = scopes.match!.key;
    expect(resolveRules(atdo, chosen(key, 'double', null)).kind).toBe('unknown');
    expect(resolveRules(atdo, chosen(key, 'double', 'separate')).kind).toBe('user');
    for (const [out, bull] of [['master', 'separate'], ['single', 'separate'], ['double', 'fat']] as const) {
      const verdict = resolveRules(atdo, chosen(key, out, bull));
      expect(verdict.kind === 'unsupported' && verdict.by).toBe('user');
    }
    // Out rule official, the user's fat bull: unsupported by the user, not by the rules.
    const part = resolveRules(context({ leagueId: 'lg_part' }), chosen('match:m1', null, 'fat'), partialSources);
    expect(part.kind === 'unsupported' && part.by).toBe('user');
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

  it('a failed save never overwrites what another tab saved since for the same game', () => {
    const key = scopes.match!.key;
    saveUserRules([[key, { out: 'double', bull: 'separate' }]]);
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('quota');
    });
    expect(saveUserRules([[key, null]])).toBe(false);
    expect(isUnsaved(key)).toBe(true);
    setItem.mockRestore();
    // Another tab chooses again for the same game (a new rev).
    localStorage.setItem(MATCH_RULES_STORAGE_KEY, JSON.stringify({ version: 2, scopes: { [key]: { out: 'master', bull: 'separate', rev: rev(9) } } }));
    expect(isUnsaved(key)).toBe(false);
    expect(readStoredRules().get(key)?.rev).toBe(rev(9));
    // A save for another game writes; the other tab's choice stays.
    expect(saveUserRules([['match:m3', { out: 'double', bull: null }]])).toBe(true);
    resetStoredRulesForTests();
    expect(readStoredRules().get(key)?.rev).toBe(rev(9));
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
  const atdo = context({ leagueId: OTHER, tournamentId: 't_atdo' });
  const user = resolveRules(atdo, chosen(ruleScopes(atdo).match!.key, 'double', 'separate'));
  const tdoSingles = resolveRules(context(), none);
  const tdoDoubles = resolveRules(context({ slot: doublesSlot }), none);

  it('a leg whose start is not the game slot\'s is not evaluated under its rules', () => {
    expect(tdoSingles.kind).toBe('official');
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
    expect(tdoDoubles.kind).toBe('official');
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
    // A missing round before it: the first score is not known (140 may have come first).
    expect(doubleInConsistent({ throws: [{ kind: '01', side: 0, round: 2, score: 180, left: 181, darts: 3, finish: false, member: null }] })).toBe(true);
  });
});
