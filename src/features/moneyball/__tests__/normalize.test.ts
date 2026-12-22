import { describe, expect, it } from 'vitest';
import { normalizePlayerKey, resolveFormatAndWeight, validateMatch } from '../normalize';
import { play } from './fixtures';

describe('normalizePlayerKey', () => {
  it('uses the id first, whatever the name says', () => {
    expect(normalizePlayerKey({ playerId: ' 3h69 ', name: '酒井 貴史' })).toBe('id:3h69');
  });
  it('folds width, spacing and case when there is no id', () => {
    const key = normalizePlayerKey({ playerId: null, name: 'abc def' });
    expect(key).toBe('name:abc def');
    expect(normalizePlayerKey({ playerId: '  ', name: '　ＡＢＣ 　 Def　' })).toBe(key);
  });
  it('gives no key for a nameless player without an id', () => {
    expect(normalizePlayerKey({ playerId: null, name: ' 　' })).toBeNull();
  });
});

describe('resolveFormatAndWeight', () => {
  it.each([
    [1, 'singles', 1],
    [2, 'doubles', 0.5],
    [3, 'trios', 1 / 3],
    [4, 'gallon', 0.25],
  ])('%i per side', (size, format, weight) => {
    expect(resolveFormatAndWeight(size)).toEqual({ format, weight });
  });
  it('has no format for other sizes', () => {
    expect(resolveFormatAndWeight(0)).toBeNull();
    expect(resolveFormatAndWeight(5)).toBeNull();
  });
});

describe('validateMatch', () => {
  const ok = play(['a'], ['b'], 2, 0);
  const player = (id: string) => ({ playerId: id, name: id });

  it('accepts a finished singles game and a draw', () => {
    expect(validateMatch(ok)).toBeNull();
    expect(validateMatch(play(['a'], ['b'], 1, 1))).toBeNull();
  });
  it.each([
    ['unfinished', { finished: false }],
    ['invalid_time', { startTimeMs: null }],
    ['invalid_time', { startTimeMs: Number.NaN }],
    ['invalid_time', { startTimeMs: 0 }],
    ['empty_team', { teamA: { ...ok.teamA, players: [] } }],
    ['size_mismatch', { teamA: { ...ok.teamA, players: [player('a'), player('c')] } }],
    ['unidentified_player', { teamA: { ...ok.teamA, players: [{ playerId: null, name: '' }] } }],
    ['duplicate_player', { teamB: { ...ok.teamB, players: [player('a')] } }],
    ['no_result', { teamA: { ...ok.teamA, legs: null } }],
    ['no_result', { teamA: { ...ok.teamA, legs: 0 }, teamB: { ...ok.teamB, legs: 0 } }],
  ] as const)('skips %s', (reason, over) => {
    expect(validateMatch({ ...ok, ...over } as typeof ok)).toBe(reason);
  });
  it('skips a gallon game with a member missing on both sides', () => {
    expect(validateMatch(play(['a', 'b', 'c'], ['d', 'e', 'f'], 1, 0, { expectedTeamSize: 4 }))).toBe('size_mismatch');
  });
  it('skips five a side', () => {
    expect(validateMatch(play(['a', 'b', 'c', 'd', 'e'], ['f', 'g', 'h', 'i', 'j'], 1, 0))).toBe('unsupported_size');
  });
});
