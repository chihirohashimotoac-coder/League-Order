import { beforeEach, describe, expect, it } from 'vitest';
import {
  MATCH_RULES_STORAGE_KEY,
  OFFICIAL_RULES,
  evaluationGate,
  parseStoredRules,
  readStoredRules,
  resetStoredRulesForTests,
  resolveRules,
  saveUserRules,
  scopeOf,
  type GameRuleContext,
  type UserRules,
} from './matchRules';

const TDO = 'lg_3qgW_6619';
const singles = { schid: 's4', label: 'シングルス1', matchType: '01', startScore: 501, numPart: 1 };
const context = (over: Partial<GameRuleContext> = {}): GameRuleContext => ({
  mid: 'm1',
  leagueId: TDO,
  tournamentId: 't_i3FQ_9507',
  seasonTitle: 'TDO 2026/3rd',
  softdarts: false,
  slot: singles,
  ...over,
});
const none: ReadonlyMap<string, UserRules> = new Map();

beforeEach(() => {
  localStorage.clear();
  resetStoredRulesForTests();
});

describe('公式ルールによる自動判定', () => {
  it('confirms a TDO season game whose format is the rulebook\'s, with its source and in rule', () => {
    const verdict = resolveRules(context(), none);
    expect(verdict.kind).toBe('official');
    if (verdict.kind !== 'official') return;
    expect(verdict.source.documents.map((doc) => doc.url)).toEqual([
      'https://www.tokyodarts.org/html/download/tdo_league_rule_v4.pdf',
      'https://www.tokyodarts.org/html/download/tdo_kiyaku.pdf',
    ]);
    expect(verdict.game.in).toBe('straight');
    expect(resolveRules(context({ slot: { ...singles, startScore: 1001, numPart: 4 } }), none).kind).toBe('official');
    const doubles = resolveRules(context({ slot: { ...singles, numPart: 2 } }), none);
    expect(doubles.kind === 'official' && doubles.game.in).toBe('double');
  });

  it('every official entry names a document, a check date and rules the engine evaluates', () => {
    for (const source of OFFICIAL_RULES) {
      expect(source.documents.length).toBeGreaterThan(0);
      for (const doc of source.documents) expect(doc.url).toMatch(/^https:\/\//u);
      expect(source.checkedOn).toMatch(/^\d{4}-\d{2}-\d{2}$/u);
      expect(Object.keys(source.seasons).length).toBeGreaterThan(0);
    }
  });

  it('does not reach a season, league or discipline the rulebook was not checked against', () => {
    // A TDO season not listed (a new season, the 事務局 test event, the Years Championship).
    expect(resolveRules(context({ tournamentId: 't_Aq5m_2340' }), none).kind).toBe('unknown');
    expect(resolveRules(context({ tournamentId: 't_RlQN_7254' }), none).kind).toBe('unknown');
    // Another league, even with the same season id.
    expect(resolveRules(context({ leagueId: 'lg_l3hI_3397' }), none).kind).toBe('unknown');
    // n01 alone never makes the rules: a game outside any season.
    expect(resolveRules(context({ leagueId: null, tournamentId: null, slot: null }), none).kind).toBe('unknown');
  });

  it('stops when n01 contradicts the rulebook (soft darts, an unknown game format, cricket)', () => {
    for (const over of [{ softdarts: true }, { softdarts: null }, { slot: { ...singles, startScore: 701 } }, { slot: { ...singles, matchType: 'cricket' } }, { slot: null }] as Partial<GameRuleContext>[]) {
      const verdict = resolveRules(context(over), none);
      expect(verdict.kind).toBe('unknown');
      expect(verdict.kind === 'unknown' && verdict.reason).toBe('CONFLICT');
    }
  });

  it('a user choice never overrides an official rule', () => {
    const scope = scopeOf(context())!;
    const verdict = resolveRules(context(), new Map([[scope.key, { out: 'master', bull: 'fat', savedAt: 1 }]]));
    expect(verdict.kind).toBe('official');
  });
});

describe('利用者による手動指定', () => {
  const atdo = context({ leagueId: 'lg_l3hI_3397', tournamentId: 't_atdo', seasonTitle: 'ATDO 2026 3rd' });

  it('is unknown until both the out rule and the bull are chosen, and only double out / separate bull is evaluated', () => {
    const key = scopeOf(atdo)!.key;
    expect(resolveRules(atdo, new Map([[key, { out: 'double', bull: null, savedAt: 1 }]])).kind).toBe('unknown');
    expect(resolveRules(atdo, new Map([[key, { out: 'double', bull: 'separate', savedAt: 1 }]])).kind).toBe('user');
    for (const [out, bull] of [['master', 'separate'], ['single', 'separate'], ['double', 'fat']] as const) {
      const verdict = resolveRules(atdo, new Map([[key, { out, bull, savedAt: 1 }]]));
      expect(verdict.kind === 'unsupported' && verdict.by).toBe('user');
    }
  });

  it('applies to its season and game slot only: not another slot, season or match', () => {
    saveUserRules(scopeOf(atdo)!.key, 'double', 'separate', 1000);
    const stored = readStoredRules();
    expect(resolveRules(atdo, stored).kind).toBe('user');
    expect(resolveRules({ ...atdo, mid: 'another-match-of-the-slot' }, stored).kind).toBe('user');
    expect(resolveRules({ ...atdo, slot: { ...singles, schid: 's5', label: 'シングルス2' } }, stored).kind).toBe('unknown');
    expect(resolveRules({ ...atdo, tournamentId: 't_atdo_next' }, stored).kind).toBe('unknown');
    // A game outside any season is its own scope.
    const lone = context({ leagueId: null, tournamentId: null, seasonTitle: null, slot: null, mid: 'm9' });
    expect(scopeOf(lone)).toEqual({ key: 'match:m9', label: 'この試合 (ゲーム) だけ' });
    expect(resolveRules(lone, stored).kind).toBe('unknown');
  });

  it('is saved, restored and cleared on this device; a new choice is a new evaluation key', () => {
    const key = scopeOf(atdo)!.key;
    expect(saveUserRules(key, 'double', 'separate', 1000)).toBe(true);
    resetStoredRulesForTests();
    const first = resolveRules(atdo, readStoredRules());
    expect(first.kind).toBe('user');
    saveUserRules(key, 'double', 'separate', 2000);
    const second = resolveRules(atdo, readStoredRules());
    const gateA = evaluationGate(first, [501, 501]);
    const gateB = evaluationGate(second, [501, 501]);
    expect('key' in gateA && 'key' in gateB && gateA.key !== gateB.key).toBe(true);
    saveUserRules(key, null, null, 3000);
    expect(resolveRules(atdo, readStoredRules()).kind).toBe('unknown');
  });

  it('reads only well-formed entries back from storage', () => {
    expect(parseStoredRules('not json').size).toBe(0);
    expect(parseStoredRules(JSON.stringify({ version: 2, scopes: { 'match:m1': { out: 'double', bull: 'separate', savedAt: 1 } } })).size).toBe(0);
    const parsed = parseStoredRules(
      JSON.stringify({
        version: 1,
        scopes: {
          'match:m1': { out: 'double', bull: 'separate', savedAt: 1 },
          'match:m2': { out: 'triple', bull: 'separate', savedAt: 1 },
          'other:m3': { out: 'double', bull: 'separate', savedAt: 1 },
          'match:m4': { out: 'double', bull: 'separate', savedAt: 'x' },
          'match:m5': { out: null, bull: null, savedAt: 1 },
          '__proto__': { out: 'double', bull: 'separate', savedAt: 1 },
        },
      }),
    );
    expect([...parsed.keys()]).toEqual(['match:m1']);
    localStorage.setItem(MATCH_RULES_STORAGE_KEY, '{');
    expect(readStoredRules().size).toBe(0);
  });

  it('leaves a leg from 350 or below unevaluated unless a straight in is confirmed', () => {
    const user = resolveRules(atdo, new Map([[scopeOf(atdo)!.key, { out: 'double', bull: 'separate', savedAt: 1 }]]));
    expect('blocked' in evaluationGate(user, [301, 301])).toBe(true);
    expect('blocked' in evaluationGate(user, null)).toBe(true);
    expect('key' in evaluationGate(user, [501, 501])).toBe(true);
    expect('key' in evaluationGate(resolveRules(context(), none), [301, 301])).toBe(true); // TDO singles: straight start
  });
});
