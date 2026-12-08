import { useEffect, useMemo, useState } from 'react';
import { Card } from '../../../components/ui';
import { Icon } from '../../../components/icons';
import { useAppStore } from '../../../state/appStore';
import { describeN01Error } from '../../../integrations/n01/client';
import { normalizeName } from '../../../domain/n01/names';
import type { PlayerRef } from '../../../domain/types';
import type { GameList, MatchesApi } from '../api';
import { pooledRate } from '../insights';
import { playerGames } from '../playerCard';
import { KIND_LABEL, playerHistory, seasonCoverage, unmatchedRows } from '../playerHistory';
import type { Appearance } from '../playerHistory';
import { followStateOf } from '../watchSettings';
import { officialPlayerFigures, playerSeasonFigures, projectSeasons } from '../../analytics/projection';
import type { SlotEvidence } from '../../analytics/gameKind';
import { teamDivision } from '../parse';
import type { PlayerFigure } from '../../analytics/projection';
import { defaultServices, usePeriodLoad } from '../../analytics/ui/usePeriodLoad';
import { useGamesLoad } from '../../analytics/ui/useRoleData';
import type { SeasonData } from './useMatchContext';
import { formatRate, seasonGamesGap, seasonStatsSource, useFollowed, usePlayerStats } from './useMatchContext';
import { Sparkline } from './PlayerCard';
import { CopyLink } from './CopyLink';

/**
 * 選手ページ (2026-11-30): 選手カードの先にある、1 シーズンの 1 選手のページ。上から
 * 1. 選手情報 2. 今季の成績 (n01 公式の選手集計) 3. 直近の出場 4. 推移と履歴。
 *
 * 本人は「シーズン + メンバー ID (`oid`)」で決める (名前では決めない)。同じ名前の別の選手は候補として
 * 所属と一緒に見せ、どちらかに寄せることはしない。直近の出場は新しい順の一覧で確かめる
 * (`MatchesApi.teamGamesNewest`)。確かめきれないときは、確認できた範囲と理由を出す。
 */

const HISTORY_STEP = 20;

