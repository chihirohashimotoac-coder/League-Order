import { pprFromStats } from '../../domain/n01/effectivePpr';
import type { PlayerStatsRow } from '../analytics/types';
import { parseLeagueTmid, slotOf } from '../matches/parse';
import type { GameRow, GameSide, SeasonDocument } from '../matches/parse';
import type { MoneyballMatchInput, MoneyballTeamInput, PlayerBaseStats } from './types';

const teamOf = (side: GameSide): MoneyballTeamInput => ({
  teamId: side.teamId,
  players: side.members.map((m) => ({ playerId: m.oid, name: m.name })),
  legs: side.legsWon,
});

/** 観戦画面が読んだ試合一覧 (`MatchesApi.seasonGames`) → 指標の入力。`oid` はシーズン内のメンバー ID。 */
export function toMatchInputs(season: SeasonDocument, games: readonly GameRow[]): MoneyballMatchInput[] {
  return games.map((game) => {
    const division = parseLeagueTmid(game.tmid, season.tournamentId)?.divisionIndex ?? null;
    return {
      matchId: game.mid,
      startTimeMs: game.startTime === null ? null : game.startTime * 1000,
      finished: game.finished,
      division,
      expectedTeamSize: slotOf(season, game.schid, division)?.numPart ?? null,
      teamA: teamOf(game.sides[0]),
      teamB: teamOf(game.sides[1]),
    };
  });
}

/** 基準値は既存の 3DA (PPR)。`opid` は「助っ人」などの仮の値を別人が共有するので、識別に使わない。 */
export function toBaseStats(rows: readonly PlayerStatsRow[]): PlayerBaseStats[] {
  return rows.map((row) => ({
    playerId: row.oid,
    name: row.name ?? '',
    compositeStatsValue: row.line.score !== null && row.line.darts !== null ? pprFromStats(row.line.score, row.line.darts) : null,
  }));
}
