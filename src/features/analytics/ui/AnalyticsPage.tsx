import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { EmptyState } from '../../../components/ui';
import type { Page } from '../../../navigation';
import { useAppStore } from '../../../state/appStore';
import type { AnalyticsTarget, Player, SavedCompare, Team } from '../../../domain/types';
import type { N01TeamBinding } from '../../../domain/n01/types';
import { MAX_SAVED_COMPARES, pickSavedCompare } from '../../matches/watchSettings';
import { useMatchesApiFactory } from '../../matches/environment';
import { useSeasons } from '../../matches/ui/useMatchContext';
import { KNOWN_LEAGUES } from '../../../integrations/n01/leagueRegistry';
import { describeN01Error } from '../../../integrations/n01/client';
import { defaultSeasonId, isBeforeStart, seasonNote, seasonStatusLabel } from '../../../integrations/n01/seasonResolver';
import type { N01TournamentSummary } from '../../../integrations/n01/types';
import { LeaguePicker } from '../../matches/ui/LeaguePicker';
import type { PeriodMode, PeriodRequest } from '../seasons';
import { projectSeasons } from '../projection';
import type { Projection, SeasonAdoption } from '../projection';
import type { GameScope } from '../roleGames';
import { PlayerAnalytics } from './PlayerAnalytics';
import type { CompareState, FocusSummary } from './PlayerAnalytics';
import { LoadBanner, PeriodBar, Segmented, SourceNote } from './parts';
import { gaugeOutcomeOf, LoadGauge, teamLegStage } from './LoadGauge';
import type { GaugeStage } from './LoadGauge';
import { periodLabelAllowed } from '../service/periodService';
import { AnalysisSummary, effectiveScope, ScopeBar } from './scopeParts';
import type { MainScope, OthersPart } from './scopeParts';
import { defaultServices, usePeriodLoad } from './usePeriodLoad';
import type { AnalyticsServices } from './usePeriodLoad';
import { useGamesLoad, usePlayerDetail, useTeamDetail } from './useRoleData';
import { useIdentityDecisions } from './useIdentityDecisions';
import type { IdentityControls } from './useIdentityDecisions';
import { applyLinks, linkPeople } from '../personLink';
import type { PeriodLinks } from '../personLink';
import { aggregateTeams } from '../aggregate';
import { resolveBaseTeam } from '../teamView';
import { openStatsOf, pushWatchLink, requestWatchTab } from '../../matches/watchLink';
import type { DetailControls, DetailState, GamesState, TeamDetailState } from './useRoleData';

/**
 * データ分析: PLAYER / TEAM analytics behind one shell.
 *
 * The shell owns what both share — the period, the season, the load state and the
 * freshness line — so the two views always describe the same data. It reads the active
 * team's n01 link as plain values and never writes to the store; if analytics fails, the
 * rest of the app is unaffected.
 */

type View = 'player' | 'team';

/** What the body analyses: a league's team (the active team's n01 link, or a public team chosen here). */
interface BodyTarget {
  team: Team;
  binding: N01TeamBinding;
  players: Player[];
  /** A public team: its roster is the base season's registered players, not League Order's members. */
  publicRoster: boolean;
}

