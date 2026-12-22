import { useEffect, useMemo, useState } from 'react';
import { Sheet } from '../../../components/ui';
import type { MatchesApi } from '../api';
import { MIN_SAMPLE, playerForms, pooledRate } from '../insights';
import type { PlayerThrowStats } from '../playerCard';
import { playerGames, playerThrowStats } from '../playerCard';
import type { ThrowLeg } from '../parse';
import type { SeasonData } from './useMatchContext';
import { formatRate, seasonGamesGap, useFollowed } from './useMatchContext';
import { followStateOf } from '../watchSettings';

/**
 * 選手カード: one player's season on one sheet — the Singles 01 average game by game, 100+ and
 * 180 visits, finishing chances (上がり圏), the highest checkout, the fewest darts in a singles
 * leg, the win rate by kind — and, for a registered team, the way into the next order.
 *
 * The throws of the player's 01 games are read on opening (memoised, three at a time).
 */

const STRUCTURE_LABEL: Record<string, string> = { SINGLES: 'Singles', DOUBLES: 'Doubles', TRIOS: 'Trios', GALLON: 'Gallon', TEAM: 'Team', UNKNOWN: '不明' };
const PARALLEL = 3;

type Throws = { kind: 'loading'; done: number; total: number } | { kind: 'ready'; key: string; stats: PlayerThrowStats; failed: number };

