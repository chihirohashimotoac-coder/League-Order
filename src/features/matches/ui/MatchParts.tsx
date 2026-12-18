import { useEffect, useRef, useState } from 'react';
import type { KeyboardEvent, ReactNode } from 'react';
import type { MatchesApi } from '../api';
import type { GameRow, LiveState } from '../parse';
import { cardFlip } from '../cards';
import { LivePoller } from '../livePoller';
import type { LiveStatus } from '../livePoller';
import { Icon } from '../../../components/icons';
import { CopyLink } from './CopyLink';
import type { PlanStatus } from '../plannedOrders';
import { PLAN_SHORT, PLAN_TEXT } from '../plannedOrders';

/**
 * The parts every 観戦 view of one match is made of — a league card (ATDO / TDO / TDA), a
 * tournament match, a set-format match from 「いま n01 で進行中」 — so that the same thing looks
 * and works the same wherever it is opened:
 *
 *   ‹ back                                   [link]     MatchBar
 *   Team A            2 - 1            Team B          MatchHead (+ one line of context)
 *   [Team 1-0][D1 1-2][D2 2-0][S1 LIVE][S2 —]          UnitChips (games of a card / sets)
 *   ● LIVE S1 ・ Leg 3 ・ 1-1          ライブに戻る       LiveReturn (an earlier unit is shown)
 *   ダブルス1  終了                                     UnitHead (the unit shown)
 *   players (avg)        1 - 2        players (avg)
 *   …the live scoreboard, or the legs and figures of the unit…
 *
 * Up to seven unit chips stand in one row of equal columns (a card of seven games fits a 320 px
 * phone); more wrap instead of scrolling sideways (eleven sets fit a phone). They take the arrow
 * keys (one tab stop, Home / End), and are the same on a phone and on a PC.
 *
 * A league card's games are all chips that open, played or not: a game still to come opens its
 * planned players (PlannedParts), and its chip says how far its order is (予定 / 未確定 / 失敗).
 */

/** Chips in one row of equal columns up to this many; more wrap (the existing responsive grid). */
export const ONE_ROW_UNITS = 7;

export interface MatchUnit {
  key: string;
  /** 「ダブルス1」 */
  label: string;
  /** 「D1」 — what fits the chip. */
  short: string;
  /** Legs won in this unit, left / right as the head shows the sides; `null` before it is played. */
  legs: [number | null, number | null] | null;
  /** Left (0) / right (1) won it, -1 drawn, `null` not decided. */
  winner: 0 | 1 | -1 | null;
  live: boolean;
  /** It opens (a played or live unit; any game of a league card, planned ones included). */
  playable: boolean;
  /** Not started yet: how far its planned order is (league cards only). */
  plan?: PlanStatus;
}

/** 「ダブルス1」 → 「D1」 (the kinds n01 events name their games and sets by). */
export function shortUnit(label: string): string {
  return label
    .replace(/シングルス\s*/u, 'S')
    .replace(/ダブルス\s*/u, 'D')
    .replace(/トリオス\s*/u, 'T')
    .replace(/ガロン/u, 'G')
    .replace(/チーム/u, 'Team')
    .replace(/クリケット/u, 'C')
    .replace(/^第(\d+)セット$/u, 'Set $1');
}

