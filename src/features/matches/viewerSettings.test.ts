import { describe, expect, it } from 'vitest';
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