export function PlayerCard({
  oid,
  name,
  teamId,
  data,
  api,
  orderTeamName,
  onOrder,
  onTeam,
  onClose,
  onPage,
  extra,
}: {
  oid: string;
  name: string;
  teamId: string | null;
  data: SeasonData;
  api: MatchesApi;
  /** Set when the player's team is registered: the button opens its next order. */
  orderTeamName: string | null;
  onOrder: () => void;
  onTeam: (teamId: string) => void;
  onClose: () => void;
  /** 選手ページ (前回の試合・推移・履歴) を開く。 */
  onPage?: () => void;
  /** 既存の成績の下に足す欄 (Elo+ 指標)。 */
  extra?: React.ReactNode;
}): React.JSX.Element {
  // 試合一覧がシーズンの全試合でないあいだは、一部の試合から通算を出さない (投擲記録も読まない)。
  const gap = seasonGamesGap(data);
  const games = useMemo(() => (gap ? [] : playerGames(data.games, oid)), [gap, data.games, oid]);
  const zeroOne = games.filter((game) => game.matchType === '01');
  const form = useMemo(() => (teamId && !gap ? playerForms(data.season, data.games, teamId).find((entry) => entry.oid === oid) ?? null : null), [data, gap, teamId, oid]);
  const trend = games.filter((game) => game.singlesAverage !== null).map((game) => game.singlesAverage!);
  // Season 3DA = Σ points × 3 ÷ Σ darts of the singles 01 games (n01's own definition), not the
  // mean of the game averages: a short game must not weigh as much as a long one.
  const season = pooledRate(games.flatMap((game) => (game.singlesPair ? [game.singlesPair] : [])));
  // 対象の試合 (mid の並び) が変わったら読み直す: 件数が同じでも別の試合なら古い集計を残さない。
  const throwsKey = zeroOne.map((game) => game.mid).join(',');
  const [throws, setThrows] = useState<Throws>({ kind: 'loading', done: 0, total: zeroOne.length });

  useEffect(() => {
    let alive = true;
    const entries: { game: (typeof zeroOne)[number]; legs: ThrowLeg[] }[] = [];
    let failed = 0;
    let done = 0;
    let next = 0;
    setThrows({ kind: 'loading', done: 0, total: zeroOne.length });
    const worker = async (): Promise<void> => {
      while (alive && next < zeroOne.length) {
        const game = zeroOne[next++];
        try {
          const { legs } = await api.throws(game.mid, null, { finished: true });
          // 終了した試合に Leg の記録がない応答は、読めなかった試合として数える (0 として集計しない)。
          if (legs.length) entries.push({ game, legs });
          else failed += 1;
        } catch {
          failed += 1;
        }
        done += 1;
        if (alive) setThrows({ kind: 'loading', done, total: zeroOne.length });
      }
    };
    void Promise.all(Array.from({ length: Math.min(PARALLEL, zeroOne.length) }, worker)).then(() => {
      if (alive) setThrows({ kind: 'ready', key: throwsKey, stats: playerThrowStats(entries), failed });
    });
    return () => {
      alive = false;
    };
  }, [api, oid, throwsKey]);

  const followed = useFollowed();
  const teamName = teamId ? (data.season.teams.get(teamId) ?? null) : null;
  const ref = { league: data.season.leagueId ?? '', season: data.season.tournamentId, oid, team: teamId };
  // 選手ページと同じ照合: 同じ名前の別の選手として登録済みなら、ここからは追加も解除もしない。
  const follow = followStateOf(followed.list, name, ref, teamName);
  const following = follow.state === 'following';
  // 一部の試合の投擲記録しか読めなかったときは、その分だけの集計を出さない (読めなかった数は下に出す)。
  // 今の対象の試合 (throwsKey) の結果だけを使う: 対象が変わった直後の描画に前の集計を出さない。
  const ready = throws.kind === 'ready' && throws.key === throwsKey ? throws : null;
  const stats = ready && ready.failed === 0 ? ready.stats : null;
  /** 集計中は「…」、一部の試合しかない・記録を読めなかったときは「—」(0 は出さない)。 */
  const unread = gap || ready ? '—' : '…';
  const pct = (part: number, whole: number): string => (whole > 0 ? `${Math.round((part / whole) * 100)}%` : '—');

  return (
    <Sheet title={name} onClose={onClose}>
      <div className="player-card" data-testid="player-card">
        <p className="small-text">
          {teamId ? (
            <button type="button" className="linklike" onClick={() => onTeam(teamId)}>
              {data.season.teams.get(teamId) ?? teamId}
            </button>
          ) : null}
          {teamId ? ' ・ ' : ''}
          {data.season.title}{gap ? '' : ` ${games.length} 試合`}
        </p>
        {follow.state === 'ambiguous' ? (
          <p className="small-text muted" data-testid="card-follow-ambiguous">
            同じ名前の注目選手 (所属 {follow.entry?.team ?? '不明'}) が登録済みです。別人の可能性があるため、ここからは変更しません。
          </p>
        ) : (
          <button
            type="button"
            className={`btn small follow${following ? ' on' : ''}`}
            aria-pressed={following}
            disabled={!following && followed.full}
            onClick={() => followed.toggle(name, teamName, data.season.leagueId ? ref : undefined)}
          >
            <span aria-hidden="true">{following ? '★' : '☆'}</span> {following ? '注目選手から外す' : '注目選手に追加'}
          </button>
        )}

        {onPage ? (
          <button type="button" className="btn small primary" onClick={onPage} data-testid="open-player-page">
            選手ページを開く (直近の試合・推移)
          </button>
        ) : null}

        {gap ? (
          <p className="small-text muted" data-testid="player-card-games-note">
            {gap}試合ごとの集計 (平均・100+ など) は表示できません。公式スタッツは選手ページで見られます。
          </p>
        ) : null}

        <div className="pc-top">
          <div>
            <span className="muted small-text">Singles 01 平均{gap ? '' : ` (${trend.length} 試合)`}</span>
            <div className="pc-big">{gap ? '—' : formatRate(season)}</div>
          </div>
          <Sparkline values={trend} />
        </div>

        {throws.kind === 'loading' && !gap ? (
          <p className="muted small-text" role="status">
            投擲記録を集計中… ({throws.done}/{throws.total})
          </p>
        ) : null}
        <dl className="pc-grid">
          <div>
            <dt>100+ の割合</dt>
            <dd>{stats && !gap ? pct(stats.ton, stats.visits) : unread}</dd>
          </div>
          <div>
            <dt>上がり圏</dt>
            <dd>
              {stats && !gap ? (
                <>
                  {stats.finished}/{stats.chances} <span className="muted">({pct(stats.finished, stats.chances)})</span>
                </>
              ) : (
                unread
              )}
            </dd>
          </div>
          <div>
            <dt>180</dt>
            <dd>{stats && !gap ? stats.ton80 : unread}</dd>
          </div>
          <div>
            <dt>High Out</dt>
            <dd>{stats && !gap ? (stats.highOut ?? '—') : unread}</dd>
          </div>
          <div className="wide">
            <dt>最短 Leg (Singles)</dt>
            <dd>{stats && !gap ? (stats.bestLegs.length ? stats.bestLegs.map((entry) => `${entry.darts} 本 (${entry.start})`).join(' ・ ') : '—') : unread}</dd>
          </div>
        </dl>

        {form && Object.keys(form.byStructure).length ? (
          <>
            <h3 className="section-mini">種別ごとの勝率</h3>
            <dl className="pc-grid">
              {Object.entries(form.byStructure).map(([kind, record]) => (
                <div key={kind}>
                  <dt>{STRUCTURE_LABEL[kind] ?? kind}</dt>
                  <dd>
                    {record.wins}-{record.games - record.wins}{' '}
                    <span className="muted">
                      ({Math.round((record.wins / record.games) * 100)}%{record.games < MIN_SAMPLE ? '・参考' : ''})
                    </span>
                  </dd>
                </div>
              ))}
            </dl>
            {form.notes.map((note) => (
              <p key={note} className="muted small-text">
                {note}
              </p>
            ))}
          </>
        ) : null}

        {extra}

        {orderTeamName ? (
          <button type="button" className="btn primary" onClick={onOrder}>
            {orderTeamName} の次戦オーダーを作る
          </button>
        ) : (
          <p className="muted small-text">チームを登録すると、ここから次戦のオーダー作成に進めます。</p>
        )}

        <p className="muted small-text">
          League Order が n01 の記録から集計。平均は n01 の各試合の合計の通算 (Σ得点 × 3 ÷ Σダーツ数) で、100+・上がり圏・180・High Out・最短 Leg は{gap ? '' : ` ${stats?.games ?? zeroOne.length} 試合の`}投擲記録から (ブル決着の Leg を除く)。上がり圏はラウンド単位 (n01 はダブルへの本数を記録しないため)。
          {ready?.failed ? ` ${ready.failed} 試合の記録を読めませんでした。` : ''}
          {stats && stats.ambiguous ? ` 同じ名前の選手がいて投げた人を判別できないラウンド ${stats.ambiguous} 件は、誰の成績にも数えていません。` : ''}
        </p>
      </div>
    </Sheet>
  );
}

