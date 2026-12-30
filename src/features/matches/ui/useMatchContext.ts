import { useEffect, useMemo, useState } from 'react';
import { MAX_FOLLOWED } from '../watchSettings';
import type { FollowedPlayer, PlayerRef } from '../../../domain/types';
import { useAppStore } from '../../../state/appStore';
import { useToast } from '../../../components/ui';
import { describeMatchError } from '../api';
import type { MatchesApi } from '../api';
import type { Fixture, GameRow, SeasonDocument } from '../parse';
import type { PlayerStatsRow } from '../../analytics/types';
import type { MatchCard } from '../cards';
import { buildCards } from '../cards';
import type { N01TournamentSummary } from '../../../integrations/n01/types';
import { isBeforeStart, newestFirst } from '../../../integrations/n01/seasonResolver';
import type { OfficialStandingGroup } from '../../analytics/types';

/**
 * Which league / season / team the match screens show. An n01-linked team starts on its own
 * league, season and division; any other team picks a league first.
 */
export interface MatchScope {
  leagueId: string;
  leagueTitle: string;
  /** Our team in the season the binding knows (`tpid` is season-scoped). */
  ownTournamentId: string | null;
  ownTeamId: string | null;
  ownTeamName: string | null;
  ownDivision: number | null;
}

/** Our team's id in another season, by exact name only (never a guess); `null` when not found once. */
export function ownTeamIn(season: SeasonDocument, scope: MatchScope | null): string | null {
  if (!scope?.ownTeamId) return null;
  if (season.tournamentId === scope.ownTournamentId) return season.teams.has(scope.ownTeamId) ? scope.ownTeamId : null;
  const name = scope.ownTeamName?.trim();
  if (!name) return null;
  const hits = [...season.teams.entries()].filter(([, entry]) => entry.trim() === name);
  return hits.length === 1 ? hits[0][0] : null;
}

export type Load<T> = { kind: 'loading' } | { kind: 'error'; message: string } | { kind: 'ready'; value: T; fetchedAt: number };

export function useSeasons(api: MatchesApi | null, leagueId: string | null): Load<N01TournamentSummary[]> {
  // 読んだリーグと組にして持つ: 別のリーグに切り替えた最初の描画で、前のリーグの一覧を返さないように。
  const [state, setState] = useState<{ leagueId: string | null; load: Load<N01TournamentSummary[]> }>({ leagueId: null, load: { kind: 'loading' } });
  useEffect(() => {
    if (!api || !leagueId) return;
    let live = true;
    setState({ leagueId, load: { kind: 'loading' } });
    api
      .seasons(leagueId)
      .then((result) => {
        if (!live) return;
        const sorted = newestFirst(result.tournaments);
        setState({ leagueId, load: { kind: 'ready', value: sorted, fetchedAt: Date.now() } });
      })
      .catch((error) => live && setState({ leagueId, load: { kind: 'error', message: describeMatchError(error) } }));
    return () => {
      live = false;
    };
  }, [api, leagueId]);
  return state.leagueId === leagueId ? state.load : { kind: 'loading' };
}

export interface SeasonData {
  season: SeasonDocument;
  fixtures: Fixture[];
  games: GameRow[];
  cards: MatchCard[];
  standings: OfficialStandingGroup[] | null;
  standingsError: string | null;
  unreadableGames: number;
  truncated: boolean;
  /** A page boundary of the game list fell on equal start times (`GameList.unsure`). */
  unsureGames?: boolean;
  unsureReason?: string;
  /** `games` を n01 へ取りに行った時刻 (`GameList.readAt`)。 */
  gamesReadAt?: number;
  /** 日程・試合一覧・順位をまだ読んでいる (シーズン本体だけ読めた)。 */
  pending?: boolean;
  /** 試合一覧 (古い順) を取得できなかった理由。`games` は空。 */
  gamesError?: string | null;
  /** 日程を取得できなかった理由。`fixtures` は空。 */
  fixturesError?: string | null;
}

/**
 * 試合一覧がシーズンの全試合でない理由 (読み込み中・取得失敗・上限で打ち切り)。null なら全試合そろっている。
 * 一部の試合だけからシーズン全体の成績 (種別勝率・平均・起用・予測) を出さないための判定。
 */
export function seasonGamesGap(data: SeasonData): string | null {
  if (data.pending) return '試合一覧を読み込み中です。';
  if (data.gamesError) return `試合一覧を取得できませんでした (${data.gamesError})。`;
  if (data.truncated) return 'シーズンの全試合を取得できていないため、成績を表示できません。';
  return null;
}

const SEASON_LOADING: Load<SeasonData> = { kind: 'loading' };

