import { useEffect, useState } from 'react';
import { describeN01Error } from '../../integrations/n01/client';
import { gameWinner } from '../matches/cards';
import type { GameRow } from '../matches/parse';
import type { MatchesApi } from '../matches/api';
import { seasonGamesGap } from '../matches/ui/useMatchContext';
import type { SeasonData } from '../matches/ui/useMatchContext';
import { cardKey, toBaseStats, toMatchInputs } from './adapter';
import { loadSnapshot, saveSnapshot } from './cache';
import type { MoneyballSnapshot } from './cache';
import { computeMoneyball } from './eloEngine';
import type { MoneyballLeagueResult } from './types';

export interface MoneyballView {
  result: MoneyballLeagueResult | null;
  teams: ReadonlyMap<string, string>;
  /** ディビジョン名 (添字は選手の `division`)。 */
  divisions: readonly string[];
  /** 保存した結果を表示している (今の n01 の内容とは限らない)。 */
  isStale: boolean;
  savedAt: number | null;
  /** 保存した結果のシーズン名。 */
  title: string | null;
  loading: boolean;
  /** 読めなかった理由や、表示に欠けがあること。 */
  notice: string | null;
  /** ランキング一覧で `notice` の代わりに出すもの (画面の再試行欄と重なる理由を除く)。 */
  listNotice?: string | null;
}

interface Live {
  key: string;
  result: MoneyballLeagueResult;
  /** 3DA を読めなかった: 保存済みがあればそちらを優先する。 */
  withoutStats: string | null;
}

const NO_TEAMS: ReadonlyMap<string, string> = new Map();
const PARTIAL = '試合一覧に欠けがある可能性があります。';

/**
 * 公式結果・`endSchedule` とゲーム行の突き合わせ (同じ枠は新しい行だけ。`buildCards` と同じ)。
 * `gap`: 終了したカードに未終了のゲームがある (`endMatch` の欠けなど)、または終了したゲームが公式結果の
 * 勝ち数の合計より少ない (行の欠け。不戦・手入力の結果でも当たる)。
 * `settled`: 勝敗の付いた行の数が公式結果の合計と一致するカード。
 */
function checkCards({ season, games }: SeasonData): { gap: boolean; settled: string[] } {
  const latest = new Map(games.map((game) => [`${cardKey(game.tmid, season.tournamentId)}|${game.schid ?? game.mid}`, game]));
  const cards = new Map<string | null, GameRow[]>();
  for (const game of latest.values()) {
    const card = cardKey(game.tmid, season.tournamentId);
    cards.set(card, [...(cards.get(card) ?? []), game]);
  }
  const official = [...season.results].map(([card, sides]) => ({ card, rows: cards.get(card) ?? [], total: [...sides.values()].reduce((sum, side) => sum + side.r, 0) }));
  const gap =
    [...cards].some(([card, rows]) => (season.results.has(card ?? '') || rows.some((game) => game.cardFinished)) && rows.some((game) => !game.finished)) ||
    official.some(({ rows, total }) => rows.filter((game) => game.finished).length < total);
  return { gap, settled: official.filter(({ rows, total }) => rows.filter((game) => gameWinner(game) !== null).length === total).map(({ card }) => card) };
}

const incomplete = (season: SeasonData): boolean => !!season.unsureGames || season.unreadableGames > 0 || checkCards(season).gap;

