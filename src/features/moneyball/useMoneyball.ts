import { useEffect, useState } from 'react';
import { describeMatchError } from '../matches/api';
import type { MatchesApi } from '../matches/api';
import { seasonGamesGap } from '../matches/ui/useMatchContext';
import type { SeasonData } from '../matches/ui/useMatchContext';
import { cardKey, countableRows, toBaseStats, toMatchInputs } from './adapter';
import { loadSnapshot, pruneLeagues, saveSnapshot } from './cache';
import { PARTIAL, checkCards, incomplete } from './completeness';
import type { MoneyballSnapshot, SaveOutcome } from './cache';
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
  /** 保存した結果を n01 から取得した時刻 (0: 分からない)。 */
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
  /** 保存の結果。`pending`: まだ決まっていない。`none`: 保存しない。 */
  save: 'pending' | 'none' | SaveOutcome;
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
        // 組み合わせた応答のうち最も古い取得時刻。時刻の分からない一覧は、いちばん古い扱い。
        const savedAt = Math.min(season.gamesReadAt ?? 0, api.documentsReadAt(tournamentId));
        // 読めない行、終了ゲームの項目欠けがある結果は、欠けがありうる。
        const gapped = gappedIn(result);
        // 成功の応答でも 3DA が 1 件もなければ、取得の失敗と同じ扱い (保存済みを優先し、保存しない)。
        if (result.players.length > 0 && !players.some((p) => p.compositeStatsValue !== null)) {
          setLive({ key, result, withoutStats: '応答に 3DA がありません', gapped, save: 'none' });
          return;
        }
        const shown: Live = { key, result, withoutStats: null, gapped, save: 'pending' };
        setLive(shown);
        const partial = gapped || matches.length === 0;
        // 読めない行があれば、それが一覧から消えたように見える行かもしれない: どのカードも、削除を確かめられたとは言えない。
        const settled = season.unreadableGames > 0 ? [] : checkCards(season).settled.filter((card) => !unclear.has(card));
        // 見送られた (別のタブのほうが新しい) ときも読み直す。
        void saveSnapshot({ leagueId, tournamentId, savedAt, title: season.season.title, teams, divisions, players, result, partial, settled, replaysDropped: true }, matches, new Set(replaced.map((game) => game.mid)), new Set(season.games.map((game) => game.mid))).then((save) => {
          setSaves((n) => n + 1);
          if (alive) setLive({ ...shown, save });
          return pruneLeagues(leagueId, controller.signal);
        });
      },
      (error: unknown) => {
        if (!alive) return;
        const result = computeMoneyball(matches, [], bases);
        setLive({ key, result, withoutStats: describeMatchError(error), gapped: gappedIn(result), save: 'none' });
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

  // 欠けのある応答で保存を見送ったら、保存先に残っている結果を出す。見送るかどうかが決まるまでは、欠けた (保存を
  // まだ読めず、減ったかどうか分からない) 結果を見せない。
  const shrunk = !!snapshot && !!current && current.result.matchCount < snapshot.result.matchCount;
  const doubtful = !!current && (current.gapped || cached.key !== key || shrunk);
  const pending = doubtful && (current.save === 'pending' || (current.save === 'incomplete' && cached.saves !== saves));
  // 書けなかったときは、保存先との突き合わせも済んでいない: 試合が減っただけの結果も、欠けがありうるものとして扱う。
  const held = !!snapshot && (current?.save === 'incomplete' || (!!current?.gapped && current.save === 'newer') || (current?.save === 'failed' && !snapshot.partial && (current.gapped || shrunk)));
  const showSaved = held || (pending && (!!snapshot || cached.key !== key)) || (!!snapshot && !!current?.withoutStats);
  if (current && !showSaved) {
    const notices = [current.withoutStats ? `3DA を取得できないため、勝負強さは表示できません (${current.withoutStats})。` : null, current.gapped ? PARTIAL : null].filter(Boolean);
    return { result: current.result, teams: season?.season.teams ?? NO_TEAMS, divisions: season?.season.divisions.map((d) => d.title) ?? [], isStale: false, savedAt: null, title: null, loading: false, notice: notices.join(' ') || null };
  }
  const partial = snapshot ? [snapshot.partial ? PARTIAL : null, held ? '今回は一部の試合を取得できなかった可能性があるため、保存済みの結果を表示しています。' : null, snapshot.replaysDropped ? null : MAYBE_REPLAYS].filter(Boolean).join(' ') || null : null;
  return {
    result: snapshot?.result ?? null,
    teams: snapshot ? new Map(snapshot.teams) : NO_TEAMS,
    divisions: snapshot?.divisions ?? [],
    isStale: !!snapshot,
    savedAt: snapshot?.savedAt ?? null,
    title: snapshot?.title ?? null,
    loading: !problem && !(season && !season.pending && gap) && (!current || pending),
    notice: [problem, partial].filter(Boolean).join(' ') || null,
    // `failure` は一覧の上の再試行欄にも出る。選手カードはその欄を隠すので `notice` に残す。
    ...(snapshot && failure ? { listNotice: partial } : {}),
  };
}