/**
 * `beforeStart`: the season list already says the season has not started (準備中・受付中・リーグ表作成中).
 * Its fixtures, games and standings are not fixed: they are neither read nor shown, only the season
 * itself (title, status, divisions and entries as n01 publishes them). A season found not started only
 * once it is read is treated the same (what was already asked for is dropped).
 */
export function useSeasonData(api: MatchesApi | null, tournamentId: string | null, beforeStart = false): Load<SeasonData> {
  const [state, setState] = useState<{ id: string | null; load: Load<SeasonData> }>({ id: null, load: SEASON_LOADING });
  useEffect(() => {
    if (!api || !tournamentId) return;
    let live = true;
    // 別のシーズン・リーグに移ったら、残りのページを読みに行かない。
    const controller = new AbortController();
    setState({ id: tournamentId, load: SEASON_LOADING });
    // シーズン本体 (チーム・ディビジョン・ゲーム枠) が読めた時点で表示する: スタッツ・選手検索はこれだけで使える。
    // 日程・試合一覧 (古い順)・順位は、遅れても失敗しても本体の表示を止めず、使う箇所でその状態を出す。
    const fetchedAt = Date.now();
    // 通信回数の上限は接続エラーと言わない (再試行・更新で取り直せる)。
    const caught = <T,>(promise: Promise<T>): Promise<{ ok: T } | { error: string }> => promise.then((ok) => ({ ok }), (error: unknown) => ({ error: describeMatchError(error) }));
    const details = beforeStart ? null : ([caught(api.fixtures(tournamentId)), caught(api.seasonGames(tournamentId, { signal: controller.signal })), caught(api.standings(tournamentId))] as const);
    api
      .season(tournamentId)
      .then(async (season) => {
        if (!live) return;
        const notStarted = beforeStart || isBeforeStart(season.status);
        const empty: SeasonData = { season, fixtures: [], games: [], cards: [], standings: null, standingsError: null, unreadableGames: 0, truncated: false, pending: !notStarted, gamesError: null, fixturesError: null };
        setState({ id: tournamentId, load: { kind: 'ready', value: empty, fetchedAt } });
        if (notStarted || !details) return;
        const [fixtures, games, standings] = await Promise.all(details);
        if (!live) return;
        const fixtureList = 'ok' in fixtures ? fixtures.ok : [];
        const gameList = 'ok' in games ? games.ok.games : [];
        setState({ id: tournamentId, load: {
          kind: 'ready',
          fetchedAt,
          value: {
            season,
            fixtures: fixtureList,
            games: gameList,
            cards: buildCards(season, fixtureList, gameList),
            standings: 'ok' in standings ? standings.ok : null,
            standingsError: 'error' in standings ? standings.error : null,
            unreadableGames: 'ok' in games ? games.ok.unreadable : 0,
            truncated: 'ok' in games ? games.ok.truncated : false,
            unsureGames: 'ok' in games ? games.ok.unsure : false,
            unsureReason: 'ok' in games ? games.ok.unsureReason : undefined,
            gamesReadAt: 'ok' in games ? games.ok.readAt : undefined,
            pending: false,
            // 途中のページで止まった一覧: 読めた試合は個々に見せ、理由は取得失敗として出す (集計・予測はしない)。
            gamesError: 'error' in games ? games.error : games.ok.failedAfter ? `${games.ok.failedAfter} (${games.ok.games.length.toLocaleString('ja-JP')} 件まで取得)` : null,
            fixturesError: 'error' in fixtures ? fixtures.error : null,
          },
        } });
      })
      .catch((error) => live && setState({ id: tournamentId, load: { kind: 'error', message: describeMatchError(error) } }));
    return () => {
      live = false;
      controller.abort();
    };
  }, [api, tournamentId, beforeStart]);
  // 季を切り替えた直後の描画 (effect の前) に、前の季の成績を新しい季の下に出さない (要求した季で照合)。
  return state.id === tournamentId ? state.load : SEASON_LOADING;
}

