import { gameWinner } from '../matches/cards';
import type { GameRow, SeasonDocument } from '../matches/parse';
import type { SeasonData } from '../matches/ui/useMatchContext';
import { cardKey } from './adapter';

export const PARTIAL = '試合一覧に欠けがある可能性があります。';

/** 試合一覧の欠けを調べるのに要るもの (`SeasonData` の一部)。 */
export interface SeasonGames extends Pick<SeasonData, 'unsureGames' | 'unreadableGames'> {
  season: SeasonDocument;
  games: GameRow[];
}

/**
 * 公式結果・`endSchedule` とゲーム行の突き合わせ (同じ枠は新しい行だけ。`buildCards` と同じ)。
 * `gap`: 終了したカードに未終了のゲームがある (`endMatch` の欠けなど)、または終了したゲームが公式結果の
 * 勝ち数の合計より少ない (行の欠け。不戦・手入力の結果でも当たる)。
 * `missing`: そのうち、行が公式結果より少ないカードの数。
 * `settled`: 勝敗の付いた行の数が公式結果の合計と一致するカード。
 */
export function checkCards({ season, games }: SeasonGames): { gap: boolean; missing: number; settled: string[] } {
  const latest = new Map(games.map((game) => [`${cardKey(game.tmid, season.tournamentId)}|${game.schid ?? game.mid}`, game]));
  const cards = new Map<string | null, GameRow[]>();
  for (const game of latest.values()) {
    const card = cardKey(game.tmid, season.tournamentId);
    cards.set(card, [...(cards.get(card) ?? []), game]);
  }
  const official = [...season.results].map(([card, sides]) => ({ card, rows: cards.get(card) ?? [], total: [...sides.values()].reduce((sum, side) => sum + side.r, 0) }));
  const missing = official.filter(({ rows, total }) => rows.filter((game) => game.finished).length < total).length;
  const gap =
    [...cards].some(([card, rows]) => (season.results.has(card ?? '') || rows.some((game) => game.cardFinished)) && rows.some((game) => !game.finished)) ||
    missing > 0;
  return { gap, missing, settled: official.filter(({ rows, total }) => rows.filter((game) => gameWinner(game) !== null).length === total).map(({ card }) => card) };
}

/** チーム戦のゲームが実際に行われた: 終了したゲームに、メンバー ID (`oid`) 付きの出場順がある (個人戦の `order` は空)。 */
export const hasTeamGame = ({ season, games }: Pick<SeasonGames, 'season' | 'games'>): boolean =>
  games.some((game) => game.finished && cardKey(game.tmid, season.tournamentId) !== null && game.sides.some((side) => side.members.some((member) => !!member.oid)));

export const incomplete = (season: SeasonGames): boolean => !!season.unsureGames || season.unreadableGames > 0 || checkCards(season).gap;

/**
 * 通算に使うゲーム行: 同じカードの同じ枠 (`schid`) に複数あれば、開始時刻の新しい行だけ (`buildCards` と同じ。
 * 再試合が古い行を置き換える)。枠のない行 (`schid` なし) はそのまま。
 */
export function latestRows(season: SeasonDocument, games: readonly GameRow[]): GameRow[] {
  const newest = new Map<string, GameRow>();
  for (const game of [...games].sort((a, b) => (a.startTime ?? 0) - (b.startTime ?? 0))) {
    if (game.schid) newest.set(`${cardKey(game.tmid, season.tournamentId)}|${game.schid}`, game);
  }
  return games.filter((game) => !game.schid || newest.get(`${cardKey(game.tmid, season.tournamentId)}|${game.schid}`) === game);
}