export function PlayerPage({
  data,
  api,
  leagueId,
  leagueTitle,
  oid,
  linkTeam,
  shareUrl,
  onBack,
  onGame,
  onPlayer,
  onSearch,
}: {
  data: SeasonData;
  api: MatchesApi;
  leagueId: string;
  leagueTitle: string;
  oid: string;
  /** リンクにあった所属 (`e`)。シーズンの記録と食い違えば記録を優先し、その旨を出す。 */
  linkTeam: string | null;
  shareUrl: string;
  onBack: () => void;
  onGame: (mid: string, title: string) => void;
  onPlayer: (oid: string, teamId: string | null) => void;
  onSearch: () => void;
}): React.JSX.Element {
  const season = data.season;
  const source = useMemo(() => seasonStatsSource(season), [season]);
  const stats = usePlayerStats(api, season.tournamentId, true, source);
  // 今季の 3DA・First 9・Leg 勝率: 分析の「01全体」と同じ判定・集計 (Cricket を含む季は 01 のゲームから数え直す)。
  const services = useMemo(() => defaultServices(), []);
  const periodRequest = useMemo(() => ({ mode: 'specified' as const, currentTournamentId: season.tournamentId, specifiedTournamentId: season.tournamentId }), [season.tournamentId]);
  const period = usePeriodLoad(services, leagueId, periodRequest, 0);
  const periodLoad = period.status === 'done' && period.loadKey === period.requestKey ? period.load : null;
  const periodGames = useGamesLoad(services, periodLoad, 'all01', 0);
  const figures = useMemo(() => {
    if (!periodLoad || !periodLoad.seasons.some((entry) => entry.tournamentId === season.tournamentId)) return null;
    const projection = projectSeasons(periodLoad.seasons, 'all01', { games: periodGames.load?.games ?? new Map(), failed: periodGames.load?.failed ?? new Set(), pending: periodGames.load?.pending });
    return playerSeasonFigures(projection, season.tournamentId, oid, periodLoad.seasons);
  }, [periodLoad, periodGames.load, season.tournamentId, oid]);
  // 分析の読み込みでこの季を使えない (対象外の季・チーム集計の取得失敗など) ときは、シーズンのゲーム枠の構成で採否を決め、
  // 観戦で取得済みの公式の選手行を使う (分析の集計の成否に、公開選手ページの公式値を巻き込まない)。
  const [slots, setSlots] = useState<{ tdid: string; value: SlotEvidence[] | 'error' } | null>(null);
  const needFallback = !!periodLoad && !figures;
  useEffect(() => {
    if (!needFallback) return;
    const controller = new AbortController();
    const tdid = season.tournamentId;
    services
      .createApi(controller.signal)
      .slotEvidence(tdid)
      .then((value) => setSlots({ tdid, value }))
      .catch(() => !controller.signal.aborted && setSlots({ tdid, value: 'error' }));
    return () => controller.abort();
  }, [needFallback, services, season.tournamentId]);
  const statsRowForFallback = stats.kind === 'ready' ? (stats.value.find((entry) => entry.oid === oid) ?? null) : null;
  const fallback =
    needFallback && slots?.tdid === season.tournamentId && slots.value !== 'error' && stats.kind === 'ready'
      ? officialPlayerFigures(
          statsRowForFallback?.line ?? null,
          slots.value,
          season.divisions.map((division) => division.index),
          statsRowForFallback?.divisionIndex ?? (statsRowForFallback?.teamId ? teamDivision(season, statsRowForFallback.teamId) : null),
          // 読めた試合に Cricket があれば、枠の判定より実際の種別を優先 (Leg を 01 として出さない)。
          data.games.some((game) => game.matchType === 'cricket'),
        )
      : null;
  const shownFigures = figures ?? fallback;
  const figuresNote = (period.status === 'loading' && !periodLoad) || (needFallback && !fallback && slots?.value !== 'error' && stats.kind !== 'error') ? '読み込み中…' : !shownFigures ? '—' : null;
  // 値を出せない理由 (分析の対象外のシーズン・取得失敗)。0 や公式の混在値では埋めない。
  const figuresReason = !figures && periodLoad
    ? (periodLoad.skipped.find((entry) => entry.tournamentId === season.tournamentId)?.reason ??
      periodLoad.failures.find((entry) => entry.tournamentId === season.tournamentId)?.reason ??
      periodLoad.listError?.reason ??
      '集計を取得できませんでした') + (fallback ? '。n01 公式の選手スタッツから、シーズンのゲーム枠で 01 と確かめられる値だけを表示しています' : '')
    : null;
  const row = stats.kind === 'ready' ? (stats.value.find((entry) => entry.oid === oid) ?? null) : null;
  // 名簿 (チーム戦のシーズン): 成績の行がない選手 (未出場・記録なし) も、名簿の ID で本人と分かる。
  const [roster, setRoster] = useState<{ tdid: string; state: 'loading' | 'error' | Map<string, { name: string; teamId: string | null }> }>({ tdid: season.tournamentId, state: 'loading' });
  useEffect(() => {
    let alive = true;
    const tdid = season.tournamentId;
    setRoster({ tdid, state: 'loading' });
    if (!season.teamGames) {
      setRoster({ tdid, state: new Map() });
      return;
    }
    api
      .roster(tdid)
      .then((list) => alive && setRoster({ tdid, state: new Map(list.map((entry) => [entry.oid, { name: entry.name, teamId: entry.teamId ?? null }])) }))
      .catch(() => alive && setRoster({ tdid, state: 'error' }));
    return () => {
      alive = false;
    };
  }, [api, season.tournamentId, season.teamGames]);
  const rosterState = roster.tdid === season.tournamentId ? roster.state : 'loading';
  const fromRoster = rosterState instanceof Map ? (rosterState.get(oid) ?? null) : null;

  // 新しい順の一覧は、読んだ条件 (シーズン・所属) と一緒に持つ: 条件が変わったあとの古い応答を、新しい条件のものとして使わない。
  const [newestRead, setNewestRead] = useState<{ tdid: string; team: string | null; result: (GameList & { failedAfter?: string }) | 'failed'; error: string | null } | null>(null);
  // 新しい順の一覧を読むときのチーム: その一覧自身から決めたもの以外 (決め直して読み直しを繰り返さない)。
  const seasonGamesTeam = useMemo(() => {
    for (const game of data.games) for (const side of game.sides) if (side.members.some((entry) => entry.oid === oid)) return side.teamId || null;
    return null;
  }, [data.games, oid]);
  const fetchTeam = row?.teamId ?? fromRoster?.teamId ?? seasonGamesTeam ?? linkTeam;
  const newest = newestRead && newestRead.tdid === season.tournamentId && newestRead.team === fetchTeam ? newestRead.result : null;
  const newestError = newest === 'failed' ? (newestRead?.error ?? null) : null;
  // 名前と所属: 成績の行 → 名簿 → このシーズンのゲームの記録 (古い順の一覧・新しい順の一覧) の順に。
  const fromGames = useMemo(() => {
    for (const game of [...data.games, ...(newest && newest !== 'failed' ? newest.games : [])])
      for (const side of game.sides) {
        const member = side.members.find((entry) => entry.oid === oid);
        if (member) return { name: member.name, teamId: side.teamId || null };
      }
    return null;
  }, [data.games, newest, oid]);
  const name = row?.name ?? fromRoster?.name ?? fromGames?.name ?? null;
  // 本人の所属として確かめたもの (成績の行・名簿・試合の記録)。共有リンクの所属 (`e`) は確認の代わりにしない。
  const confirmedTeam = row?.teamId ?? fromRoster?.teamId ?? fromGames?.teamId ?? null;
  const teamId = confirmedTeam ?? linkTeam;
  const teamName = teamId ? (season.teams.get(teamId) ?? null) : null;

  useEffect(() => {
    let alive = true;
    const tdid = season.tournamentId;
    const team = fetchTeam;
    // 季や選手を変えたあとに遅れて返った応答は、いま表示中の選手に書き込まない (`alive` と、読んだ条件の照合)。
    api
      .teamGamesNewest(tdid, team)
      .then((list) => alive && setNewestRead({ tdid, team, result: list, error: null }))
      .catch((error) => alive && setNewestRead({ tdid, team, result: 'failed', error: describeN01Error(error) }));
    return () => {
      alive = false;
    };
  }, [api, season.tournamentId, fetchTeam]);
  const history = useMemo(
    () => playerHistory(season, oid, { team: confirmedTeam, season: { games: data.games, truncated: data.truncated, unsure: data.unsureGames, unreadable: data.unreadableGames, pending: data.pending, error: data.gamesError }, newest }),
    [season, oid, confirmedTeam, data.games, data.truncated, data.unsureGames, data.unreadableGames, data.pending, data.gamesError, newest],
  );
  const singles = useMemo(() => {
    const games = playerGames(history.appearances.length ? [...data.games, ...(newest && newest !== 'failed' ? newest.games : [])] : data.games, oid);
    const unique = [...new Map(games.map((game) => [game.mid, game])).values()].sort((a, b) => (a.startTime ?? 0) - (b.startTime ?? 0));
    return { trend: unique.filter((game) => game.singlesAverage !== null).map((game) => game.singlesAverage!), season: pooledRate(unique.flatMap((game) => (game.singlesPair ? [game.singlesPair] : []))), games: unique.filter((game) => game.singlesPair).length };
  }, [data.games, newest, oid, history.appearances.length]);
  // 今季の全ゲームを読めたか (最新の確認とは別): 新しい順のチーム一覧を最後まで読めたか、古い順の一覧が上限内。
  // どちらも上限・失敗なら、その間の試合が欠けうる。
  // 投順 (order) が欠けた行: 本人の所属側にあれば、本人が出たかを照合できない。
  const unattributed = useMemo(() => {
    const rows = new Map([...data.games, ...(newest && newest !== 'failed' ? newest.games : [])].map((game) => [game.mid, game]));
    return unmatchedRows([...rows.values()], oid, confirmedTeam).length;
  }, [data.games, newest, confirmedTeam, oid]);
  const coverage = seasonCoverage({ pending: data.pending, error: data.gamesError, truncated: data.truncated, unsure: data.unsureGames, unreadable: data.unreadableGames }, newest, { readTeam: fetchTeam, playerTeam: confirmedTeam }, unattributed);
  const seasonComplete = coverage.complete;
  // シーズン一覧が打ち切り・失敗・読み込み中で、新しい順の一覧でも今季を確かめられないときは、
  // Singles 01 平均と推移を一部の試合から出さない (読めない行・同時刻の境目は従来どおり参考値として出す)。
  const listGap = seasonComplete ? null : seasonGamesGap(data);
  const sameName = useMemo(() => {
    if (stats.kind !== 'ready' || !name) return [];
    const key = normalizeName(name);
    return stats.value.filter((entry) => entry.oid !== oid && normalizeName(entry.name) === key);
  }, [stats, name, oid]);
  const [shown, setShown] = useState(HISTORY_STEP);

  const found = name !== null;
  if (!found) {
    // 照合中 / 確認できない (取得失敗・一部だけ) / 見つからない (すべて読めて、どこにもない) を分ける。
    const checking = stats.kind === 'loading' || rosterState === 'loading' || newest === null || !!data.pending;
    const incomplete =
      stats.kind === 'error' ||
      rosterState === 'error' ||
      newest === 'failed' ||
      (newest !== null && (newest.truncated || newest.unsure || newest.unreadable > 0)) ||
      data.truncated ||
      !!data.gamesError ||
      !!data.unsureGames ||
      data.unreadableGames > 0;
    return (
      <div className="player-page" data-testid="player-page">
        <BackButton onBack={onBack} />
        {checking ? (
          <p className="muted small-text" role="status">
            <span className="spinner" aria-hidden="true" /> 選手を確認しています…
          </p>
        ) : (
          <Card kicker="PLAYER" title={incomplete ? '選手を確認できません' : '選手が見つかりません'}>
            <p className="small-text" data-testid={incomplete ? 'player-unconfirmed' : 'player-missing'}>
              {incomplete
                ? `${season.title} の記録を一部しか読めなかったため、この選手 (ID ${oid}) を確認できませんでした。時間をおいて開き直すか、選手名で検索してください。`
                : `${season.title} に、この選手 (ID ${oid}) の記録がありません。リンクが古い、別のシーズンの選手、または非公開の可能性があります。`}
              {stats.kind === 'error' ? ` 選手成績の取得エラー: ${stats.message}` : ''}
              {newestError ? ` 試合一覧の取得エラー: ${newestError}` : ''}
            </p>
            <button type="button" className="btn primary" onClick={onSearch}>
              選手名で検索する
            </button>
          </Card>
        )}
      </div>
    );
  }

  const ref: PlayerRef = { league: leagueId, season: season.tournamentId, oid, team: teamId };

  const latest = history.latest;

  return (
    <div className="player-page" data-testid="player-page">
      <BackButton onBack={onBack} />
      <section className="player-page-head" aria-labelledby="player-page-name">
        <span className="kicker">PLAYER</span>
        <h2 id="player-page-name" className="player-page-name">
          {name}
        </h2>
        <p className="small-text" data-testid="player-page-scope">
          {teamName ?? '所属不明'} ・ {leagueTitle} ・ {season.title}
        </p>
        {linkTeam && teamId && linkTeam !== teamId ? <p className="small-text muted">リンクの所属と、このシーズンの記録の所属が違うため、記録の所属を表示しています。</p> : null}
        {sameName.length ? (
          <div className="notice info small-text" data-testid="same-name">
            <Icon name="alert" size={16} />
            <span className="grow">
              同じ名前の選手が {season.title} に他に {sameName.length} 人います (別人として扱います):{' '}
              {sameName.map((entry, index) => (
                <span key={entry.oid}>
                  {index > 0 ? '・' : ''}
                  <button type="button" className="linklike" onClick={() => onPlayer(entry.oid, entry.teamId)}>
                    {entry.teamId ? (season.teams.get(entry.teamId) ?? entry.teamId) : '所属不明'}
                  </button>
                </span>
              ))}
            </span>
          </div>
        ) : null}
        <PlayerActions name={name} teamName={teamName} ref_={ref} leagueTitle={leagueTitle} seasonTitle={season.title} shareUrl={shareUrl} />
      </section>

      <Card kicker="SEASON" title="今季の成績">
        <p className="small-text muted" style={{ marginTop: 0 }}>
          対象: {season.title} ・ 01 のゲーム (Cricket は含みません)
        </p>
        <dl className="pc-grid" data-testid="player-season-stats">
          <FigureCell label="3DA" figure={shownFigures?.avg ?? null} note={figuresNote} unit="本" />
          <FigureCell label="First 9" figure={shownFigures?.first9 ?? null} note={figuresNote} unit="本" />
          <FigureCell label="01 Leg 勝率" figure={shownFigures?.leg ?? null} note={figuresNote} percent />
          <div>
            <dt>Singles 01 平均</dt>
            <dd>
              {listGap ? (
                <>
                  — <span className="muted small-text">({listGap})</span>
                </>
              ) : (
                <>
                  {formatRate(singles.season)} <span className="muted small-text">({singles.games} 試合{seasonComplete ? '' : '・取得範囲の参考値'})</span>
                </>
              )}
            </dd>
          </div>
        </dl>
        {figuresReason ? (
          <p className="small-text muted" data-testid="player-figures-reason">
            分析の集計を使えません: {figuresReason}
          </p>
        ) : null}
        <p className="tiny muted">
          出典: 3DA・First 9・01 Leg 勝率は、分析の「01全体」と同じ集計です。01 だけのシーズンは n01 公式の選手スタッツ、Cricket を含むシーズンの Leg は 01 のゲーム記録から数え直し、確定できなければ「—」(0 ではありません)。各値の下に、公式値か数え直しかを示します。Singles 01 平均は League Order がシングルス 01 のゲーム記録から集計 (Σ得点 × 3 ÷ Σダーツ数)。
        </p>
      </Card>

      <Card kicker="LATEST" title="直近の出場">
        {latest ? (
          <AppearanceButton entry={latest} onGame={onGame} testId="player-latest" />
        ) : history.state === 'none' ? (
          <p className="small-text">このシーズンに、終了した出場はまだありません{history.inProgress ? ` (進行中 ${history.inProgress} 件)` : ''}。</p>
        ) : (
          <p className="small-text muted">{newest === null ? '確認しています…' : '確認できた範囲に出場はありません。'}</p>
        )}
        <LatestNote state={history.state} reasons={history.reasons} error={newestError} inProgress={history.inProgress} hasLatest={!!latest} />
      </Card>

      <Card kicker="HISTORY" title="推移と履歴">
        <div className="pc-top">
          <div>
            <span className="muted small-text">Singles 01 平均の推移{listGap ? '' : ` (古い順・${singles.trend.length} 試合)`}</span>
          </div>
          {listGap ? null : <Sparkline values={singles.trend} />}
        </div>
        {listGap ? (
          <p className="small-text muted" data-testid="player-trend-note">
            — {listGap}
          </p>
        ) : singles.trend.length < 2 ? (
          <p className="small-text muted">推移はシングルス 01 の 2 試合以上で表示します。</p>
        ) : null}
        <ol className="player-history" data-testid="player-history">
          {history.appearances.slice(0, shown).map((entry) => (
            <li key={entry.mid}>
              <AppearanceButton entry={entry} onGame={onGame} />
            </li>
          ))}
        </ol>
        {history.appearances.length > shown ? (
          <button type="button" className="btn small" onClick={() => setShown((n) => n + HISTORY_STEP)}>
            さらに表示 (残り {history.appearances.length - shown} 件)
          </button>
        ) : null}
        {seasonComplete ? null : (
          <div className="small-text muted" data-testid="history-incomplete">
            <p style={{ margin: '6px 0 2px' }}>{listGap ? '履歴は' : '履歴と Singles 01 平均は、'}取得範囲の参考値です (今季のすべての試合を確認できていません)。</p>
            <ul className="plain-list tiny">
              {coverage.reasons.map((reason) => (
                <li key={reason}>{reason}</li>
              ))}
            </ul>
          </div>
        )}
        <p className="tiny muted">新しい順。ゲームを押すと試合の詳細を開きます。ダブルス等はチーム側の値なので、個人の成績は表示しません。</p>
      </Card>
    </div>
  );
}

