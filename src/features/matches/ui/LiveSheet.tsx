import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { MatchesApi } from '../api';
import type { LiveState, LiveThrow } from '../parse';
import { withLiveLeg } from '../parse';
import { gameStats } from '../gameStats';
import { checkoutCandidates, freshLegChance, legChance, liveEstimateScope, shrunkAverage } from '../checkout';
import { useGameLegs } from './useGameLegs';
import { refreshRouteTable, useRouteTable } from '../routeTable';
import { LegsStatusLine } from './LegsStatusLine';
import { raceChance } from '../probability';
import { CricketGrid, ZeroOneGrid } from './ScoreGrid';
import { FinishChances, RaceChart } from './LegCharts';
import { useFollowLatest } from './useFollowLatest';
import { legDarts, shortName } from './legLabel';
import { useHarimaruHold } from '../../harimaru/useHarimaruLive';

/**
 * The live game the way a darts scoreboard shows it — the layout spectators know from n01's
 * viewer: each player's name right above their own points left (large, the first thing a
 * spectator looks for, so it needs no scrolling) with the legs won between the two, whether the
 * score is being refreshed and when it last changed directly under it, then the score sheet of
 * the leg (Scored / To Go per visit, darts in the middle) and the game's figures.
 *
 * Then what only League Order adds, in two visibly separate blocks:
 * - 実績 (what happened): the thrower's standard route, the race chart, finishing chances, recent
 *   form against the game average, the legs so far, (league cards) n01's season average;
 * - 参考予測 (a model; the leg chance recalibrated on past games, the game chance unchecked): the chance of taking this leg and the game, shown only
 *   where the model applies (`liveEstimateScope`) — otherwise no number at all.
 *
 * Which leg is on is said in words under the score (「Leg 3 進行中」) and in the row of legs below
 * it: one chip per leg, the ended ones with their winner and darts. A tap on an ended leg shows
 * that leg's score sheet in place of the live one — the points left stay live underneath — and
 * one tap returns to the leg in progress.
 *
 * `flip` (リーグの対戦カード): n01 の左側がカードの 2 番目のチーム。計算はすべて n01 の順 (`live` の
 * まま) で行い、描画だけをカードの順 (左から右) に並べる。列 `c` には n01 の side `columns[c]` を描く。
 * それ以外 (セット試合・n01 オンライン観戦) は従来どおり n01 の順。
 *
 * `levels` (league cards) are n01's own season figures of the players in this game, shown under
 * the names: how strong the opponent is, without leaving the scoreboard.
 *
 * The game's legs come from `useGameLegs`, bound to this game's `mid`: figures computed from
 * the legs wait until they are read, and a failed read says so (with a retry) instead of
 * showing another game's legs or a partial game as the whole.
 */

const fmt = (value: number | null, digits = 2): string => (value === null ? '—' : value.toFixed(digits));

/** A player's season figures as n01 counts them (`null` = n01 has none; never shown as 0). */
export interface PlayerLevel {
  /** The season member id, when the name matched exactly one member of the team. */
  oid: string | null;
  name: string;
  teamId: string | null;
  average: number | null;
  legs: number | null;
  legsWon: number | null;
}

export interface LiveSheetStatus {
  text: string;
  tone: 'ok' | 'paused' | 'error' | 'done';
  /** n01's time of the last change, as shown; `null` while none is known. */
  updated: string | null;
}

