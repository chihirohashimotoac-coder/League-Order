import { describe, expect, it } from 'vitest';
import { buildSeed } from '../../storage/seed';
import { finalizedOrder } from '../../test/seasonFixtures';
import { validateHardConstraints } from './validate';

describe('確定の前の検査', () => {
  const seed = buildSeed();
  const { input, solution } = finalizedOrder(seed, 'ord_1', seed.players[0].id);

  it('ゲームのない内容は、制約違反がなくても確定させない', () => {
    expect(validateHardConstraints({ ...input, games: [], locks: [] }, []).map((entry) => entry.code)).toContain('MISSING_GAME');
  });

  it.each([0, -1, 1.5])('必要人数 %s のゲームは確定させない', (playerCount) => {
    const games = input.games.map((game, index) => (index ? game : { ...game, playerCount }));
    expect(validateHardConstraints({ ...input, games }, solution.assignments).map((entry) => entry.message).join()).toContain('必要人数が正しくありません');
  });
});