const ADOPTION_TEXT: Record<string, string> = { official: 'n01 公式', recomputed: '01 のゲーム記録から数え直し', excluded: '確定できません', unavailable: '確定できません', players: '一部の選手のみ' };

function FigureCell({ label, figure, note, unit, percent = false }: { label: string; figure: PlayerFigure | null; note: string | null; unit?: string; percent?: boolean }): React.JSX.Element {
  const state = figure?.adoption?.state;
  const text = note ?? (figure?.value === null || figure?.value === undefined ? '—' : percent ? `${figure.value.toFixed(1)}%` : formatRate(figure.value));
  const count = figure && figure.value !== null ? (percent ? `${figure.won}/${figure.played} Leg` : figure.darts ? `${figure.darts} ${unit}` : null) : null;
  return (
    <div>
      <dt>{label}</dt>
      <dd>
        {text} {count ? <span className="muted small-text">({count})</span> : null}
        {state && !note ? (
          <span className="muted tiny" style={{ display: 'block' }} title={figure?.adoption?.reason}>
            {ADOPTION_TEXT[state] ?? state}
          </span>
        ) : null}
        {!note && figure?.heldReason ? (
          <span className="muted tiny" style={{ display: 'block' }} data-testid="figure-reason">
            {figure.heldReason}
          </span>
        ) : null}
      </dd>
    </div>
  );
}

