import { useEffect, useRef, useState } from 'react';
import { describeN01Error } from '../../integrations/n01/client';
import { parseLeagueTmid } from '../matches/parse';
import type { GameRow } from '../matches/parse';
import type { MatchesApi } from '../matches/api';
import { seasonGamesGap } from '../matches/ui/useMatchContext';
import type { SeasonData } from '../matches/ui/useMatchContext';
import { toBaseStats, toMatchInputs } from './adapter';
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
 * 終了したカード (公式結果か `endSchedule`) に未終了のゲームがある (`endMatch` の欠けなど)。
 * 同じ枠をやり直したときは、新しい行だけを見る (`buildCards` と同じ)。
 */
function unfinishedInClosedCard({ season, games }: SeasonData): boolean {
  const cardOf = (game: GameRow): string | null => {
    const parts = parseLeagueTmid(game.tmid, season.tournamentId);
    return parts && `${parts.divisionIndex}_${parts.lsid}`;
  };
  const closed = new Set([...season.results.keys(), ...games.filter((game) => game.cardFinished).map(cardOf)]);
  const latest = new Map(games.map((game) => [`${cardOf(game)}|${game.schid ?? game.mid}`, game]));
  return [...latest.values()].some((game) => !game.finished && closed.has(cardOf(game)));
}

const incomplete = (season: SeasonData): boolean => !!season.unsureGames || season.unreadableGames > 0 || unfinishedInClosedCard(season);

export function useMoneyball({
  enabled,
  leagueId,
  tournamentId,
  data,
  fetchedAt,
  failure,
  api,
}: {
  enabled: boolean;
  leagueId: string | null;
  tournamentId: string | null;
  data: SeasonData | null;
  /** `data` を n01 から取得した時刻。 */
  fetchedAt: number;
  /** シーズン一覧・シーズン本体を読めなかった理由。 */
  failure: string | null;
  api: MatchesApi;
}): MoneyballView {
  const key = `${leagueId}|${tournamentId}`;
  const [cached, setCached] = useState<{ key: string; snapshot: MoneyballSnapshot | null }>({ key: '', snapshot: null });
  const [live, setLive] = useState<Live | null>(null);
  // 保存のたびに読み直す: 同じ画面での更新に失敗しても、いま保存した結果が残る。
  const [saves, setSaves] = useState(0);
  // `api` は読んだ応答を使い回すので、シーズンを開き直しても中身は最初に読んだときのまま。
  // Elo+ を出していないときの読み取りも、最初の時刻を覚える。
  const readAt = useRef(new WeakMap<MatchesApi, Map<string, number>>());
  const season = data && data.season.tournamentId === tournamentId ? data : null;
  const gap = season ? seasonGamesGap(season) : null;

  useEffect(() => {
    if (!season?.games.length) return;
    const id = season.season.tournamentId;
    const times = readAt.current.get(api) ?? new Map<string, number>();
    readAt.current.set(api, times);
    if (!times.has(id)) times.set(id, fetchedAt);
  }, [api, season, fetchedAt]);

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
        setLive({ key, result, withoutStats: null });
        const savedAt = readAt.current.get(api)?.get(tournamentId) ?? fetchedAt;
        // 読めない行、ゲームのない一覧、終了ゲームの項目欠けがある結果は、欠けがありうる。
        const partial = incomplete(season) || matches.length === 0 || Object.keys(result.skipped).some((reason) => reason !== 'unfinished');
        // 見送られた (別のタブのほうが新しい) ときも読み直す。
        void saveSnapshot({ leagueId, tournamentId, savedAt, title: season.season.title, teams, divisions: season.season.divisions.map((d) => d.title), players, result, partial }, matches).then(() => setSaves((n) => n + 1));
      },
      (error: unknown) => alive && setLive({ key, result: computeMoneyball(matches, []), withoutStats: describeN01Error(error) }),
    );
    return () => {
      alive = false;
    };
  }, [enabled, leagueId, tournamentId, key, season, gap, fetchedAt, api]);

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
  return {
    result: snapshot?.result ?? null,
    teams: snapshot ? new Map(snapshot.teams) : NO_TEAMS,
    divisions: snapshot?.divisions ?? [],
    isStale: !!snapshot,
    savedAt: snapshot?.savedAt ?? null,
    title: snapshot?.title ?? null,
    loading: !problem && !(season && !season.pending && gap),
    notice: [problem, snapshot?.partial ? PARTIAL : null].filter(Boolean).join(' ') || null,
  };
}