function AnalyticsBody({
  onNavigate,
  services,
  TeamView,
  target,
  saved,
}: {
  onNavigate: (page: Page) => void;
  services?: AnalyticsServices;
  TeamView?: React.ComponentType<TeamViewProps>;
  target: BodyTarget;
  /** 保存した比較条件 (このリーグのもの)。開いたときの初期値にする。 */
  saved: SavedCompare | null;
}): React.JSX.Element {
  const store = useAppStore();
  const { team, binding } = target;
  const resolved = useMemo(() => services ?? defaultServices(), [services]);
  // 保存時の基準季と今の基準季が違えば (今季が進んだなど)、期間・選手を今の季に当てはめない。
  // 指定季は保存した季をそのまま開く。
  const restore = saved && (saved.mode === 'specified' || saved.tournamentId === binding.lastTournamentId) ? saved : null;

  const [view, setView] = useState<View>('player');
  const [mode, setMode] = useState<PeriodMode>(restore?.mode ?? 'current');
  const [specified, setSpecified] = useState(restore?.mode === 'specified' ? restore.tournamentId : '');
  const [reload, setReload] = useState(0);
  const [mainScope, setMainScope] = useState<MainScope>(restore?.mainScope ?? 'all01');
  const [othersPart, setOthersPart] = useState<OthersPart>((restore?.othersPart as OthersPart | undefined) ?? 'others');
  const compareState = useRef<CompareState | null>(null);
  const [compareBlocked, setCompareBlocked] = useState(false);
  const [savedAt, setSavedAt] = useState<number | null>(
    // 画面の設定に、保存に失敗した条件が残っていることがある: 確かめられないときは「保存済み」と言わない。
    store.unsaved.some((change) => change.key === 'settings') ? null : (saved?.savedAt ?? null),
  );
  const scope = effectiveScope(mainScope, othersPart);
  const [focusSummary, setFocusSummaryState] = useState<FocusSummary | null>(null);
  const setFocusSummary = useCallback((next: FocusSummary | null) => {
    setFocusSummaryState((prev) => (prev?.name === next?.name && prev?.status.kind === next?.status.kind && prev?.status.text === next?.status.text ? prev : next));
  }, []);

  const currentId = binding?.lastTournamentId ?? '';
  const request: PeriodRequest | null = binding
    ? { mode, currentTournamentId: currentId, specifiedTournamentId: mode === 'specified' ? specified || currentId : undefined }
    : null;
  const periodState = usePeriodLoad(resolved, binding?.leagueId ?? null, request, reload);
  // The load of another condition (the previous period / season while the new one is read) is never
  // shown as this one: only the gauge for the new condition is. The same condition read again keeps
  // its previous figures, said to be the previous ones.
  const sameCondition = periodState.loadKey === periodState.requestKey;
  const shown = sameCondition ? periodState : { ...periodState, load: null };
  // ⑨ 本人照合: the period's rows joined into people (automatic rules + the decisions kept on this device).
  const identity = useIdentityDecisions(binding?.leagueId ?? null);
  const linked = useMemo(() => {
    if (!shown.load) return null;
    const positions = new Map(shown.load.window.map((w, i) => [w.tournamentId, i]));
    const links = linkPeople(shown.load.seasons, identity.decisions, positions);
    return { load: { ...shown.load, seasons: applyLinks(shown.load.seasons, links) }, links };
  }, [shown.load, identity.decisions]);
  const state = { ...shown, load: linked?.load ?? null };
  const rawLoad = state.status === 'done' ? state.load : null;
  const games = useGamesLoad(resolved, rawLoad, scope, reload);
  const detail = usePlayerDetail(resolved, rawLoad, games.load, reload);
  // The team view of シングルス / ダブルス: the shown team's own legs give its First 9 and Keep/Break.
  const baseIdForTeam = mode === 'specified' ? specified || currentId : currentId;
  const teamSeasons = useMemo(() => {
    if (view !== 'team' || !rawLoad || !binding || (scope !== 'singles' && scope !== 'doubles')) return null;
    const base = rawLoad.seasons.find((s) => s.tournamentId === baseIdForTeam);
    const baseTeam = base ? resolveBaseTeam(base, binding) : null;
    if (!baseTeam) return null;
    const period = aggregateTeams(rawLoad.seasons).find((t) => t.seasons.some((s) => s.tournamentId === baseIdForTeam && s.teamId === baseTeam.teamId));
    return period ? new Map(period.seasons.map((s) => [s.tournamentId, s.teamId])) : null;
  }, [view, rawLoad, binding, scope, baseIdForTeam]);
  const teamDetail = useTeamDetail(resolved, rawLoad, games.load, teamSeasons ? (scope as 'singles' | 'doubles') : null, teamSeasons, reload);
  // The chosen game kind's view of the seasons: which counters each season contributes.
  const projection = useMemo<Projection | null>(
    () => (state.load ? projectSeasons(state.load.seasons, scope, { games: games.load?.games ?? new Map(), failed: games.load?.failed ?? new Set(), pending: games.load?.pending }, detail.contributions, teamDetail.contributions) : null),
    [state.load, scope, games.load, detail.contributions, teamDetail.contributions],
  );

  const baseId = mode === 'specified' ? specified || currentId : currentId;
  // The league and the season chosen here are carried over: 観戦 opens on their スタッツ.
  const openWatchStats = (): void => {
    requestWatchTab('stats');
    pushWatchLink({ league: binding.leagueId, ...(baseId ? { season: baseId } : {}), tab: 'stats' });
    onNavigate('watch');
  };
  const load = state.load && projection ? { ...state.load, seasons: projection.seasons } : state.load;
  const loading = state.status === 'loading';
  const roleView: RoleViewProps = { scope, adoption: projection?.adoption ?? [], games, detail, teamDetail, identity: linked ? { links: linked.links, controls: identity } : undefined };

  // 読み込みゲージ: the stages this view needs now.
  const stages: GaugeStage[] = [];
  stages.push(
    loading
      ? {
          id: 'season',
          label: 'シーズン取得',
          state: 'running',
          count: periodState.progress && periodState.progress.total > 0 ? { ...periodState.progress, unit: '季' } : null,
          text: periodState.progress ? (sameCondition && state.load ? '同じ条件を取り直しています' : '選んだ条件のシーズンを取得しています') : 'シーズン一覧を取得しています',
        }
      : {
          id: 'season',
          label: 'シーズン取得',
          state: !state.load || state.load.listError ? 'failed' : state.load.failures.length > 0 ? 'partial' : 'done',
          count: state.load ? { done: state.load.window.filter((w) => w.state === 'loaded').length, total: state.load.window.length, unit: '季' } : null,
          text: state.load?.listError ? state.load.listError.reason : state.load && state.load.failures.length > 0 ? `${state.load.failures.length}季を取得できませんでした` : '',
        },
  );
  if (!loading && games.needed.length > 0) {
    const g = games.load;
    const read = games.needed.filter((id) => g?.games.get(id)?.complete).length;
    const failed = games.needed.filter((id) => g?.failed.has(id) || (g?.games.has(id) && !g.games.get(id)!.complete && !g.pending.has(id))).length;
    const rows = games.needed.reduce((n, id) => n + (g?.progress.get(id)?.rows ?? 0), 0);
    stages.push({
      id: 'games',
      label: 'ゲーム一覧取得',
      state: games.status === 'loading' ? 'running' : failed > 0 ? (read > 0 ? 'partial' : 'failed') : 'done',
      count: { done: read + failed, total: games.needed.length, unit: '季' },
      text: games.status === 'loading' ? `取得中${rows > 0 ? `（${rows}件まで）` : ''}` : failed > 0 ? `${failed}季のゲーム一覧を取得できませんでした` : '',
    });
  }
  if (!loading && view === 'player' && focusSummary && (scope === 'singles' || scope === 'doubles')) {
    const k = focusSummary.status.kind;
    stages.push({ id: 'legs', label: 'Leg明細の照合', state: k === 'waiting' || k === 'running' ? 'running' : k === 'partial' ? 'partial' : k === 'failed' ? 'failed' : 'done', count: null, text: `${focusSummary.name}：${focusSummary.status.text}` });
  }
  if (!loading && view === 'team' && teamDetail.key) stages.push(teamLegStage(teamDetail));
  const gaugeOutcome = loading ? null : gaugeOutcomeOf(stages, !!state.load?.seasons.length, state.load ? periodLabelAllowed(state.load) === 'partial' : false, periodState.loadedAt);
  const previousAt = loading && sameCondition && state.load ? periodState.loadedAt : null;

  return (
    <div className="analytics" data-testid="analytics-page">
      {/* One toolbar: on a large screen the three switches share a row instead of three full-width rows. */}
      <div className="analytics-toolbar" data-testid="analytics-toolbar">
      <Segmented
        label="分析の対象"
        value={view}
        onChange={setView}
        options={[
          { value: 'player', label: 'プレイヤー' },
          { value: 'team', label: 'チーム' },
        ]}
      />
      <PeriodBar
        mode={mode}
        onMode={setMode}
        specifiedId={specified || currentId}
        onSpecified={setSpecified}
        options={state.seasonOptions}
        onReload={() => setReload((n) => n + 1)}
        loading={loading}
        load={load}
        currentTournamentId={currentId}
      />
      <ScopeBar main={mainScope} part={othersPart} onMain={setMainScope} onPart={setOthersPart} />
      </div>
      {saved && !restore ? (
        <p className="small-text notice info" data-testid="compare-not-restored">
          保存した比較条件は基準季 {saved.tournamentId} のものです。今の基準季 ({binding.lastTournamentId}) と違うため、期間・選手は復元していません。保存した季で見るには「指定季」でその季を選んでください。
        </p>
      ) : null}
      <LoadGauge stages={stages} outcome={gaugeOutcome} previous={previousAt} />
      <LoadBanner load={state.load} loading={loading} onRetry={() => setReload((n) => n + 1)} onWatch={openWatchStats} />
      {state.load && projection && state.load.seasons.length > 0 ? <AnalysisSummary load={state.load} projection={projection} scope={scope} games={games} focus={view === 'player' ? focusSummary : null} identity={linked ? { links: linked.links, controls: identity } : null} /> : null}
      {load && load.seasons.length > 0 ? (
        <div className={loading ? 'analytics-body stale' : 'analytics-body'} aria-busy={loading}>
          {view === 'player' ? (
            <PlayerAnalytics
              team={team}
              players={target.players}
              load={load}
              baseTournamentId={baseId}
              onOpenMembers={target.publicRoster ? undefined : () => onNavigate('players')}
              role={roleView}
              onFocusSummary={setFocusSummary}
              publicRoster={target.publicRoster}
              initialCompare={restore ? { selected: restore.selected, compare: restore.compare, scopeKind: restore.scopeKind } : undefined}
              onCompareState={(next) => {
                compareState.current = next;
                setCompareBlocked(!!next.blocked);
              }}
            />
          ) : TeamView ? (
            <TeamView team={team} players={target.players} load={load} baseTournamentId={baseId} role={roleView} />
          ) : (
            <p className="small-text muted">チーム分析は準備中です。</p>
          )}
          <SourceNote load={load} />
          {view === 'player' ? (
            <div className="row wrap analytics-save" style={{ gap: 8, alignItems: 'center' }}>
              <button
                type="button"
                className="btn small"
                data-testid="save-compare"
                disabled={loading || compareBlocked}
                title={compareBlocked ? '保存した条件を再現できていないため、選び直すまで保存できません' : undefined}
                onClick={() => {
                  const now = Date.now();
                  const current = compareState.current;
                  const entry: SavedCompare = {
                    leagueId: binding.leagueId,
                    tournamentId: baseId,
                    mode,
                    mainScope,
                    othersPart,
                    scopeKind: current?.scopeKind ?? 'team',
                    ...(binding.lastTeamId ? { teamId: binding.lastTeamId, teamName: binding.lastTeamName } : {}),
                    selected: current?.selected ?? null,
                    compare: current?.compare ?? [],
                    savedAt: now,
                  };
                  // 同じリーグ・同じチームの条件だけを置き換える (別のチームの保存は残す)。
                  void store
                    .updateSettings(({ analyticsCompare = [] }) => {
                      const others = analyticsCompare.filter((held) => !(held.leagueId === binding.leagueId && (held.teamId ?? '') === binding.lastTeamId));
                      return { analyticsCompare: [entry, ...others].slice(0, MAX_SAVED_COMPARES) };
                    })
                    .then((stored) => setSavedAt(stored ? now : null));
                }}
              >
                比較条件を保存
              </button>
              <span className="small-text muted" role="status" data-testid="save-compare-status">
                {savedAt ? `保存済み (${new Date(savedAt).toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })})。同じ分析対象を開くと、リーグ・季・期間・種別・比較範囲・選手を復元します。` : 'リーグ・季・期間・種別・比較範囲・選手をこの端末に保存します。'}
              </span>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/** 観戦と同じ表記: 開催中・作成中など (終了は付けない)。 */
function seasonSuffix(entry: N01TournamentSummary): string {
  const note = seasonNote(entry, Date.now());
  return note ? ` (${note})` : '';
}

/** 公開リーグのチームを、分析の各画面が読むチーム連携の形にする (保存はしない。名前で結び付ける季は既存の規則)。 */
function publicTarget(explicit: AnalyticsTarget, tournamentId: string): BodyTarget {
  const binding: N01TeamBinding = {
    provider: 'n01',
    leagueId: explicit.leagueId,
    leagueTitle: explicit.leagueTitle,
    stableIdentity: { kind: 'name', value: explicit.teamName ?? '' },
    lastTournamentId: tournamentId,
    lastTournamentTitle: '',
    lastTeamId: explicit.teamId ?? '',
    lastTeamName: explicit.teamName ?? '',
    lastDivisionIndex: null,
    lastDivisionTitle: null,
    discipline: 'UNSPECIFIED',
    managedFormatId: null,
    linkedAt: 0,
    lastSuccessfulSyncAt: 0,
  };
  return { team: { id: `public:${explicit.leagueId}`, name: explicit.teamName ?? explicit.leagueTitle, createdAt: 0, n01: binding }, binding, players: [], publicRoster: true };
}

/**
 * データ分析の入口。分析する対象 (閲覧対象) を決めて、本体に渡す:
 * - 分析で明示した公開リーグ・チーム (`settings.analytics`)。チーム未登録でも使える。
 * - なければ、アクティブチームの n01 連携 (所属リーグ)。
 * 閲覧対象はアクティブチーム・オーダー設定とは独立 (ここで変えても、アクティブチームは変わらない)。
 * 本体は対象ごとに作り直す (`key`): 別の対象の期間・種別・比較を持ち越さず、遅れて返った応答も捨てる。
 */
export default function AnalyticsPage({
  onNavigate,
  services,
  TeamView,
}: {
  onNavigate: (page: Page) => void;
  services?: AnalyticsServices;
  TeamView?: React.ComponentType<TeamViewProps>;
}): React.JSX.Element {
  const store = useAppStore();
  const team = store.activeTeam;
  const explicit = store.settings.analytics ?? null;
  const factory = useMatchesApiFactory();
  const matchesApi = useMemo(() => factory(), [factory]);
  const seasonsRead = useSeasons(explicit ? matchesApi : null, explicit?.leagueId ?? null);
  // 別のリーグに切り替えた直後の描画では、前のリーグの一覧が残っている: そのリーグの一覧と分かるまで使わない。
  const seasonsLeague = useRef<string | null>(null);
  const [seasonsFor, setSeasonsFor] = useState<string | null>(null);
  useEffect(() => {
    if (seasonsLeague.current !== (explicit?.leagueId ?? null)) {
      seasonsLeague.current = explicit?.leagueId ?? null;
      setSeasonsFor(null);
    } else if (seasonsRead.kind !== 'loading') setSeasonsFor(explicit?.leagueId ?? null);
  }, [seasonsRead, explicit?.leagueId]);
  const seasons: typeof seasonsRead = seasonsFor === (explicit?.leagueId ?? null) ? seasonsRead : { kind: 'loading' };
  const publicSeason = explicit ? (explicit.tournamentId ?? (seasons.kind === 'ready' ? defaultSeasonId(seasons.value) : null)) : null;
  const target: BodyTarget | null = explicit
    ? publicSeason
      ? publicTarget(explicit, publicSeason)
      : null
    : team?.n01
      ? { team, binding: team.n01, players: store.teamPlayers, publicRoster: false }
      : null;
  // 保存した比較条件: 同じリーグでチーム ID が一致するもの。名前だけ一致する保存は、本人が確かめて選んだときだけ使う。
  const picked = target ? pickSavedCompare(store.settings.analyticsCompare, target.binding.leagueId, target.binding.lastTeamId, target.binding.lastTeamName) : { saved: null, candidate: null };
  const [acceptedCandidate, setAcceptedCandidate] = useState<number | null>(null);
  const useCandidate = !!picked.candidate && acceptedCandidate === picked.candidate.savedAt;
  const saved = picked.saved ?? (useCandidate ? picked.candidate : null);
  const setTarget = (next: AnalyticsTarget | undefined): void => void store.updateSettings({ analytics: next });

  const bar = (
    <TargetBar
      explicit={explicit}
      ownTeam={team?.n01 ? team.name : null}
      seasons={seasons}
      season={publicSeason}
      matchesApi={matchesApi}
      onChange={setTarget}
    />
  );
  if (!target) {
    return (
      <>
      {bar}
      <div className="analytics" data-testid="analytics-page">
        {explicit && seasons.kind === 'error' ? <p className="small-text" role="alert">シーズン一覧の取得エラー: {seasons.message}</p> : null}
        {explicit && seasons.kind === 'loading' ? <p className="small-text muted" role="status">シーズン一覧を読み込み中…</p> : null}
        {!explicit ? (
          <EmptyState
            title="公開リーグを選んで分析できます"
            icon="target"
            action={
              <div className="row wrap" style={{ gap: 8, justifyContent: 'center' }}>
                <button type="button" className="btn" onClick={() => openStatsOf(store.settings.watch ?? null, onNavigate)}>
                  観戦でスタッツを見る
                </button>
                <button type="button" className="btn" onClick={() => onNavigate('home')}>
                  ホームでチームを連携
                </button>
              </div>
            }
          >
            <p className="small-text">上の「分析の対象」でリーグ・シーズン・チームを選ぶと、チームを登録していなくても選手・チームの複数シーズンの成績を分析できます。n01 と連携したチームがあれば、その所属リーグから始まります。</p>
          </EmptyState>
        ) : null}
      </div>
      </>
    );
  }
  const baseListed = explicit && seasons.kind === 'ready' ? seasons.value.find((entry) => entry.tournamentId === publicSeason) : undefined;
  const key = `${target.binding.leagueId}|${target.binding.lastTournamentId}|${target.binding.lastTeamId}|${target.publicRoster ? 'public' : team?.id}`;
  return (
    <>
      {bar}
      {target.publicRoster && !target.binding.lastTeamId ? (
        <p className="small-text notice info" data-testid="analytics-pick-team">
          チームを選ぶと、そのチームの選手 (基準の季の登録選手) と、チーム内・ディビジョン内の比較を表示します。リーグ全体の比較はチームなしでも表示します。
        </p>
      ) : null}
      {baseListed && isBeforeStart(baseListed.status) ? (
        <p className="small-text notice warn" role="status" data-testid="analytics-season-unfixed">
          このシーズンは{seasonStatusLabel(baseListed.status)}です。n01 で試合が確定していないため、このシーズンの成績はまだありません (前のシーズンは確定した試合から集計します)。
        </p>
      ) : null}
      {picked.candidate && !useCandidate ? (
        <div className="small-text notice info" data-testid="compare-candidate">
          <span className="grow">
            同じ名前のチーム「{picked.candidate.teamName}」の比較条件が保存されています (基準季 {picked.candidate.tournamentId}・チーム ID {picked.candidate.teamId ?? '不明'})。いまのチーム (ID {target.binding.lastTeamId || '未選択'}) とは別の保存のため、自動では復元していません。
          </span>
          <button type="button" className="btn small" onClick={() => setAcceptedCandidate(picked.candidate!.savedAt)}>
            この保存を確かめて使う
          </button>
        </div>
      ) : null}
      <AnalyticsBody key={`${key}|${useCandidate ? 'candidate' : ''}`} onNavigate={onNavigate} services={services} TeamView={TeamView} target={target} saved={saved} />
    </>
  );
}

/** 分析の対象 (閲覧対象) の表示と変更: リーグ → シーズン → チーム。 */
function TargetBar({
  explicit,
  ownTeam,
  seasons,
  season,
  matchesApi,
  onChange,
}: {
  explicit: AnalyticsTarget | null;
  ownTeam: string | null;
  seasons: ReturnType<typeof useSeasons>;
  season: string | null;
  matchesApi: ReturnType<ReturnType<typeof useMatchesApiFactory>>;
  onChange: (next: AnalyticsTarget | undefined) => void;
}): React.JSX.Element {
  // 対象がまだ決まっていない (リーグ・チーム未選択) 間は開いておく。
  const [open, setOpen] = useState((!explicit && !ownTeam) || (!!explicit && !explicit.teamId));
  const [other, setOther] = useState(false);
  type TeamList = { kind: 'idle' | 'loading' } | { kind: 'error'; message: string } | { kind: 'ready'; list: { id: string; name: string }[] };
  const [teamsRead, setTeams] = useState<{ season: string | null; state: TeamList }>({ season: null, state: { kind: 'idle' } });
  useEffect(() => {
    if (!explicit || !season) return;
    let alive = true;
    setTeams({ season, state: { kind: 'loading' } });
    matchesApi
      .season(season)
      .then((doc) => alive && setTeams({ season, state: { kind: 'ready', list: [...doc.teams.entries()].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name, 'ja')) } }))
      .catch((error) => alive && setTeams({ season, state: { kind: 'error', message: describeN01Error(error) } }));
    return () => {
      alive = false;
    };
  }, [explicit, season, matchesApi]);
  // 前の季のチーム一覧を、新しい季の選択肢として出さない。
  const teams: TeamList = teamsRead.season === season ? teamsRead.state : { kind: 'loading' };
  const seasonTitle = seasons.kind === 'ready' ? (seasons.value.find((entry) => entry.tournamentId === season)?.title ?? season) : season;
  const summary = explicit ? `${explicit.leagueTitle}${seasonTitle ? ` ・ ${seasonTitle}` : ''} ・ ${explicit.teamName ?? 'チーム未選択'}` : ownTeam ? `所属チーム (${ownTeam})` : '未選択';
  return (
    <section className="analytics-target" aria-labelledby="analytics-target-title" data-testid="analytics-target">
      <div className="row wrap" style={{ gap: 8, alignItems: 'center' }}>
        <span className="kicker" id="analytics-target-title">
          分析の対象
        </span>
        <strong className="small-text grow" data-testid="analytics-target-summary">
          {summary}
        </strong>
        <button type="button" className="btn small" aria-expanded={open} onClick={() => setOpen((value) => !value)}>
          {open ? '閉じる' : '対象を変更'}
        </button>
      </div>
      {open ? (
        <div className="analytics-target-panel">
          <p className="tiny muted">ここで選ぶ対象は、アクティブチームやオーダーの設定を変えません。</p>
          <div className="chip-row" role="group" aria-label="分析するリーグ">
            {KNOWN_LEAGUES.map((league) => (
              <button key={league.leagueId} type="button" className="chip" aria-pressed={explicit?.leagueId === league.leagueId} onClick={() => onChange({ leagueId: league.leagueId, leagueTitle: league.title })}>
                {league.title}
              </button>
            ))}
            <button type="button" className="chip" aria-expanded={other} onClick={() => setOther((value) => !value)}>
              その他のリーグ
            </button>
          </div>
          {other ? <LeaguePicker onPick={(picked) => picked.kind === 'league' && onChange({ leagueId: picked.id, leagueTitle: picked.title })} /> : null}
          {explicit ? (
            <div className="row wrap" style={{ gap: 8 }}>
              <label className="field">
                <span>基準のシーズン</span>
                <select value={season ?? ''} disabled={seasons.kind !== 'ready'} onChange={(event) => onChange({ leagueId: explicit.leagueId, leagueTitle: explicit.leagueTitle, tournamentId: event.target.value })}>
                  {seasons.kind === 'ready' ? (
                    seasons.value.map((entry) => (
                      <option key={entry.tournamentId} value={entry.tournamentId}>
                        {entry.title}
                        {seasonSuffix(entry)}
                      </option>
                    ))
                  ) : (
                    <option value="">{seasons.kind === 'error' ? '取得エラー' : '読み込み中…'}</option>
                  )}
                </select>
              </label>
              <label className="field">
                <span>チーム</span>
                <select
                  value={explicit.teamId ?? ''}
                  disabled={teams.kind !== 'ready' || !season}
                  data-testid="analytics-team-select"
                  onChange={(event) => {
                    const picked = teams.kind === 'ready' ? teams.list.find((entry) => entry.id === event.target.value) : undefined;
                    onChange({ leagueId: explicit.leagueId, leagueTitle: explicit.leagueTitle, ...(season ? { tournamentId: season } : {}), ...(picked ? { teamId: picked.id, teamName: picked.name } : {}) });
                  }}
                >
                  <option value="">{teams.kind === 'ready' ? 'チームを選択…' : teams.kind === 'error' ? '取得エラー' : '読み込み中…'}</option>
                  {teams.kind === 'ready'
                    ? teams.list.map((entry) => (
                        <option key={entry.id} value={entry.id}>
                          {entry.name}
                        </option>
                      ))
                    : null}
                </select>
              </label>
            </div>
          ) : null}
          {explicit && ownTeam ? (
            <button type="button" className="btn small" onClick={() => onChange(undefined)}>
              所属チーム ({ownTeam}) に戻す
            </button>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

/** What the game-kind switch adds to both views. Optional so the views also render on their own (tests). */
export interface RoleViewProps {
  scope: GameScope;
  adoption: SeasonAdoption[];
  games: GamesState;
  detail: DetailState & DetailControls;
  /** The team view's leg read of the shown team (シングルス / ダブルス). */
  teamDetail?: TeamDetailState;
  /** ⑨ 本人照合: who is who across the period, and the controls to undo / confirm a join. */
  identity?: { links: PeriodLinks; controls: IdentityControls };
}

export interface TeamViewProps {
  team: NonNullable<ReturnType<typeof useAppStore>['activeTeam']>;
  players: ReturnType<typeof useAppStore>['teamPlayers'];
  load: NonNullable<ReturnType<typeof usePeriodLoad>['load']>;
  baseTournamentId: string;
  role?: RoleViewProps;
}