function BackButton({ onBack }: { onBack: () => void }): React.JSX.Element {
  return (
    <button type="button" className="btn ghost small" onClick={onBack} data-testid="player-page-back">
      <Icon name="chevronLeft" size={16} /> 戻る
    </button>
  );
}

function dateOf(startTime: number | null): string {
  if (startTime === null) return '日付不明';
  const date = new Date(startTime * 1000);
  return `${date.getFullYear()}/${date.getMonth() + 1}/${date.getDate()}`;
}

function AppearanceButton({ entry, onGame, testId }: { entry: Appearance; onGame: (mid: string, title: string) => void; testId?: string }): React.JSX.Element {
  const result = entry.result === 'win' ? '勝' : entry.result === 'loss' ? '負' : '—';
  return (
    <button type="button" className="appearance" onClick={() => onGame(entry.mid, entry.title)} data-testid={testId ?? 'player-appearance'}>
      <span className="appearance-date">{dateOf(entry.startTime)}</span>
      <span className="appearance-main">
        <span className="appearance-vs">vs {entry.opponent}</span>
        <span className="appearance-meta small-text muted">
          {KIND_LABEL[entry.kind]}
          {entry.matchType === 'cricket' ? ' (Cricket)' : ''}
          {entry.legs ? ` ・ ${entry.legs[0]}-${entry.legs[1]}` : ''}
          {entry.kind === 'SINGLES' && entry.matchType === '01' ? ` ・ 平均 ${formatRate(entry.singlesAverage)}` : entry.kind !== 'SINGLES' ? ' ・ 個人成績なし' : ''}
        </span>
      </span>
      <span className={`appearance-result ${entry.result ?? 'none'}`} aria-label={entry.result === 'win' ? '勝ち' : entry.result === 'loss' ? '負け' : '勝敗不明'}>
        {result}
      </span>
    </button>
  );
}