export function formatClock(ms: number | null): string {
  if (ms === null) return '—';
  const date = new Date(ms);
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${date.getMonth() + 1}/${date.getDate()} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** 3-dart average or MPR with two decimals; `—` when n01 gives none (never 0). */
export function formatRate(value: number | null): string {
  return value === null ? '—' : value.toFixed(2);
}

// ---------------------------------------------------------------------------
// Registered teams (登録チーム) in a season
// ---------------------------------------------------------------------------

/** Registered teams of this season: n01 team id → League Order team id (active team first). */
export function useRegisteredTeamMap(season: SeasonDocument | null): Map<string, string> {
  const store = useAppStore();
  return useMemo(() => {
    const map = new Map<string, string>();
    if (!season) return map;
    const teams = [...store.teams].sort((a, b) => Number(b.id === store.activeTeamId) - Number(a.id === store.activeTeamId));
    for (const team of teams) {
      const binding = team.n01;
      if (!binding || binding.leagueId !== season.leagueId) continue;
      const id = ownTeamIn(season, {
        leagueId: binding.leagueId,
        leagueTitle: binding.leagueTitle,
        ownTournamentId: binding.lastTournamentId,
        ownTeamId: binding.lastTeamId,
        ownTeamName: binding.lastTeamName,
        ownDivision: binding.lastDivisionIndex,
      });
      if (id && !map.has(id)) map.set(id, team.id);
    }
    return map;
  }, [season, store.teams, store.activeTeamId]);
}

// ---------------------------------------------------------------------------
// Today's board: every league game started in the last 18 hours, refreshed while visible
// ---------------------------------------------------------------------------

export interface BoardState {
  games: GameRow[] | null;
  error: string | null;
  fetchedAt: number | null;
  /** The page cap was reached (more games than shown may exist). */
  truncated: boolean;
  /** Rows n01 sent that could not be read. */
  unreadable: number;
  /** A page boundary fell on equal start times: a game may be missing (`GameList.unsure`). */
  unsure?: boolean;
}

/** 5 s while a game is in progress, 15 s when the last three polls brought nothing new, 60 s with nothing live. */
export function useTodayBoard(api: MatchesApi | null, tournamentId: string | null, enabled: boolean): BoardState {
  const [state, setState] = useState<BoardState>({ games: null, error: null, fetchedAt: null, truncated: false, unreadable: 0 });
  useEffect(() => {
    if (!api || !tournamentId || !enabled) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let lastMax = 0;
    let quiet = 0;
    const controller = new AbortController();
    const tick = async (): Promise<void> => {
      if (document.visibilityState === 'hidden') {
        timer = setTimeout(() => {
          timer = null;
          void tick();
        }, 2000);
        return;
      }
      let delay = 5000;
      try {
        const list = await api.todayGames(tournamentId, Date.now() / 1000 - 18 * 3600, controller.signal);
        if (!alive) return;
        const games = list.games;
        const max = Math.max(0, ...games.map((game) => game.updateTime ?? 0));
        quiet = max > lastMax ? 0 : quiet + 1;
        lastMax = Math.max(lastMax, max);
        const live = games.some((game) => !game.finished);
        delay = !live ? 60_000 : quiet >= 3 ? 15_000 : 5000;
        setState({ games, error: null, fetchedAt: Date.now(), truncated: list.truncated, unreadable: list.unreadable, unsure: list.unsure });
      } catch (error) {
        if (!alive) return;
        delay = 20_000;
        setState((current) => ({ ...current, error: describeMatchError(error) }));
      }
      // ±20 % so phones on one Wi-Fi do not poll in step.
      if (alive) timer = setTimeout(() => {
        timer = null;
        void tick();
      }, delay * (0.8 + Math.random() * 0.4));
    };
    // Back from the background: read now rather than at the end of a long quiet interval.
    const onVisible = (): void => {
      if (document.visibilityState !== 'visible' || !alive || timer === null) return;
      clearTimeout(timer);
      timer = null;
      void tick();
    };
    document.addEventListener('visibilitychange', onVisible);
    void tick();
    return () => {
      alive = false;
      controller.abort();
      document.removeEventListener('visibilitychange', onVisible);
      if (timer) clearTimeout(timer);
    };
  }, [api, tournamentId, enabled]);
  return state;
}

// ---------------------------------------------------------------------------
// Season player stats with names
// ---------------------------------------------------------------------------

export interface PlayerLine {
  /** Team event: the season member id (`oid`). Individual event: the entry id (`tpid`). */
  oid: string;
  name: string;
  teamId: string | null;
  divisionIndex: number | null;
  line: PlayerStatsRow['line'];
  /** n01's player ID (`opid`) of a team member; absent for an individual event's entries. */
  opid?: string | null;
}

/**
 * Where a competition's per-player figures are (manual: `stats_list` = チーム/プレーヤー単位,
 * `player_stats_list` = 選手単位 (チーム戦)):
 * - team event (`team_games` 1): `player_stats_list`, one row per team member (`oid`), the
 *   member's team in `tpid`. Team totals (`stats_list`) are never handed out to members.
 * - individual event: `stats_list`, one row per entry (`tpid`), named from the entry list.
 */
export type StatsSource = { teamGames: true } | { teamGames: false; entries: ReadonlyMap<string, string> };

/** A league season's source: by its own `team_games` flag. */
export function seasonStatsSource(season: SeasonDocument): StatsSource {
  return season.teamGames ? { teamGames: true } : { teamGames: false, entries: season.teams };
}

export interface PlayerStatsLoad {
  /** `entry` = an individual event's entries; `member` = a team event's members. */
  unit: 'entry' | 'member';
  rows: PlayerLine[];
}

export function usePlayerStats(api: MatchesApi | null, tournamentId: string | null, enabled: boolean, source: StatsSource | null): Load<PlayerLine[]> & { unit?: PlayerStatsLoad['unit'] } {
  const [state, setState] = useState<Load<PlayerLine[]> & { unit?: PlayerStatsLoad['unit'] }>({ kind: 'loading' });
  const teamGames = source?.teamGames ?? null;
  const entries = source && !source.teamGames ? source.entries : null;
  useEffect(() => {
    if (!api || !tournamentId || !enabled || teamGames === null) return;
    let alive = true;
    setState({ kind: 'loading' });
    const load: Promise<PlayerStatsLoad> = teamGames
      ? Promise.all([api.playerStats(tournamentId), api.roster(tournamentId).catch(() => [])]).then(([rows, roster]) => {
          const names = new Map(roster.map((player) => [player.oid, player]));
          return {
            unit: 'member' as const,
            rows: rows.map((row) => ({
              oid: row.oid,
              name: row.name ?? names.get(row.oid)?.name ?? '(名前なし)',
              teamId: row.teamId ?? names.get(row.oid)?.teamId ?? null,
              divisionIndex: row.divisionIndex,
              line: row.line,
              opid: row.opid,
            })),
          };
        })
      : api.entryStats(tournamentId).then((rows) => ({
          unit: 'entry' as const,
          // The entry is its own "team": division filters and the registered-entry highlight work by it.
          rows: rows.map((row) => ({ oid: row.teamId, name: entries?.get(row.teamId) ?? '(名前なし)', teamId: row.teamId, divisionIndex: row.divisionIndex, line: row.line })),
        }));
    load
      .then((result) => alive && setState({ kind: 'ready', fetchedAt: Date.now(), value: result.rows, unit: result.unit }))
      .catch((error) => alive && setState({ kind: 'error', message: describeMatchError(error) }));
    return () => {
      alive = false;
    };
  }, [api, tournamentId, enabled, teamGames, entries]);
  return state;
}

// ---------------------------------------------------------------------------
// Followed players (注目選手): kept in settings, matched by name
// ---------------------------------------------------------------------------

export interface Followed {
  names: ReadonlySet<string>;
  isFollowed: (name: string) => boolean;
  toggle: (name: string, team: string | null, ref?: PlayerRef) => void;
  full: boolean;
  list: readonly FollowedPlayer[];
  /** ID 付きで登録した選手 (名前 → ID)。同じシーズンでは ID で照合する (`isFollowedMember`)。 */
  refs: ReadonlyMap<string, PlayerRef>;
}

export function useFollowed(): Followed {
  const store = useAppStore();
  const toast = useToast();
  const stored = store.settings.followed;
  const list = useMemo(() => stored ?? [], [stored]);
  const names = useMemo(() => new Set(list.map((entry) => entry.name)), [list]);
  const refs = useMemo(() => new Map(list.flatMap((entry) => (entry.ref ? [[entry.name, entry.ref] as const] : []))), [list]);
  return {
    names,
    refs,
    isFollowed: (name) => names.has(name.trim()),
    full: list.length >= MAX_FOLLOWED,
    list,
    toggle: (name, team, ref) => {
      const key = name.trim();
      if (!key) return;
      // 画面に出ている状態の反対にする (同じ操作の中のほかの変更や、別のタブの登録は残す)。
      const remove = names.has(key);
      let full = false;
      void store
        .updateSettings(({ followed = [] }) => {
          const others = followed.filter((entry) => entry.name !== key);
          if (remove) return { followed: others };
          const known = others.length < followed.length;
          // 画面に先に見せるときにも呼ばれる: 保存先で埋まっていたことは消さない。
          const none = !known && others.length >= MAX_FOLLOWED;
          full ||= none;
          return known || none ? {} : { followed: [...others, { name: key, team, ...(ref ? { ref } : {}) }] };
        })
        // 画面では空きがあっても、別のタブの登録で埋まっていることがある。
        .then(() => full && toast.show(`注目選手は ${MAX_FOLLOWED} 人までです。${key} は登録していません。`, 'error'));
    },
  };
}