/** Arrow keys move along the chips and open the one reached (like a tab list, automatic activation). */
function onChipsKeyDown(event: KeyboardEvent<HTMLElement>): void {
  if (!['ArrowRight', 'ArrowLeft', 'ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
  const chips = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button.game-tab:not([disabled])'));
  const current = chips.indexOf(document.activeElement as HTMLButtonElement);
  if (current < 0 || chips.length === 0) return;
  event.preventDefault();
  const last = chips.length - 1;
  const next = event.key === 'Home' ? 0 : event.key === 'End' ? last : event.key === 'ArrowRight' || event.key === 'ArrowDown' ? Math.min(last, current + 1) : Math.max(0, current - 1);
  chips[next].focus();
  chips[next].click();
}

export function UnitChips({
  units,
  selected,
  onPick,
  names,
  label,
  testId = 'game-tabs',
  itemTestId = 'game-tab',
}: {
  units: readonly MatchUnit[];
  selected: string | null;
  onPick: (key: string) => void;
  /** The two sides, for the words read out with each chip. */
  names: [string, string];
  label: string;
  testId?: string;
  itemTestId?: string;
}): React.JSX.Element {
  const stop = units.find((unit) => unit.key === selected && unit.playable) ?? units.find((unit) => unit.playable) ?? null;
  return (
    <ol
      className={`game-tabs${units.length <= ONE_ROW_UNITS ? ' is-row' : ''}`}
      style={units.length <= ONE_ROW_UNITS ? ({ '--units': Math.max(1, units.length) } as React.CSSProperties) : undefined}
      aria-label={label}
      onKeyDown={onChipsKeyDown}
      data-testid={testId}
    >
      {units.map((unit) => {
        const legs = unit.legs && unit.legs[0] !== null && unit.legs[1] !== null ? unit.legs : null;
        const planned = !unit.live && !legs && unit.plan !== undefined ? unit.plan : null;
        const said = unit.live
          ? '進行中'
          : unit.winner === 0
            ? `${names[0]} 勝ち`
            : unit.winner === 1
              ? `${names[1]} 勝ち`
              : unit.winner === -1
                ? '引き分け'
                : planned
                  ? `開始前 ${PLAN_TEXT[planned]}`
                  : unit.playable
                    ? '未決着'
                    : '未実施';
        return (
          <li key={unit.key}>
            <button
              type="button"
              className={`game-tab${unit.winner === 0 ? ' a' : unit.winner === 1 ? ' b' : ''}${unit.live ? ' is-live' : ''}${!unit.playable ? ' todo' : ''}${planned ? ` is-planned plan-${planned}` : ''}`}
              aria-pressed={selected === unit.key}
              tabIndex={stop?.key === unit.key ? 0 : -1}
              disabled={!unit.playable}
              onClick={() => onPick(unit.key)}
              title={unit.label}
              data-testid={itemTestId}
              data-key={unit.key}
            >
              <span className="n" aria-hidden="true">
                {unit.short}
              </span>
              <span className="r" aria-hidden="true">
                {unit.live ? (
                  <span className="live-tag">LIVE</span>
                ) : legs ? (
                  <>
                    <b className={unit.winner === 0 ? 'win' : undefined}>{legs[0]}</b>-<b className={unit.winner === 1 ? 'win' : undefined}>{legs[1]}</b>
                  </>
                ) : planned ? (
                  <span className="plan-short">{PLAN_SHORT[planned]}</span>
                ) : (
                  '—'
                )}
              </span>
              <span className="sr-only">
                {unit.label} {said}
                {legs && !unit.live ? ` ${legs[0]} 対 ${legs[1]}` : ''}
              </span>
            </button>
          </li>
        );
      })}
    </ol>
  );
}

/** Shown while an earlier unit is open and another is being played: one tap back to it. */
export function LiveReturn({ text, onReturn, label = 'ライブに戻る' }: { text: string; onReturn: () => void; label?: string }): React.JSX.Element {
  return (
    <button type="button" className="live-return" onClick={onReturn} data-testid="back-to-live">
      <span className="live-tag">LIVE</span>
      <span className="grow">{text}</span>
      <span className="go">{label}</span>
    </button>
  );
}

/** ライブのゲームの左右 (`cardFlip`): true = n01 がカードと逆順、null = チーム ID で照合できない。ライブがなければ false。 */
export function liveFlip(live: LiveState | null, teams: readonly [{ id: string }, { id: string }]): boolean | null {
  return live ? cardFlip(live.sides, teams) : false;
}

/** LiveReturn の 1 行: ライブのゲームの Leg 数と残り点数を、カードの順で (照合できなければ Leg 番号だけ)。 */
export function liveReturnText(label: string | null, live: LiveState, flip: boolean | null): string {
  const head = `${label} ・ Leg ${(live.leg?.index ?? live.currentLeg ?? 0) + 1}`;
  if (flip === null) return head;
  const card = <T,>([a, b]: readonly [T, T]): [T, T] => (flip ? [b, a] : [a, b]);
  const legs = card(live.legs);
  const left = live.leg?.left ? card(live.leg.left) : null;
  return `${head} ・ ${legs[0]}-${legs[1]}${left ? ` ・ 残り ${left[0]} / ${left[1]}` : ''}`;
}

/** n01 の side の名前 (出場選手、いなければ n01 のチーム名): チームと照合できないゲームを n01 の順で見せるときに。 */
export function n01Names(game: GameRow): [string, string] {
  return [0, 1].map((i) => game.sides[i].members.map((m) => m.name).join(' / ') || game.sides[i].name) as [string, string];
}

/** 対戦全体の獲得ゲームが集計未確定 (チームと照合できない終了ゲームがある) ときの、スコアの代わりの表示と理由。 */
export const UNSETTLED_SCORE = '— - —';
export function UnsettledScore(): React.JSX.Element {
  return (
    <p className="muted small-text center match-note" data-testid="score-unsettled">
      獲得ゲームは集計未確定です (n01 のデータでチームを照合できない終了ゲームがあるため)。
    </p>
  );
}

/** チーム ID でカードの 2 チームと照合できないゲーム: 左右は n01 の順で、どちらのチームかは示さない。 */
export function UnmatchedSides(): React.JSX.Element {
  return (
    <p className="muted small-text" role="note" data-testid="unmatched-sides">
      n01 のデータでチームを照合できないため、左右は n01 の順です (対戦カードの左右と一致しない場合があります)。
    </p>
  );
}

/** The unit shown: its name and state, then who played it and its legs (a game still to come: PlannedParts.PlannedGameView). */
export function UnitHead({
  label,
  kind,
  state,
  sides,
  legs,
  winner,
  testId,
  legsTestId = 'unit-legs',
  hidden = false,
  showResult = false,
}: {
  label: string;
  /** A note after the name (「Doubles 501」). */
  kind?: string;
  state: 'live' | 'finished' | 'waiting';
  sides: [ReactNode, ReactNode];
  legs: [number | null, number | null] | null;
  winner: 0 | 1 | -1 | null;
  testId?: string;
  legsTestId?: string;
  /** Said by the live scoreboard itself while the unit is played: kept for screen readers only. */
  hidden?: boolean;
  /**
   * 終了したユニットを見返すとき (指定時のみ。セットページの履歴): 勝者の名前に「勝ち」を添え、
   * その Leg 数を最も太くする。引き分けは文字で示す。結果の記録がなければ何も強調しない。
   */
  showResult?: boolean;
}): React.JSX.Element {
  if (showResult && state !== 'live') {
    const said = (side: 0 | 1): React.ReactNode => (winner === side ? <span className="won-tag">勝ち</span> : null);
    return (
      <header className={`unit-head is-result${hidden ? ' visually-hidden' : ''}`}>
        <h3 className="game-block-head" data-testid={testId}>
          {label}
          {kind ? <span className="muted small-text">{kind}</span> : null}
          <span className="tag state-official">{state === 'waiting' ? '終了 ・ 次を待っています' : '終了'}</span>
        </h3>
        <p className="unit-duel">
          <span className={winner === 0 ? 'won' : ''}>
            {said(0)}
            {sides[0]}
          </span>
          <strong data-testid={legsTestId}>
            <span className={winner === 0 ? 'win' : undefined}>{legs ? (legs[0] ?? '—') : '—'}</span>
            {' - '}
            <span className={winner === 1 ? 'win' : undefined}>{legs ? (legs[1] ?? '—') : '—'}</span>
          </strong>
          <span className={winner === 1 ? 'won' : ''}>
            {said(1)}
            {sides[1]}
          </span>
        </p>
        {winner === -1 ? <p className="unit-draw small-text">引き分け</p> : null}
      </header>
    );
  }
  return (
    <header className={`unit-head${hidden ? ' visually-hidden' : ''}`}>
      <h3 className="game-block-head" data-testid={testId}>
        {label}
        {kind ? <span className="muted small-text">{kind}</span> : null}
        <span className={`tag state-${state === 'live' ? 'live' : 'official'}`}>{state === 'live' ? '進行中' : state === 'waiting' ? '終了 ・ 次を待っています' : '終了'}</span>
      </h3>
      <p className="unit-duel">
        <span className={winner === 0 ? 'won' : ''}>{sides[0]}</span>
        <strong data-testid={legsTestId}>{legs ? `${legs[0] ?? '—'} - ${legs[1] ?? '—'}` : '— - —'}</strong>
        <span className={winner === 1 ? 'won' : ''}>{sides[1]}</span>
      </p>
    </header>
  );
}

/** The match: both sides and the score of the whole match, with one line of context under it. */
export function MatchHead({ sides, score, scoreLabel, scoreTestId, note }: { sides: [ReactNode, ReactNode]; score: string; scoreLabel?: string; scoreTestId?: string; note?: ReactNode }): React.JSX.Element {
  return (
    <>
      <header className="focus-head">
        <span>{sides[0]}</span>
        <strong aria-label={scoreLabel} data-testid={scoreTestId}>
          {score}
        </strong>
        <span>{sides[1]}</span>
      </header>
      {note ? <p className="muted small-text center match-note">{note}</p> : null}
    </>
  );
}

/** Back to where the match was opened from, and its link. */
export function MatchBar({ backLabel, onBack, link, backTestId }: { backLabel: string; onBack: () => void; link?: string; backTestId?: string }): React.JSX.Element {
  return (
    <div className="match-center-bar">
      <button type="button" className="btn ghost small match-back" onClick={onBack} data-testid={backTestId}>
        <Icon name="chevronLeft" size={16} /> {backLabel}
      </button>
      {link ? <CopyLink url={link} label="リンクをコピー" /> : null}
    </div>
  );
}

/**
 * A league card followed as it is played (`match/live` by `tmid`, the live poller: 1.5 s, paused
 * while the page is hidden, stopped at the end of the card). `tmid` `null` = nothing to follow.
 * `accept`: which replies are of the card as it is now (others are dropped before they are shown,
 * used as `since` or taken as the end); every reply when absent.
 */
export function useCardLive(api: MatchesApi, tmid: string | null, accept?: (state: LiveState) => boolean): { live: LiveState | null; status: LiveStatus } {
  const [live, setLive] = useState<LiveState | null>(null);
  const [status, setStatus] = useState<LiveStatus>({ kind: 'idle' });
  // The latest judgement of which replies are the card's current ones (it follows the list), read
  // by the poller on each reply without starting it again.
  const acceptRef = useRef(accept);
  useEffect(() => {
    acceptRef.current = accept;
  });
  useEffect(() => {
    setLive(null);
    if (!tmid) return;
    const poller = new LivePoller(api, { tmid }, { maxRequests: 20_000, onState: setLive, onStatus: setStatus, accept: (state) => acceptRef.current?.(state) ?? true });
    const onVisibility = (): void => poller.setHidden(document.visibilityState === 'hidden');
    document.addEventListener('visibilitychange', onVisibility);
    poller.setHidden(document.visibilityState === 'hidden');
    poller.start();
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      poller.stop();
    };
  }, [api, tmid]);
  return { live, status };
}
