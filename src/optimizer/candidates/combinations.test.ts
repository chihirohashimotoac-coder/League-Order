import { describe, expect, it } from 'vitest';
import { games, orderInput, pair, player } from '../../test/factories';
import { generateOrder } from '../generateOrder';
import { prepare } from '../prepare';
import { buildAllCandidates, hasForbiddenPair } from './combinations';
import type { OrderInput } from '../../domain/types';

/** 18 名から 5 名を選ぶ組 (8,568 通り) は全列挙の上限を超え、間引いて作られる。 */
const ROSTER = Array.from({ length: 18 }, (_, i) =>
  player({ id: `p${String(i + 1).padStart(2, '0')}`, name: `選手${i + 1}`, rating: 18 - i }),
);
const TEAM_GAME = games([{ id: 'g1', name: 'Team 501', kinds: ['G501'], playerCount: 5 }]);
const lock = (slotIndex: number, playerId: string): OrderInput['locks'][number] => ({ gameId: 'g1', slotIndex, playerId });

describe('間引いて作る候補と禁止ペア', () => {
  it('ロックした選手と組めない選手を含む組は、採点の対象に入らない', () => {
    const input = orderInput(ROSTER, TEAM_GAME, { locks: [lock(0, 'p18')], pairs: [pair('p18', 'p01', 'FORBIDDEN'), pair('p18', 'p02', 'FORBIDDEN')] });
    const ctx = prepare(input);
    const [entry] = buildAllCandidates(ctx);

    expect(entry.complete).toBe(false);
    expect(entry.combos.length).toBeGreaterThan(0);
    expect(entry.combos.filter((combo) => hasForbiddenPair(ctx, combo.members))).toEqual([]);

    const result = generateOrder(input, { candidateCount: 1 });
    expect(result.ok).toBe(true);
    expect(result.candidates[0].assignments[0].playerIds).toContain('p18');
    expect(result.candidates[0].assignments[0].playerIds).not.toContain('p01');
  });

  it('ロックした選手どうしが禁止ペアなら、探索の失敗ではなくロックの矛盾として知らせる', () => {
    const input = orderInput(ROSTER, TEAM_GAME, { locks: [lock(0, 'p17'), lock(1, 'p18')], pairs: [pair('p17', 'p18', 'FORBIDDEN')] });
    const result = generateOrder(input, { candidateCount: 1 });

    expect(result.ok).toBe(false);
    expect(result.diagnostics.map((d) => d.code)).toEqual(['LOCK_CONFLICT']);
    expect(result.diagnostics[0].message).toContain('選手17');
    expect(result.diagnostics[0].message).toContain('選手18');
    expect(result.diagnostics[0].playerIds).toEqual(['p17', 'p18']);
    expect(result.diagnostics[0].suggestions.map((s) => s.kind)).toEqual(['removeLock', 'relaxForbiddenPair']);
  });

  it('間引いた範囲で見つからなかったときは、組が存在しないと言い切らない', () => {
    // 上位の選手ほど互いに組めない。残りの組み合わせは全列挙していない。
    const pairs = ROSTER.flatMap((a, i) => ROSTER.slice(i + 1).map((b) => pair(a.id, b.id, 'FORBIDDEN')));
    const result = generateOrder(orderInput(ROSTER, TEAM_GAME, { pairs }), { candidateCount: 1 });

    expect(result.ok).toBe(false);
    expect(result.diagnostics.map((d) => d.code)).toEqual(['SEARCH_EXHAUSTED']);
    expect(result.diagnostics[0].message).toContain('すべての組は調べていません');
  });
});