export function Sparkline({ values, label = 'Singles 01 平均の推移', breaks = [] }: { values: number[]; label?: string; /** 区切り線を引く点の添字 (シーズンの境界など)。 */ breaks?: number[] }): React.JSX.Element | null {
  if (values.length < 2) return null;
  const W = 150;
  const H = 46;
  const lo = Math.min(...values);
  const hi = Math.max(...values);
  const span = hi - lo || 1;
  const x = (i: number): number => 4 + ((W - 8) * i) / (values.length - 1);
  const y = (v: number): number => 6 + ((H - 12) * (hi - v)) / span;
  const line = values.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ');
  return (
    <svg className="pc-spark" viewBox={`0 0 ${W} ${H}`} width={W} height={H} role="img" aria-label={`${label} (試合順): ${values[0].toFixed(2)} から ${values[values.length - 1].toFixed(2)}、最高 ${hi.toFixed(2)}`}>
      {breaks.map((i) => (
        <line key={i} x1={x(i)} x2={x(i)} y1={2} y2={H - 2} className="break" />
      ))}
      <polygon points={`${x(0)},${H - 2} ${line} ${x(values.length - 1)},${H - 2}`} className="area" />
      <polyline points={line} fill="none" className="stroke" />
      <circle cx={x(values.length - 1)} cy={y(values[values.length - 1])} r={3.5} className="end" />
    </svg>
  );
}