export function LiveSheet({
  api,
  live,
  title,
  levels,
  onPlayer,
  status,
  harimaruSource,
  flip = false,
}: {
  api: MatchesApi;
  live: LiveState;
  /** A short name of the game (the slot: 「シングルス1」) in place of n01's long title. */
  title?: string;
  /** Season figures of each side's players (n01 side order), league cards only. */
  levels?: [PlayerLevel[], PlayerLevel[]];
  /** Opens a player's card (league cards). */
  onPlayer?: (player: { oid: string; name: string; teamId: string | null }) => void;
  /** Whether the score is being refreshed, and n01's time of the last change: shown under the score. */
  status?: LiveSheetStatus;
  /** ハリマル: この画面が状態を流している観戦対象 (useHarimaruLive の返り値)。過去の Leg の表示で、これだけを止める。 */
  harimaruSource?: string | null;
  /** リーグの対戦カード: n01 の左側がカードの 2 番目のチーム (列をカードの順に並べる)。 */
  flip?: boolean;
}): React.JSX.Element {
  const cricket = live.matchType === 'cricket';
  const leg = live.leg;
  // Where the game is: the live leg, or n01's current leg when the poller carries no leg.
  const legIndex = leg?.index ?? live.currentLeg ?? null;
  const history = useGameLegs(api, live.mid, { finished: false, liveLegIndex: legIndex });
  // Every ended leg is held: only then are the game's figures and the estimate shown.
  const complete = history.complete;

  // The live leg laid over the legs read for this game, keeping its own bull flag and darts.
  const all = useMemo(() => withLiveLeg(history.legs, leg), [history.legs, leg]);
  const stats = useMemo(() => gameStats(all, cricket), [all, cricket]);
  // `names` は n01 の順 (`thrower`・`winner`・`first` と同じ n01 の side で引く)。`columns`: 各列に描く n01 の side。
  const names: [string, string] = [live.sides[0].members.join(' / ') || live.sides[0].name, live.sides[1].members.join(' / ') || live.sides[1].name];
  const columns: [0 | 1, 0 | 1] = flip ? [1, 0] : [0, 1];
  const columnNames: [string, string] = [names[columns[0]], names[columns[1]]];
  const thrower = leg && !leg.ended ? leg.thrower : null;
  // An ended leg the viewer chose to look at; `null` = the leg in progress.
  const [pickedLeg, setPickedLeg] = useState<number | null>(null);
  const past = pickedLeg !== null && pickedLeg !== legIndex ? (all.find((entry) => entry.index === pickedLeg && entry.ended) ?? null) : null;
  // ハリマル (観戦リアクション): 過去の Leg を表示している間は、この画面の観戦対象の進行中の出来事に反応しない。
  useHarimaruHold(harimaruSource, past !== null);
  // The score sheet's own box follows the newest visit while the viewer is at it (01 only).
  // Keyed by the sheet's content, not by the object: every read of n01 builds a new `leg` even
  // when nothing changed, and moving the box then cut short a Home/End scroll the viewer had
  // just started. Every visit is in the key, so a corrected score or an undo in the same round
  // still counts as an update.
  const sheetContent = useMemo(() => (leg ? JSON.stringify([leg, live.startScore]) : ''), [leg, live.startScore]);
  const follow = useFollowLatest<HTMLDivElement>({ enabled: !cricket && leg !== null, game: live.mid, update: sheetContent });
  const toLive = (): void => {
    setPickedLeg(null);
    follow.resume();
  };
  const ended = all.filter((entry) => entry.ended && entry.index !== legIndex);
  // The row of legs scrolls sideways once it is long: the leg in progress is brought fully into
  // view when the sheet opens and whenever a new leg starts — unless the viewer is reading an
  // earlier leg, whose place in the row is then left alone.
  const legTabs = useRef<HTMLDivElement | null>(null);
  const tabCount = legIndex === null ? 0 : legIndex + 1;
  useLayoutEffect(() => {
    const row = legTabs.current;
    if (!row || pickedLeg !== null) return;
    const liveTab = row.querySelector<HTMLElement>('.leg-tab.is-live');
    if (!liveTab) return;
    const end = liveTab.offsetLeft + liveTab.offsetWidth + 10;
    if (end > row.scrollLeft + row.clientWidth || liveTab.offsetLeft < row.scrollLeft) row.scrollLeft = Math.max(0, end - row.clientWidth);
  }, [tabCount, pickedLeg, ended.length]);
  const hasLevels = !!levels && levels.some((side) => side.some((entry) => entry.average !== null || entry.legs !== null));

  // --- League Order's own figures ---------------------------------------------------------
  const average: [number, number] = [shrunkAverage(stats[0].rate, stats[0].darts), shrunkAverage(stats[1].rate, stats[1].darts)];
  const left = leg?.left ?? null;
  const need = live.limitLeg;
  const scope = liveEstimateScope({ cricket, left, thrower, startScore: live.startScore, limitLeg: need, drawMode: live.drawMode, complete });
  const legP = scope.leg && left && thrower !== null ? legChance(left, average, thrower) : null;
  const gameP =
    legP !== null && scope.game && need && live.startScore
      ? (() => {
          const q = freshLegChance(average, live.startScore);
          return legP * raceChance(q, need, live.legs[0] + 1, live.legs[1]) + (1 - legP) * raceChance(q, need, live.legs[0], live.legs[1] + 1);
        })()
      : null;
  const recent = (side: 0 | 1): number | null => {
    if (!complete) return null;
    const mine = (leg?.throws ?? []).filter((entry): entry is Extract<LiveThrow, { kind: '01' }> => entry.side === side && entry.kind === '01');
    const visits = [...all.flatMap((entry) => (entry.index === leg?.index ? [] : entry.throws)), ...mine].filter((entry): entry is Extract<LiveThrow, { kind: '01' }> => entry.side === side && entry.kind === '01').slice(-3);
    return visits.length === 3 ? visits.reduce((sum, entry) => sum + entry.score, 0) / 3 : null;
  };
  // 勝率 (n01 の side 0 のもの) の表示値: 丸めは 1 回だけ。どちらの順でも左右の合計は 100 のまま。
  const shares = (p: number): [number, number] => {
    const n01 = [Math.round(p * 100), 100 - Math.round(p * 100)];
    return [n01[columns[0]], n01[columns[1]]];
  };
  const routeTable = useRouteTable();
  useEffect(() => {
    if (!cricket) void refreshRouteTable();
  }, [cricket]);
  const candidates = !cricket && left && thrower !== null ? checkoutCandidates(left[thrower], routeTable) : [];
  const route = candidates[0]?.route ?? null;
  const second = candidates[1] ?? null;
  const tableVersion = routeTable.origin.kind === 'engine' ? routeTable.origin.engine.appVersion : '同梱版';

  return (
    <section className="n01-sheet" aria-label="ライブスコア" data-testid="live-board">
      <header className="ns-head">
        <div className="ns-title">
          {legIndex !== null && !live.gameEnded ? (
            <span data-testid="live-leg">
              <span className="live-dot" aria-hidden="true" /> {title || live.title || 'ゲーム'} ・ <strong>Leg {legIndex + 1} 進行中</strong>
              {need ? <span className="ns-need"> ({need} Leg先取)</span> : null}
            </span>
          ) : (
            <span>
              {title || live.title || 'ゲーム'}
              {need ? ` (${need} Leg先取)` : ''}
            </span>
          )}
          {live.gameEnded ? <span className="ns-live done">終了</span> : <span className="sr-only">Live</span>}
        </div>
      </header>

      <div className="ns-body">
        <div className="ns-board">
          {past ? <p className="ns-left-note small-text">進行中の Leg {legIndex !== null ? legIndex + 1 : ''} の{cricket ? '点数' : '残り点数'}</p> : null}
          {/* Each player's name sits right above their own points left; the legs won between the two. */}
          <div className="ns-left" role="group" aria-label={cricket ? '点数' : '残り点数'}>
            {columns.map((side, column) => (
              <div key={side} className={`ns-col side-${column}`}>
                <span className="ns-name" data-testid="ns-name">
                  {leg?.first === side ? '* ' : ''}
                  {names[side]}
                </span>
                <div className={`ns-big${thrower === side ? ' on' : ''}`} data-testid={thrower === side ? 'next-thrower' : undefined}>
                  {cricket ? (leg?.points?.[side] ?? 0) : (leg?.left?.[side] ?? live.startScore ?? '—')}
                  {thrower === side && leg?.member ? <span className="ns-member">{leg.member}</span> : null}
                </div>
              </div>
            ))}
            <strong className="ns-legs" aria-label={`Leg ${live.legs[columns[0]]} 対 ${live.legs[columns[1]]}`}>
              {live.legs[columns[0]]} - {live.legs[columns[1]]}
            </strong>
          </div>
          {status ? (
            <p className={`ns-status tone-${status.tone}`} role="status" data-testid="score-status">
              <span className="ns-status-dot" aria-hidden="true" />
              <span>{status.text}</span>
              <span className="ns-status-time">{status.updated ? `n01 更新 ${status.updated}` : '更新時刻 未取得'}</span>
            </p>
          ) : null}
          {legIndex !== null && (ended.length > 0 || legIndex > 0) ? (
            <div className="ns-legtabs" role="group" aria-label="Leg を選ぶ" data-testid="leg-tabs" ref={legTabs}>
              {Array.from({ length: legIndex + 1 }, (_, index) => {
                const entry = all.find((held) => held.index === index);
                const isLive = index === legIndex;
                const winner = entry && !isLive && entry.ended && (entry.winner === 0 || entry.winner === 1) ? entry.winner : null;
                const darts = entry && winner !== null ? legDarts(entry, winner) : null;
                const usable = isLive || (entry?.ended ?? false);
                return (
                  <button
                    key={index}
                    type="button"
                    className={`leg-tab${isLive ? ' is-live' : ''}`}
                    aria-pressed={isLive ? past === null : past?.index === index}
                    disabled={!usable}
                    onClick={() => (isLive ? toLive() : setPickedLeg(index))}
                  >
                    <span className="l">Leg {index + 1}</span>
                    <span className="w">
                      {isLive ? (
                        <>
                          <span className="live-dot" aria-hidden="true" /> 進行中
                        </>
                      ) : winner !== null ? (
                        <>
                          <b className="who" title={names[winner]}>
                            {shortName(names[winner])}
                          </b>
                          {darts ? ` ${darts}本` : ''}
                          {entry?.bull ? ' (ブル)' : ''}
                        </>
                      ) : entry?.winner === -1 ? (
                        '引き分け'
                      ) : usable ? (
                        '勝者不明'
                      ) : (
                        '取得中…'
                      )}
                    </span>
                  </button>
                );
              })}
            </div>
          ) : null}

          {past ? (
            <div className="ns-past" data-testid="past-leg">
              <p className="ns-past-bar small-text">
                <span>
                  <strong>Leg {past.index + 1}</strong> (終了) のスコアを表示中
                </span>
                <button type="button" className="btn small" onClick={toLive} data-testid="back-to-live-leg">
                  進行中の Leg {legIndex !== null ? legIndex + 1 : ''} へ
                </button>
              </p>
              <div className="ns-scroll" tabIndex={0} role="region" aria-label={`Leg ${past.index + 1} のスコア表`}>
                {cricket ? <CricketGrid leg={past} order={columns} names={columnNames} label={`Leg ${past.index + 1} のスコアシート`} /> : <ZeroOneGrid leg={past} startScore={live.startScore} order={columns} label={`Leg ${past.index + 1} のスコアシート`} history />}
              </div>
            </div>
          ) : null}
          {leg ? (
            cricket ? (
              <div hidden={past !== null}>
                <CricketBoard leg={leg} columns={columns} />
              </div>
            ) : (
              <div className="ns-follow" hidden={past !== null}>
                <div
                  className="ns-scroll"
                  ref={follow.ref}
                  tabIndex={0}
                  role="region"
                  aria-label={follow.following ? 'スコア表 (最新の得点を表示中)' : 'スコア表 (過去のラウンドを表示中)'}
                  data-testid="live-scroll"
                  data-following={follow.following ? 'true' : 'false'}
                >
                  <ZeroOneGrid leg={leg} startScore={live.startScore} thrower={thrower} order={columns} minRows={4} spare={leg.ended ? 0 : 1} />
                </div>
                {!follow.following ? (
                  <button
                    type="button"
                    className="btn small ns-latest"
                    data-testid="follow-latest"
                    onClick={(event) => {
                      const hadFocus = document.activeElement === event.currentTarget;
                      follow.resume();
                      // The button goes away: keep a keyboard user in the sheet, not at the page top.
                      if (hadFocus) follow.ref.current?.focus({ preventScroll: true });
                    }}
                  >
                    最新へ
                  </button>
                ) : null}
              </div>
            )
          ) : null}

        </div>

        <div className="ns-side">
          {hasLevels ? (
            <div className="ns-levels" data-testid="player-levels">
              {columns.map((side) => (
                <ul key={side} className="plain">
                  {levels![side].map((entry) => (
                    <li key={`${entry.oid ?? ''}:${entry.name}`}>
                      {onPlayer && entry.oid ? (
                        <button type="button" className="linklike" onClick={() => onPlayer({ oid: entry.oid!, name: entry.name, teamId: entry.teamId })}>
                          {entry.name}
                        </button>
                      ) : (
                        <span>{entry.name}</span>
                      )}
                      <span className="lv">
                        平均 <strong>{fmt(entry.average)}</strong>
                        {entry.legs ? ` ・ Leg ${entry.legsWon ?? 0}/${entry.legs}` : ''}
                      </span>
                    </li>
                  ))}
                </ul>
              ))}
              <p className="muted small-text">このシーズンの成績 (n01 公式){onPlayer ? '。名前をタップで選手カード' : ''}</p>
            </div>
          ) : null}

          {!complete ? <LegsStatusLine history={history} /> : null}
          {complete ? (
            <table className="ns-stats" aria-label="このゲームのスタッツ">
              <tbody>
                {(cricket
                  ? [
                      ['MPR', fmt(stats[0].rate), fmt(stats[1].rate)],
                      ...[9, 8, 7, 6, 5].map((marks) => [`${marks} Mark`, String(stats[0].markVisits[marks]), String(stats[1].markVisits[marks])]),
                      ['Best Leg', stats[0].bestLeg ?? '—', stats[1].bestLeg ?? '—'],
                    ]
                  : [
                      ['3 Darts', fmt(stats[0].rate), fmt(stats[1].rate)],
                      ['First 9', fmt(stats[0].first9), fmt(stats[1].first9)],
                      ['100+', String(stats[0].ton), String(stats[1].ton)],
                      ['140+', String(stats[0].ton40), String(stats[1].ton40)],
                      ["180's", String(stats[0].ton80), String(stats[1].ton80)],
                      ['High Finish', stats[0].highOut ?? '—', stats[1].highOut ?? '—'],
                      ['Best Leg', stats[0].bestLeg ?? '—', stats[1].bestLeg ?? '—'],
                    ]
                ).map(([label, a, b]) => (
                  <tr key={String(label)}>
                    <td>{flip ? b : a}</td>
                    <th scope="row">{label}</th>
                    <td>{flip ? a : b}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : null}

          <div className="ns-plus" data-testid="league-order-plus">
            <h3 className="section-mini">League Order の分析 (記録から)</h3>
            {route && thrower !== null ? (
              <p className="ns-route" data-testid="checkout-route">
                基準ルート ({names[thrower]} 残り {left![thrower]}): <strong>{route.join(' ')}</strong>
                {second ? (
                  <span data-testid="checkout-route-second">
                    {' '}・ 別案 <strong>{second.route.join(' ')}</strong> <span className="muted small-text">(推奨度 {second.grade})</span>
                  </span>
                ) : null}
                <span className="muted small-text"> ・ 01 Arrangement Support の基準ルート (Double Out・セパレートブルの場合 ・ {tableVersion})</span>
              </p>
            ) : !cricket && left && thrower !== null && left[thrower] <= 170 && left[thrower] > 1 ? (
              <p className="ns-route muted">残り {left[thrower]} は 3 本で上がれない数字です (セットアップ)。</p>
            ) : null}
            {!cricket && leg ? <RaceChart leg={leg} startScore={live.startScore} order={columns} names={columnNames} /> : null}
            {!cricket && complete ? <FinishChances legs={all} order={columns} names={columnNames} /> : null}
            {!cricket ? (
              <table className="ns-form small-text">
                <tbody>
                  <tr>
                    <td>{trend(recent(columns[0]), stats[columns[0]].rate)}</td>
                    <th scope="row">直近3ラウンド平均</th>
                    <td>{trend(recent(columns[1]), stats[columns[1]].rate)}</td>
                  </tr>
                </tbody>
              </table>
            ) : null}
            {complete && all.filter((entry) => entry.ended).length > 0 ? (
              <ol className="ns-legs small-text" aria-label="Legの経過">
                {all
                  .filter((entry) => entry.ended)
                  .map((entry) => {
                    const winner = entry.winner === 0 || entry.winner === 1 ? entry.winner : null;
                    const finish = [...entry.throws].reverse().find((t) => t.kind === '01' && t.finish) as Extract<LiveThrow, { kind: '01' }> | undefined;
                    const darts = winner === null ? null : entry.dartsTotal?.[winner] ?? entry.throws.filter((t) => t.side === winner).reduce((sum, t) => sum + (t.kind === '01' ? t.darts : 3), 0);
                    return (
                      <li key={entry.index}>
                        L{entry.index + 1}: {winner === null ? '—' : names[winner]}
                        {darts ? ` ${darts}本` : ''}
                        {finish ? ` ・ ${finish.score} アウト` : ''}
                        {entry.bull ? ' ・ ブル決着' : ''}
                      </li>
                    );
                  })}
              </ol>
            ) : null}
            {!cricket ? (
              <div className="ns-estimate" data-testid="live-estimate">
                <h3 className="section-mini">
                  参考予測 <span className="tag">参考</span>
                </h3>
                {legP !== null ? (
                  <div className="ns-chance" data-testid="leg-chance">
                    <span>このLeg</span>
                    <span className="bar" aria-hidden="true">
                      <i style={{ width: `${shares(legP)[0]}%` }} />
                    </span>
                    <span>
                      {shares(legP)[0]}% - {shares(legP)[1]}%
                    </span>
                  </div>
                ) : null}
                {gameP !== null ? (
                  <div className="ns-chance" data-testid="game-chance">
                    <span>{live.showSets ? 'このセット' : 'このゲーム'}</span>
                    <span className="bar" aria-hidden="true">
                      <i style={{ width: `${shares(gameP)[0]}%` }} />
                    </span>
                    <span>
                      {shares(gameP)[0]}% - {shares(gameP)[1]}%
                    </span>
                  </div>
                ) : null}
                <p className="muted small-text">
                  {legP !== null
                    ? `残り点・このゲームの平均・次に投げる側から計算した参考値です (Leg は過去の試合で簡易検証、${live.showSets ? 'セット' : 'ゲーム'}は未検証)。${gameP === null && 'reason' in scope ? `${live.showSets ? 'セット' : 'ゲーム'}の予測なし: ${scope.reason}。` : ''}`
                    : `予測なし: ${'reason' in scope ? scope.reason : '—'}。`}
                </p>
              </div>
            ) : null}
          </div>
        </div>
      </div>
    </section>
  );
}

function trend(recent: number | null, game: number | null): string {
  if (recent === null) return '—';
  if (game === null) return recent.toFixed(1);
  const arrow = recent - game >= 5 ? ' ↑' : recent - game <= -5 ? ' ↓' : '';
  return `${recent.toFixed(1)}${arrow}`;
}

function CricketBoard({ leg, columns }: { leg: NonNullable<LiveState['leg']>; columns: [0 | 1, 0 | 1] }): React.JSX.Element {
  const mark = (value: number): string => (value >= 3 ? 'Ⓧ' : value === 2 ? 'X' : value === 1 ? '/' : '');
  const numbers = leg.numbers ?? [20, 19, 18, 17, 16, 15, 25];
  const cell = (side: 0 | 1, index: number): React.JSX.Element => {
    const value = leg.marks?.[side][index] ?? 0;
    return (
      <td className="sc">
        {mark(value)}
        {value > 3 ? <small> +{value - 3}</small> : null}
      </td>
    );
  };
  return (
    <div className="ns-scroll">
      <table className="ns-table cricket" data-testid="score-sheet">
        <tbody>
          {numbers.map((number, index) => (
            <tr key={number}>
              {cell(columns[0], index)}
              <td className="mid">{number === 25 ? 'BULL' : number}</td>
              {cell(columns[1], index)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
