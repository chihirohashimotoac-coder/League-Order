import { describe, expect, it } from 'vitest';
import { checkCards } from '../moneyball/completeness';
import { buildCards, latestRows } from './cards';
import { parseFixtures, parseGameRows, parseSeasonDocument } from './parse';
import { TDID, fixtures, gameRow, list, side, tournamentDoc } from './testFixtures';

const season = parseSeasonDocument(tournamentDoc({ '0_c001': { AAAA: { BBBB: { r: 0 } }, BBBB: { AAAA: { r: 1 } } } }), TDID);
const single = (mid: string, start: number, legs: [number, number], schid = 'sg01', lsid = 'c001'): unknown =>
  gameRow(lsid, 'AAAA', 'BBBB', schid, [side('AAAA', [['a1', 'A1']], legs[0], 500, 30), side('BBBB', [['b1', 'B1']], legs[1], 500, 30)], { mid, start });
const rowsOf = (...rows: unknown[]) => parseGameRows(list(rows)).games;

describe('同じカード・同じ枠の行 (再試合)', () => {
  const games = rowsOf(single('again', 200, [0, 2]), single('first', 100, [2, 0]), single('other', 150, [2, 0], 'sg02'));

  it('一覧の並びに関係なく、開始の新しい行だけを選ぶ。別の枠は残す', () => {
    expect(latestRows(season, games).map((game) => game.mid)).toEqual(['again', 'other']);
  });

  it('カードの集計と、公式結果との突き合わせも、同じ行を選ぶ', () => {
    const [card] = buildCards(season, parseFixtures(fixtures()), games);
    expect(card.games.map((entry) => entry.game?.mid ?? null)).toEqual([null, null, null, 'again', 'other']);
    expect(checkCards({ season, games: games.slice(0, 2), unreadableGames: 0, unsureGames: false })).toMatchObject({ gap: false, settled: ['0_c001'] });
  });

  it('枠やカードの分からない行は、どれが再試合か言えないので、すべて残す', () => {
    const noSlot = rowsOf({ ...(single('x', 100, [2, 0]) as object), schid: undefined }, { ...(single('y', 200, [2, 0]) as object), schid: undefined });
    expect(latestRows(season, noSlot)).toHaveLength(2);
    const noCard = rowsOf({ ...(single('x', 100, [2, 0]) as object), tmid: 'broken' }, { ...(single('y', 200, [2, 0]) as object), tmid: 'broken' });
    expect(latestRows(season, noCard)).toHaveLength(2);
  });
});