export function useMoneyball({
  enabled,
  leagueId,
  tournamentId,
  data,
  failure,
  api,
}: {
  enabled: boolean;
  leagueId: string | null;
  tournamentId: string | null;
  data: SeasonData | null;
  /** シーズン一覧・シーズン本体を読めなかった理由。 */
  failure: string | null;
  api: MatchesApi;
}): MoneyballView {
  const key = `${leagueId}|${tournamentId}`;
  const [cached, setCached] = useState<{ key: string; snapshot: MoneyballSnapshot | null }>({ key: '', snapshot: null });
  const [live, setLive] = useState<Live | null>(null);
  // 保存のたびに読み直す: 同じ画面での更新に失敗しても、いま保存した結果が残る。
  const [saves, setSaves] = useState(0);
  const season = data && data.season.tournamentId === tournamentId ? data : null;
  const gap = season ? seasonGamesGap(season) : null;

  useEffect(() => {
    if (!enabled || !leagueId) return;
    let alive = true;
    void loadSnapshot(leagueId, tournamentId).then((snapshot) => alive && setCached({ key, snapshot }));
    return () => {
      alive = false;
    };
    // 試合一覧 (`gap`) や 3DA の取得に失敗したときも読み直す: 別のタブが保存しているかもしれない。
  }, [enabled, leagueId, tournamentId, key, saves, failure, gap, live?.withoutStats]);

  useEffect(() => {
    setLive(null);
    if (!enabled || !leagueId || !tournamentId || !season || gap) return;
    let alive = true;
    const matches = toMatchInputs(season.season, season.games);
    const teams = [...season.season.teams.entries()];
    api.playerStats(tournamentId).then(
      (rows) => {
        if (!alive) return;
        const players = toBaseStats(rows);
        const result = computeMoneyball(matches, players);
        // 成功の応答でも 3DA が 1 件もなければ、取得の失敗と同じ扱い (保存済みを優先し、保存しない)。
        if (result.players.length > 0 && !players.some((p) => p.compositeStatsValue !== null)) {
          setLive({ key, result, withoutStats: '応答に 3DA がありません' });
          return;
        }
        setLive({ key, result, withoutStats: null });
        // 組み合わせた応答のうち最も古い取得時刻。時刻の分からない一覧は、いちばん古い扱い。
        const savedAt = Math.min(season.gamesReadAt ?? 0, api.documentsReadAt(tournamentId));
        // 読めない行、ゲームのない一覧、終了ゲームの項目欠けがある結果は、欠けがありうる。
        const partial = incomplete(season) || matches.length === 0 || Object.keys(result.skipped).some((reason) => reason !== 'unfinished');
        // 見送られた (別のタブのほうが新しい) ときも読み直す。
        void saveSnapshot({ leagueId, tournamentId, savedAt, title: season.season.title, teams, divisions: season.season.divisions.map((d) => d.title), players, result, partial, settled: checkCards(season).settled }, matches).then(() => setSaves((n) => n + 1));
      },
      (error: unknown) => alive && setLive({ key, result: computeMoneyball(matches, []), withoutStats: describeN01Error(error) }),
    );
    return () => {
      alive = false;
    };
  }, [enabled, leagueId, tournamentId, key, season, gap, api]);

  const snapshot = cached.key === key ? cached.snapshot : null;
  const current = live?.key === key ? live : null;
  const problem = failure ?? (season && !season.pending ? gap : null) ?? current?.withoutStats ?? null;

  if (current && !(current.withoutStats && snapshot)) {
    const notices = [
      current.withoutStats ? `3DA を取得できないため、勝負強さは表示できません (${current.withoutStats})。` : null,
      season && incomplete(season) ? `${PARTIAL}欠けのない保存済みの結果は上書きしません。` : null,
    ].filter(Boolean);
    return { result: current.result, teams: season?.season.teams ?? NO_TEAMS, divisions: season?.season.divisions.map((d) => d.title) ?? [], isStale: false, savedAt: null, title: null, loading: false, notice: notices.join(' ') || null };
  }
  const partial = snapshot?.partial ? PARTIAL : null;
  return {
    result: snapshot?.result ?? null,
    teams: snapshot ? new Map(snapshot.teams) : NO_TEAMS,
    divisions: snapshot?.divisions ?? [],
    isStale: !!snapshot,
    savedAt: snapshot?.savedAt ?? null,
    title: snapshot?.title ?? null,
    loading: !problem && !(season && !season.pending && gap),
    notice: [problem, partial].filter(Boolean).join(' ') || null,
    // `failure` は一覧の上の再試行欄にも出る。選手カードはその欄を隠すので `notice` に残す。
    ...(snapshot && failure ? { listNotice: partial } : {}),
  };
}