function LatestNote({ state, reasons, error, inProgress, hasLatest }: { state: string; reasons: string[]; error: string | null; inProgress: number; hasLatest: boolean }): React.JSX.Element | null {
  if (state === 'confirmed')
    return (
      <p className="tiny muted" data-testid="latest-state">
        n01 の一覧を新しい順に確認した最新の終了ゲームです{inProgress ? ` (進行中 ${inProgress} 件は含みません)` : ''}。
      </p>
    );
  if (state === 'none') return null;
  return (
    <div className="small-text" data-testid="latest-state">
      <p className="muted" style={{ margin: '6px 0 2px' }}>
        {hasLatest ? '確認できた範囲での最新です。' : ''}
        {error ? ` 取得エラー: ${error}` : ''}
      </p>
      <ul className="plain-list tiny muted">
        {reasons.map((reason) => (
          <li key={reason}>{reason}</li>
        ))}
      </ul>
    </div>
  );
}

function PlayerActions({ name, teamName, ref_, leagueTitle, seasonTitle, shareUrl }: { name: string; teamName: string | null; ref_: PlayerRef; leagueTitle: string; seasonTitle: string; shareUrl: string }): React.JSX.Element {
  const store = useAppStore();
  const followed = useFollowed();
  const me = store.settings.me;
  const isMe = !!me && me.season === ref_.season && me.oid === ref_.oid;
  const follow = followStateOf(followed.list, name, ref_, teamName);
  const saveMe = (): void => store.updateSettings({ me: { ...ref_, name, teamName, leagueTitle, seasonTitle } });
  return (
    <div className="player-actions" data-testid="player-actions">
      <div className="row wrap" style={{ gap: 8 }}>
        {isMe ? (
          <button type="button" className="btn small" onClick={() => store.updateSettings({ me: undefined })} data-testid="unsave-me">
            自分の保存を解除
          </button>
        ) : (
          <button type="button" className="btn small primary" onClick={saveMe} data-testid="save-me">
            {me ? '自分をこの選手に変更' : '自分として保存'}
          </button>
        )}
        {follow.state === 'ambiguous' ? null : (
          <button
            type="button"
            className={`btn small follow${follow.state === 'following' ? ' on' : ''}`}
            aria-pressed={follow.state === 'following'}
            disabled={follow.state === 'none' && followed.full}
            onClick={() => followed.toggle(name, teamName, ref_)}
          >
            <span aria-hidden="true">{follow.state === 'following' ? '★' : '☆'}</span> {follow.state === 'following' ? '注目選手から外す' : '注目選手に追加'}
          </button>
        )}
        <CopyLink url={shareUrl} label="リンクを共有" />
      </div>
      {isMe ? <p className="tiny muted">この端末の「自分の成績」に保存しています。</p> : me ? <p className="tiny muted">現在の「自分」: {me.name} ({me.teamName ?? '所属不明'} ・ {me.seasonTitle})</p> : null}
      {follow.state === 'ambiguous' && follow.entry ? (
        <p className="small-text notice info" data-testid="follow-ambiguous">
          同じ名前の注目選手が登録済みです (所属 {follow.entry.team ?? '不明'}{follow.entry.ref ? ` ・ 別のシーズンまたは別の選手` : ''})。注目は名前で照合するため、この選手の試合も注目として表示されます。別人の可能性があるので、自動では紐付け直しません。
        </p>
      ) : null}
    </div>
  );
}
