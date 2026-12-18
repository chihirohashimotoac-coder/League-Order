import { describe, expect, it } from 'vitest';
import { defaultSeasonId, isBeforeStart, seasonNote } from './seasonResolver';

const NOW = Date.parse('2026-12-17T00:00:00Z');
const s = (tournamentId: string, status: number | null, startedAt: number | null, createdAt: number | null, listIndex = 0) => ({ tournamentId, title: tournamentId, status, startedAt, createdAt, listIndex });

describe('season notes (公式ポータルの表記)', () => {
  it('開催中・作成中・受付中・準備中を示し、終了には付けない', () => {
    expect(seasonNote(s('a', 30, null, 1), NOW)).toBe('開催中');
    expect(seasonNote(s('a', 25, null, 1), NOW)).toBe('リーグ表作成中');
    expect(seasonNote(s('a', 20, null, 1), NOW)).toBe('受付中');
    expect(seasonNote(s('a', 10, null, 1), NOW)).toBe('準備中');
    expect(seasonNote(s('a', 40, NOW - 1, 1), NOW)).toBeNull();
    expect(seasonNote(s('a', null, null, 1), NOW)).toBeNull();
  });

  it('公式に公開された先の開催日だけを開催予定として出す (作成日時は出さない)', () => {
    const ahead = Date.parse('2027-01-09T03:00:00Z');
    expect(seasonNote(s('a', 20, ahead, NOW - 10), NOW)).toMatch(/^受付中・開催予定 1\/9$/u);
    expect(seasonNote(s('a', 25, NOW - 1000, NOW - 10), NOW)).toBe('リーグ表作成中');
    expect(seasonNote(s('a', 25, null, NOW + 10_000), NOW)).toBe('リーグ表作成中');
  });

  it('開催前の判定と既定のシーズン (開催中 → 最新の終了 → 一覧の最新)', () => {
    expect([10, 20, 25, 30, 40, null].map(isBeforeStart)).toEqual([true, true, true, false, false, false]);
    expect(defaultSeasonId([s('new', 25, null, 30), s('done', 40, null, 20), s('old', 40, null, 10)])).toBe('done');
    expect(defaultSeasonId([s('new', 25, null, 30), s('live', 30, null, 20)])).toBe('live');
    expect(defaultSeasonId([s('only', 20, null, 30)])).toBe('only');
    expect(defaultSeasonId([])).toBeNull();
  });
});
