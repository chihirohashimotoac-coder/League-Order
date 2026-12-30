import { useEffect, useState } from 'react';
import { describeMatchError } from '../matches/api';
import type { MatchesApi } from '../matches/api';
import { seasonGamesGap } from '../matches/ui/useMatchContext';
import type { SeasonData } from '../matches/ui/useMatchContext';
import { cardKey, countableRows, toBaseStats, toMatchInputs } from './adapter';
import { loadSnapshot, pruneLeagues, saveSnapshot } from './cache';
import { PARTIAL, checkCards, incomplete } from './completeness';
import type { MoneyballSnapshot } from './cache';
import { seasonBases } from './divisionBase';
import { computeMoneyball } from './eloEngine';
import { validateMatch } from './normalize';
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
  /** 通算で、過去シーズンを読み込んでいる間の進み具合。 */
  progress?: string | null;
  /** 通算で、読み込みに失敗したときにもう一度読む。 */
  retry?: () => void;
}

interface Live {
  key: string;
  result: MoneyballLeagueResult;
  /** 3DA を読めなかった: 保存済みがあればそちらを優先する。 */
  withoutStats: string | null;
  /** 一覧に欠けがありうる (集計できない新しい行を飛ばして同じ枠の古い行を使った、など)。 */
  gapped: boolean;
  /** 保存を試みたときの取得時刻 (`null`: まだ・保存しない)。 */
  triedAt: number | null;
}

/** 枠ごとに最新の行だけを数える前の版の保存。オンラインで読めれば置き換わる。 */
const MAYBE_REPLAYS = '以前の版で保存した結果のため、再試合を重ねて数えている可能性があります。オンラインで更新すると計算し直します。';

const NO_TEAMS: ReadonlyMap<string, string> = new Map();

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
  const [cached, setCached] = useState<{ key: string; saves: number; snapshot: MoneyballSnapshot | null }>({ key: '', saves: 0, snapshot: null });
  const [live, setLive] = useState<Live | null>(null);
  // 保存のたびに読み直す: 同じ画面での更新に失敗しても、いま保存した結果が残る。
  const [saves, setSaves] = useState(0);
  const season = data && data.season.tournamentId === tournamentId ? data : null;
  const gap = season ? seasonGamesGap(season) : null;

  useEffect(() => {
    if (!enabled || !leagueId) return;
    let alive = true;
    void loadSnapshot(leagueId, tournamentId).then((snapshot) => alive && setCached({ key, saves, snapshot }));
    return () => {
      alive = false;
    };
    // 試合一覧 (`gap`) や 3DA の取得に失敗したときも読み直す: 別のタブが保存しているかもしれない。
  }, [enabled, leagueId, tournamentId, key, saves, failure, gap, live?.withoutStats]);

  useEffect(() => {
    setLive(null);
    if (!enabled || !leagueId || !tournamentId || !season || gap) return;
    let alive = true;
    const controller = new AbortController();
    const { rows, passed, replaced } = countableRows(season.season, season.games);
    const matches = toMatchInputs(season.season, rows);
    // 集計できない終了行があるカードは、行の数が公式結果と合っていても、消えたゲームを「n01 で削除された」とは言えない。
    const unclear = new Set([...matches.filter((match) => match.finished && validateMatch(match)).map((match) => match.card), ...passed.map((game) => cardKey(game.tmid, tournamentId))]);
    const gappedIn = (result: MoneyballLeagueResult): boolean => incomplete(season) || passed.some((game) => game.finished) || Object.keys(result.skipped).some((reason) => reason !== 'unfinished');
    const teams = [...season.season.teams.entries()];
    const divisions = season.season.divisions.map((d) => d.title);
    const bases = seasonBases(leagueId, divisions);
    api.playerStats(tournamentId).then(
      (stats) => {
        if (!alive) return;
        const players = toBaseStats(stats);
        const result = computeMoneyball(matches, players, bases);
        // 読めない行、終了ゲームの項目欠けがある結果は、欠けがありうる。
        const gapped = gappedIn(result);
        // 成功の応答でも 3DA が 1 件もなければ、取得の失敗と同じ扱い (保存済みを優先し、保存しない)。
        if (result.players.length > 0 && !players.some((p) => p.compositeStatsValue !== null)) {
          setLive({ key, result, withoutStats: '応答に 3DA がありません', gapped, triedAt: null });
          return;
        }
        const shown: Live = { key, result, withoutStats: null, gapped, triedAt: null };
        setLive(shown);
        // 組み合わせた応答のうち最も古い取得時刻。時刻の分からない一覧は、いちばん古い扱い。
        const savedAt = Math.min(season.gamesReadAt ?? 0, api.documentsReadAt(tournamentId));
        const partial = gapped || matches.length === 0;
        // 見送られた (別のタブのほうが新しい) ときも読み直す。
        void saveSnapshot({ leagueId, tournamentId, savedAt, title: season.season.title, teams, divisions, players, result, partial, settled: checkCards(season).settled.filter((card) => !unclear.has(card)), replaysDropped: true }, matches, new Set(replaced.map((game) => game.mid))).then(() => {
          setSaves((n) => n + 1);
          if (alive) setLive({ ...shown, triedAt: savedAt });
          return pruneLeagues(leagueId, controller.signal);
        });
      },
      (error: unknown) => {
        if (!alive) return;
        const result = computeMoneyball(matches, [], bases);
        setLive({ key, result, withoutStats: describeMatchError(error), gapped: gappedIn(result), triedAt: null });
      },
    );
    return () => {
      alive = false;
      controller.abort();
    };
  }, [enabled, leagueId, tournamentId, key, season, gap, api]);

  const snapshot = cached.key === key ? cached.snapshot : null;
  const current = live?.key === key ? live : null;
  const problem = failure ?? (season && !season.pending ? gap : null) ?? current?.withoutStats ?? null;

  if (current && !(current.withoutStats && snapshot)) {
    // 保存を試みた後に読み直した内容で言う: この取得に欠けがあるか、見送られて、欠けのない保存が残っている。
    const held = current.triedAt !== null && cached.saves === saves && !!snapshot && !snapshot.partial && (current.gapped || snapshot.savedAt < current.triedAt);
    const notices = [
      current.withoutStats ? `3DA を取得できないため、勝負強さは表示できません (${current.withoutStats})。` : null,
      current.gapped || held ? PARTIAL : null,
      held ? '欠けのない保存済みの結果は上書きしていません。' : null,
    ].filter(Boolean);
    return { result: current.result, teams: season?.season.teams ?? NO_TEAMS, divisions: season?.season.divisions.map((d) => d.title) ?? [], isStale: false, savedAt: null, title: null, loading: false, notice: notices.join(' ') || null };
  }
  const partial = snapshot ? [snapshot.partial ? PARTIAL : null, snapshot.replaysDropped ? null : MAYBE_REPLAYS].filter(Boolean).join(' ') || null : null;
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
