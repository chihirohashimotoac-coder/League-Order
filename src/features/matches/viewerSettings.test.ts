import { describe, expect, it } from 'vitest';
import type { SavedCompare } from '../../domain/types';
import { followStateOf, parseFollowed, parseSelf, parseViewerSettings } from './watchSettings';

/** 自分として保存・注目選手の ID (2026-11-30): 古い保存データ・壊れた値でも閲覧は続けられる。 */

const ref = { league: 'lg_l3hI_3397', season: 't_ABvC_5234', oid: 'o1', team: 'tp1' };

describe('自分として保存 (me)', () => {
  it('公開 ID の形だけを受け付け、壊れた値は無かったことにする', () => {
    expect(parseSelf({ ...ref, name: ' 山田 ', teamName: 'A', leagueTitle: 'ATDO', seasonTitle: '3rd' })).toEqual({ ...ref, name: '山田', teamName: 'A', leagueTitle: 'ATDO', seasonTitle: '3rd' });
    expect(parseSelf({ ...ref, name: '' })).toBeUndefined();
    expect(parseSelf({ ...ref, oid: '<script>', name: 'x' })).toBeUndefined();
    expect(parseSelf({ ...ref, season: 'nope', name: 'x' })).toBeUndefined();
    expect(parseSelf('junk')).toBeUndefined();
    expect(parseViewerSettings({ me: { broken: true }, watch: 1, followed: 'x' })).toEqual({});
  });
});

describe('注目選手の照合 (followed)', () => {
  it('古い保存データ (名前だけ) はそのまま読める。ID 付きの登録は ID ごと保つ', () => {
    expect(parseFollowed([{ name: 'A1', team: 'Arrows' }])).toEqual([{ name: 'A1', team: 'Arrows' }]);
    expect(parseFollowed([{ name: 'A1', team: null, ref }])).toEqual([{ name: 'A1', team: null, ref }]);
    expect(parseFollowed([{ name: 'A1', team: null, ref: { ...ref, oid: 'bad id' } }])).toEqual([{ name: 'A1', team: null }]);
  });

  it('ID が一致すれば注目中、ID か所属が違えば別人かもしれない (自動では置き換えない)', () => {
    expect(followStateOf([{ name: 'A1', team: 'Arrows', ref }], 'A1', ref, 'Arrows').state).toBe('following');
    expect(followStateOf([{ name: 'A1', team: 'Arrows', ref }], 'A1', { ...ref, oid: 'o2' }, 'Arrows').state).toBe('ambiguous');
    // 古い登録 (ID なし): 所属が同じか不明なら同じ人として読む。
    expect(followStateOf([{ name: 'A1', team: 'Arrows' }], 'A1', ref, 'Arrows').state).toBe('following');
    expect(followStateOf([{ name: 'A1', team: null }], 'A1', ref, 'Arrows').state).toBe('following');
    expect(followStateOf([{ name: 'A1', team: 'Bulls' }], 'A1', ref, 'Arrows').state).toBe('ambiguous');
    expect(followStateOf([], 'A1', ref, 'Arrows').state).toBe('none');
  });
});

describe('分析の閲覧対象・比較条件 (analytics / analyticsCompare)', () => {
  it('チームはシーズンと組でだけ保つ。形の違う値は捨てる', async () => {
    const { parseAnalyticsTarget } = await import('./watchSettings');
    expect(parseAnalyticsTarget({ leagueId: 'lg_l3hI_3397', leagueTitle: 'ATDO', tournamentId: 't_ABvC_5234', teamId: 'tp1', teamName: 'A' })).toEqual({ leagueId: 'lg_l3hI_3397', leagueTitle: 'ATDO', tournamentId: 't_ABvC_5234', teamId: 'tp1', teamName: 'A' });
    expect(parseAnalyticsTarget({ leagueId: 'lg_l3hI_3397', leagueTitle: 'ATDO', teamId: 'tp1' })).toEqual({ leagueId: 'lg_l3hI_3397', leagueTitle: 'ATDO' });
    expect(parseAnalyticsTarget({ leagueId: 'bad' })).toBeUndefined();
  });

  it('リーグごとに 1 件。期間・種別・範囲は既知の値だけ、比較は 3 人まで', async () => {
    const { parseSavedCompares } = await import('./watchSettings');
    const base = { leagueId: 'lg_l3hI_3397', tournamentId: 't_ABvC_5234', mode: 'last3', mainScope: 'singles', othersPart: 'trios', scopeKind: 'division', selected: 'p:1', compare: [{ key: 'p:2', name: 'B' }, { key: 'p:3' }, { key: 'p:4', name: 'D' }, { key: 'p:5', name: 'E' }], savedAt: 5 };
    const [saved] = parseSavedCompares([base, { ...base, mode: 'current' }]);
    expect(saved.compare).toHaveLength(3);
    expect(saved.compare[1]).toEqual({ key: 'p:3', name: '' });
    expect(parseSavedCompares([base, { ...base, mode: 'current' }])).toHaveLength(1);
    // チームが違えば別の条件として両方残す。
    expect(parseSavedCompares([{ ...base, teamId: 'tp1' }, { ...base, teamId: 'tp2' }])).toHaveLength(2);
    expect(parseSavedCompares([{ ...base, mode: 'forever' }])).toEqual([]);
    expect(parseSavedCompares([{ ...base, othersPart: 'nope' }])[0].othersPart).toBe('others');
  });
});

