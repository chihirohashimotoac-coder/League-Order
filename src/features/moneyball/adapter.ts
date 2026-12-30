import { n01Avg3 } from '../analytics/n01Figures';
import type { PlayerStatsRow } from '../analytics/types';
import { latestRows, slotKey } from '../matches/cards';
import { parseLeagueTmid, slotOf } from '../matches/parse';
import type { GameRow, GameSide, SeasonDocument } from '../matches/parse';
import { validateMatch } from './normalize';
import type { MoneyballMatchInput, MoneyballTeamInput, PlayerBaseStats } from './types';

const teamOf = (side: GameSide): MoneyballTeamInput => ({
  teamId: side.teamId,
  players: side.members.map((m) => ({ playerId: m.oid, name: m.name })),
  legs: side.legsWon,
});

/** 公式結果 (`SeasonDocument.results`) と同じカードのキー。 */
export function cardKey(tmid: string | null, tournamentId: string): string | null {
  const parts = parseLeagueTmid(tmid, tournamentId);
  return parts && `${parts.divisionIndex}_${parts.lsid}`;
}

/** 観戦画面が読んだ試合一覧 (`MatchesApi.seasonGames`) → 指標の入力。`oid` はシーズン内のメンバー ID。 */
export function toMatchInputs(season: SeasonDocument, games: readonly GameRow[]): MoneyballMatchInput[] {
  return games.map((game) => {
    const division = parseLeagueTmid(game.tmid, season.tournamentId)?.divisionIndex ?? null;
    return {
      matchId: game.mid,
      startTimeMs: game.startTime === null ? null : game.startTime * 1000,
      finished: game.finished,
      division,
      card: cardKey(game.tmid, season.tournamentId),
      expectedTeamSize: slotOf(season, game.schid, division)?.numPart ?? null,
      teamA: teamOf(game.sides[0]),
      teamB: teamOf(game.sides[1]),
    };
  });
}

/**
 * 指標に使う行: 枠ごとに (`slotKey`)、その集計で使える行の中の最新。使える行がない枠は、ただの最新。
 * 使えない行 (未終了・片側空など) は、有効な行の置き換えとはみなさない (応答の欠けかもしれない)。
 * `isUsable`: その集計だけの条件 (通算は全員の `oid` も要る)。終了・人数・勝敗 (`validateMatch`) は共通。
 * `passed`: 使えないので飛ばした、選んだ行より新しい行。`replaced`: 使える行に置き換えられた行。
 */
export function countableRows(season: SeasonDocument, games: readonly GameRow[], isUsable: (match: MoneyballMatchInput) => boolean = () => true): { rows: GameRow[]; passed: GameRow[]; replaced: GameRow[] } {
  const usable = new Set(games.filter((game) => toMatchInputs(season, [game]).every((match) => validateMatch(match) === null && isUsable(match))));
  const rows = latestRows(season, games, (game) => !usable.has(game));
  const kept = new Set(rows);
  const chosen = new Map(rows.map((game) => [slotKey(season, game), game]));
  // 選ばれなかった行には、必ず同じ枠の選ばれた行がある。使える行がない枠では、何も置き換わっていない。
  const others = games.filter((game) => !kept.has(game) && usable.has(chosen.get(slotKey(season, game))!));
  const newer = (game: GameRow): boolean => !usable.has(game) && (game.startTime ?? 0) >= (chosen.get(slotKey(season, game))!.startTime ?? 0);
  return { rows, passed: others.filter(newer), replaced: others.filter((game) => !newer(game)) };
}

/** 基準値はスタッツ画面の 3DA (主催者が手入力した平均も含む)。`opid` は「助っ人」などの仮の値を別人が共有するので、識別に使わない。 */
export function toBaseStats(rows: readonly PlayerStatsRow[]): PlayerBaseStats[] {
  return rows.map((row) => ({
    playerId: row.oid,
    name: row.name ?? '',
    compositeStatsValue: n01Avg3(row.line),
  }));
}
