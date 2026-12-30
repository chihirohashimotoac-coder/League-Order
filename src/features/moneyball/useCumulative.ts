import { useEffect, useState } from 'react';
import { previousSeasons } from '../../integrations/n01/seasonResolver';
import type { N01TournamentSummary } from '../../integrations/n01/types';
import { describeMatchError } from '../matches/api';
import type { MatchesApi } from '../matches/api';
import { seasonGamesGap } from '../matches/ui/useMatchContext';
import type { SeasonData } from '../matches/ui/useMatchContext';
import { loadCumulative, loadSeasonRecord, pruneLeagues, saveCumulative, saveSeasonRecord } from './cache';
import type { CumulativeSnapshot } from './cache';
import { PARTIAL } from './completeness';
import { CUMULATIVE_SEASONS } from './config';
import { computeCumulative } from './cumulative';
import { buildRecord, loadPastSeasons, orNull } from './cumulativeLoader';
import type { MoneyballLeagueResult } from './types';
import type { MoneyballView } from './useMoneyball';

interface Live {
  key: string;
  result: MoneyballLeagueResult;
  /** 3DA を読めなかった: 保存済みがあればそちらを優先する。 */
  withoutStats: string | null;
  /** 全シーズンで試合一覧と 3DA がそろっている。 */
  complete: boolean;
  /** 探索の上限まで調べても、必要な数のシーズンがそろわなかった。 */
  short: boolean;
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function viewOf(result: MoneyballLeagueResult | null): Pick<MoneyballView, 'result' | 'teams' | 'divisions'> {
  return { result, teams: new Map((result?.players ?? []).map((p) => [p.teamId, p.teamId])), divisions: result?.cumulative?.divisions ?? [] };
}

/**
 * 通算 (直近の最大 4 シーズン) の Elo+。画面で選んだシーズンを最後に、それより前の過去シーズンを足す。
 * 過去シーズンは、終了していて欠けなく読めたものを端末に残し (`final`)、二度目からは n01 に聞かない。
 * 読んでいない過去シーズンは 1 シーズンずつ読む。読めなかったとき・オフラインのときは、保存した通算を表示する。
 */
export function useCumulativeMoneyball({
  enabled,
  leagueId,
  tournamentId,
  data,
  seasons,
  failure,
  api,
}: {
  enabled: boolean;
  leagueId: string | null;
  tournamentId: string | null;
  data: SeasonData | null;
  /** シーズン一覧 (新しい順)。読めていなければ `null`。 */
  seasons: readonly N01TournamentSummary[] | null;
  failure: string | null;
  api: MatchesApi;
}): MoneyballView {
  const key = `${leagueId}|${tournamentId}`;
  const [cached, setCached] = useState<{ key: string; snapshot: CumulativeSnapshot | null }>({ key: '', snapshot: null });
  const [live, setLive] = useState<Live | null>(null);
  const [progress, setProgress] = useState<{ key: string; loaded: number } | null>(null);
  const [error, setError] = useState<{ key: string; message: string } | null>(null);
  const [saves, setSaves] = useState(0);
  const [attempt, setAttempt] = useState(0);
  const season = data && data.season.tournamentId === tournamentId ? data : null;
  const gap = season ? seasonGamesGap(season) : null;

  useEffect(() => {
    if (!enabled || !leagueId) return;
    let alive = true;
    void loadCumulative(leagueId, tournamentId).then((snapshot) => alive && setCached({ key, snapshot }));
    return () => {
      alive = false;
    };
  }, [enabled, leagueId, tournamentId, key, saves, failure, gap, error]);

  useEffect(() => {
    setLive(null);
    setError(null);
    setProgress(null);
    if (!enabled || !leagueId || !tournamentId || !season || gap || !seasons) return;
    let alive = true;
    const controller = new AbortController();
    const run = async (): Promise<void> => {
      const rows = await api.playerStats(tournamentId).catch(orNull);
      if (!alive) return;
      const roster = await api.roster(tournamentId).catch(orNull);
      if (!alive) return;
      const savedAt = Math.min(season.gamesReadAt ?? 0, api.documentsReadAt(tournamentId));
      const latest = buildRecord(leagueId, { season: season.season, games: season.games, unsureGames: season.unsureGames, unreadableGames: season.unreadableGames, listComplete: !season.truncated }, rows, roster, savedAt);
      setProgress({ key, loaded: 1 });
      const past = await loadPastSeasons({
        leagueId,
        // 探索の上限 (`PAST_SEASON_SCAN`) はローダーが一度だけ適用する (ここで切ると、上限に達したことを見落とす)。
        candidates: previousSeasons(seasons, tournamentId, seasons.length),
        want: CUMULATIVE_SEASONS - 1,
        api,
        store: {
          load: (id) => loadSeasonRecord(leagueId, id, tournamentId),
          save: async (record) => {
            await saveSeasonRecord(record);
            // 途中で止まっても上限を守る。取りやめたあとは、次に見るリーグの保存で整理する。
            await pruneLeagues(leagueId, controller.signal);
          },
        },
        wait: sleep,
        now: Date.now,
        onProgress: (loaded) => alive && setProgress({ key, loaded: 1 + loaded }),
        signal: controller.signal,
      });
      if (!past || !alive) return;
      const records = [...past.seasons.map((p) => p.record).reverse(), latest.record];
      const complete = latest.complete && !past.capped && past.seasons.every((p) => p.complete);
      const result = computeCumulative(records);
      setLive({ key, result, withoutStats: rows === null ? '3DA を取得できませんでした' : null, complete, short: past.capped });
      await saveSeasonRecord(latest.record);
      if (complete && alive) {
        await saveCumulative({ leagueId, tournamentId, seasonIds: records.map((r) => r.tournamentId), savedAt: Math.min(savedAt, ...past.seasons.filter((p) => !p.record.final).map((p) => p.record.savedAt)), result });
        setSaves((n) => n + 1);
      }
      await pruneLeagues(leagueId, controller.signal);
    };
    run().catch((e: unknown) => alive && setError({ key, message: describeMatchError(e) }));
    return () => {
      alive = false;
      controller.abort();
    };
  }, [enabled, leagueId, tournamentId, key, season, gap, seasons, api, attempt]);

  const snapshot = cached.key === key ? cached.snapshot : null;
  const current = live?.key === key ? live : null;
  const failed = error?.key === key ? error.message : null;
  // 取得の途中で止まった (429 など) ときも、保存済みの欠けのない結果があればそちらを優先する。
  // 読み込みで目指すシーズン数 (リーグの過去シーズンが少なければ、その数)。
  const want = seasons && tournamentId ? 1 + previousSeasons(seasons, tournamentId, CUMULATIVE_SEASONS - 1).length : CUMULATIVE_SEASONS;
  const short = `直近${want}シーズン分を探し切れませんでした。`;
  const partial = current && !current.complete ? (current.withoutStats ? `3DA を取得できないため、勝負強さは表示できません (${current.withoutStats})。` : current.short ? short : PARTIAL) : null;
  const problem = failure ?? (season && !season.pending ? gap : null) ?? failed ?? partial;
  const again = (): void => {
    api.renewBudget();
    setAttempt((n) => n + 1);
  };
  const retry = failed || partial ? again : undefined;

  if (current && !(partial && snapshot)) {
    const mismatched = current.result.skipped.size_mismatch;
    const notices = [
      mismatched ? `人数の合わないゲーム ${mismatched} 件を除いて集計しています。` : null,
      current.withoutStats ? `3DA を取得できないため、勝負強さは表示できません (${current.withoutStats})。` : null,
      !current.complete ? `${current.short ? short : PARTIAL}欠けのない保存済みの結果は上書きしません。` : null,
    ].filter(Boolean);
    return { ...viewOf(current.result), isStale: false, savedAt: null, title: null, loading: false, notice: notices.join(' ') || null, retry };
  }
  const loaded = progress?.key === key ? progress.loaded : null;
  return {
    ...viewOf(snapshot?.result ?? null),
    isStale: !!snapshot,
    savedAt: snapshot?.savedAt ?? null,
    title: snapshot ? `直近${snapshot.seasonIds.length}シーズン通算` : null,
    loading: !problem && !(season && !season.pending && gap),
    notice: problem,
    progress: !problem && loaded !== null ? `過去シーズン読込中 ${loaded}/${want}...` : null,
    retry,
    // `failure` は一覧の上の再試行欄にも出る。選手カードはその欄を隠すので `notice` に残す。
    ...(snapshot && failure ? { listNotice: null } : {}),
  };
}