describe('注目の照合: ID 付きの登録 (Codex 監査 1 回目)', () => {
  it('同じシーズンでは oid で照合し、同じ名前の別人を注目にしない。別のシーズン・ID のない行は名前で', async () => {
    const { followedNamesIn } = await import('./followedNow');
    const { parseGameRows } = await import('./parse');
    const { gameRow, list, side, TDID } = await import('./testFixtures');
    const names = new Set(['A1']);
    const refs = new Map([['A1', { league: 'lg_l3hI_3397', season: TDID, oid: 'a1', team: 'AAAA' }]]);
    const [own, twin] = parseGameRows(
      list([
        gameRow('c001', 'AAAA', 'BBBB', 'sg01', [side('AAAA', [['a1', 'A1']], 2, 1002, 45), side('BBBB', [['b1', 'B1']], 0, 700, 42)], { mid: 'own' }),
        gameRow('c002', 'CCCC', 'DDDD', 'sg01', [side('CCCC', [['x1', 'A1']], 2, 1002, 45), side('DDDD', [['d1', 'D1']], 0, 700, 42)], { mid: 'twin' }),
      ]),
    ).games;
    expect(followedNamesIn(own, names, refs)).toEqual(['A1']);
    expect(followedNamesIn(twin, names, refs)).toEqual([]);
    // 古い登録 (ID なし) は今まで通り名前で。
    expect(followedNamesIn(twin, names)).toEqual(['A1']);
  });
});

describe('注目の照合: 同じシーズンの ID は名前の表記より優先 (Codex 監査 2 回目)', () => {
  it('改名・表記ゆれでも、同じシーズンで ID が一致すれば注目', async () => {
    const { isFollowedMember } = await import('./followedNow');
    const refs = new Map([['A1', { league: 'lg_l3hI_3397', season: 't_ABvC_5234', oid: 'o1', team: null }]]);
    expect(isFollowedMember('A-1', 'o1', 't_ABvC_5234', new Set(['A1']), refs)).toBe(true);
    expect(isFollowedMember('A-1', 'o1', 't_other_1', new Set(['A1']), refs)).toBe(false);
  });
});

describe('pickSavedCompare: チーム ID の一致を同名より優先 (2026-11-30 の独立検証)', () => {
  it('別シーズンの同名チームの保存が先にあっても、選択中のチーム ID の保存を使う。名前だけの一致は候補', async () => {
    const { pickSavedCompare } = await import('./watchSettings');
    const otherSeason: SavedCompare = { leagueId: 'lg_l3hI_3397', othersPart: 'others', selected: null, compare: [], tournamentId: 't_ABvC_1111', mode: 'last3', mainScope: 'singles', scopeKind: 'league', teamId: 'OLD1', teamName: 'kalavinka', savedAt: 1 };
    const current: SavedCompare = { leagueId: 'lg_l3hI_3397', othersPart: 'others', tournamentId: 't_ABvC_5234', mode: 'specified', mainScope: 'all01', scopeKind: 'team', teamId: 'GpiQ', teamName: 'kalavinka', selected: 'p:1', compare: [{ key: 'p:2', name: 'B' }], savedAt: 2 };
    expect(pickSavedCompare([otherSeason, current], 'lg_l3hI_3397', 'GpiQ', 'kalavinka')).toEqual({ saved: current, candidate: null });
    expect(pickSavedCompare([otherSeason], 'lg_l3hI_3397', 'GpiQ', 'kalavinka')).toEqual({ saved: null, candidate: otherSeason });
    expect(pickSavedCompare([current], 'lg_other_1', 'GpiQ', 'kalavinka')).toEqual({ saved: null, candidate: null });
  });
});
