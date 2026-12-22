import type { MoneyballMatchInput } from '../types';

let sequence = 0;

/** `play(['a'], ['b'], 2, 0)`: 1 ゲーム。開始時刻は呼んだ順 (指定もできる)。 */
export function play(a: string[], b: string[], legsA: number, legsB: number, over: Partial<MoneyballMatchInput> = {}): MoneyballMatchInput {
  sequence += 1;
  const team = (teamId: string, ids: string[], legs: number) => ({ teamId, legs, players: ids.map((id) => ({ playerId: id, name: id.toUpperCase() })) });
  return {
    matchId: `m${String(sequence).padStart(4, '0')}`,
    startTimeMs: 1_800_000_000_000 + sequence * 1000,
    finished: true,
    division: 0,
    card: '0_c1',
    expectedTeamSize: a.length,
    teamA: team('AAAA', a, legsA),
    teamB: team('BBBB', b, legsB),
    ...over,
  };
}
