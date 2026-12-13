import { useState } from 'react';
import { Icon } from '../../components/icons';
import type { ThrowLeg } from '../matches/parse';
import { useArrangeReviewEnabled } from './preference';
import { afterInconsistent, type RoundInput, type RoundReview, type SkippedRound } from './review';
import { useLegReview } from './useLegReview';

const SKIP_NOTE: Record<SkippedRound['reason'], string> = {
  ABOVE_RANGE: '',
  NO_START: '開始の残りが記録に無いため判定できません。',
  GAP: '前のラウンドの記録が欠けているため、開始の残りが分からず判定できません。',
  AFTER_INCONSISTENT: '前のラウンドの記録のつじつまが合わないため、開始の残りが分からず判定できません。',
  DUPLICATE: '同じラウンドに食い違う記録が複数あるため、このラウンド以降は開始の残りが分からず判定できません。',
  NO_DARTS: '上がりの本数が記録に無いため判定できません。',
  LEG_MISMATCH: '上がり・勝者・先攻後攻・終了時の残りの記録が互いに合わないため、この Leg は判定できません。',
  UNREADABLE: '読み取れない投擲の記録があるため、この Leg は判定できません。',
};

/** Why a visit was not evaluated, in a few words for its row header (an unknown code shows '—'). */
const NOT_EVALUATED_SHORT = new Map<string, string>([
  ['INCONSISTENT', '記録の整合なし'],
  ['ZERO_SCORE', '0 点 (BUST か無得点)'],
  ['OUT_OF_RANGE', '対象外'],
]);

function errorText(code: string, message: string): string {
  if (code === 'TIMEOUT' || code === 'UNAVAILABLE') {
    const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
    return offline
      ? 'オフラインのため、評価エンジンを読み込めませんでした。'
      : `${message} 「アレンジ練習」を一度開くと、01 Arrangement Support の更新が済んで使えるようになることがあります。`;
  }
  return message;
}

/**
 * アレンジ評価 of one finished 01 leg, under its score sheet: closed by default, evaluated by
 * 01 Arrangement Support only when opened. Each visit from 350 or below shows what was left and
 * what came of it, with the app's recommendation at the start, the reasons and the other leaves
 * three darts could reach — folded per visit. It never judges a decision: the record has no aim.
 *
 * 01 Arrangement Support is asked for Double Out with a separate bull only, so a leg is evaluated
 * only when its match is known to play them (`rulesConfirmed`). n01 records neither the out rule
 * nor the bull, and League Order shows any n01 competition: no caller confirms them today, so the
 * panel says why and never asks the engine. The rules are never guessed (docs/ARRANGE_INTEGRATION.md §4).
 */
export function LegReview({
  leg,
  names,
  at,
  rulesConfirmed = false,
}: {
  leg: ThrowLeg;
  names: [string, string];
  at: (side: 0 | 1) => 0 | 1;
  /** The match is known to play Double Out with a separate bull (from a confirmed source, never n01's record). */
  rulesConfirmed?: boolean;
}): React.JSX.Element | null {
  const enabled = useArrangeReviewEnabled();
  const [open, setOpen] = useState(false);
  const { rounds, skipped, state, retry } = useLegReview(enabled && rulesConfirmed ? leg : null, open);
  if (!enabled || !leg.ended || leg.bull) return null;
  if (!rulesConfirmed) {
    return (
      <details className="disclosure leg-review" data-testid="leg-review">
        <summary>
          <Icon name="target" />
          <span className="grow" style={{ minWidth: 0 }}>
            <span className="summary-title">Leg {leg.index + 1} のアレンジ評価</span>
            <span className="summary-note">評価対象外 (試合のルールを確認できません)</span>
          </span>
          <Icon name="chevronDown" className="chev" />
        </summary>
        <div className="disclosure-body small-text">
          <p className="muted" style={{ margin: 0 }} data-testid="leg-review-rules">
            この試合が Double Out・セパレートブルであることを確認できないため、評価しません。n01 の記録には上がり方（Double Out など）とブル（セパレート・ファット）のルールが含まれず、ルールを推測して評価することはしません。
          </p>
        </div>
      </details>
    );
  }
  // A finished 01 leg without a single visit in the record still says why nothing is shown.
  const noRecord = rounds.length === 0 && skipped.length === 0 && leg.ended && !leg.bull;
  if (!enabled || (rounds.length === 0 && skipped.length === 0 && !noRecord)) return null;
  // With nothing to send (every visit skipped), the panel needs no engine.
  const reviews = state.status === 'done' ? state.reviews : rounds.length === 0 ? new Map<string, RoundReview>() : null;
  const late = state.status === 'done' ? afterInconsistent(rounds, state.reviews) : [];
  const lateIds = new Set(late.map((entry) => entry.id));
  const shownRounds = rounds.filter((round) => !lateIds.has(round.id));
  const shownSkipped = [...skipped, ...late];

  return (
    <details className="disclosure leg-review" onToggle={(event) => setOpen(event.currentTarget.open)} data-testid="leg-review">
      <summary>
        <Icon name="target" />
        <span className="grow" style={{ minWidth: 0 }}>
          <span className="summary-title">Leg {leg.index + 1} のアレンジ評価</span>
          <span className="summary-note">残し方・結果 (01 Arrangement Support)</span>
        </span>
        <Icon name="chevronDown" className="chev" />
      </summary>
      <div className="disclosure-body small-text">
        <p className="muted" style={{ marginTop: 0 }}>
          記録された得点と残りから、01 Arrangement Support が「残し方」と「結果」を評価します。記録に狙いは無いため、判断の良し悪しは評価しません。
        </p>
        {state.status === 'loading' ? (
          <p role="status" className="muted">
            評価中…
          </p>
        ) : null}
        {state.status === 'error' ? (
          <p role="alert" data-testid="leg-review-error">
            評価できませんでした: {errorText(state.error.code, state.error.message)}{' '}
            <button type="button" className="btn small" onClick={retry}>
              再試行
            </button>
          </p>
        ) : null}
        {noRecord ? (
          <p className="muted" data-testid="leg-review-no-record">
            この Leg は投擲の記録が無いため判定できません。
          </p>
        ) : reviews ? (
          ([0, 1] as const).map((card) => <SideReview key={card} name={names[card]} side={at(card)} rounds={shownRounds} skipped={shownSkipped} reviews={reviews} />)
        ) : null}
        {state.status === 'done' ? (
          <p className="tiny muted" style={{ marginBottom: 0 }} data-testid="leg-review-engine">
            評価: 01 Arrangement Support {state.engine.appVersion} ({state.engine.commit.slice(0, 7)}) ・ Double Out・セパレートブルとして評価
          </p>
        ) : null}
        {state.status === 'done' && !state.latest ? (
          <p className="tiny muted" style={{ marginBottom: 0 }} data-testid="leg-review-unverified">
            {typeof navigator !== 'undefined' && navigator.onLine === false ? 'オフラインのため、' : ''}
            公開中の 01 Arrangement Support と照合できませんでした。この端末に保存された版で評価しています（最新版か確認できません）。
          </p>
        ) : null}
      </div>
    </details>
  );
}

function SideReview({
  name,
  side,
  rounds,
  skipped,
  reviews,
}: {
  name: string;
  side: 0 | 1;
  rounds: RoundInput[];
  skipped: SkippedRound[];
  reviews: Map<string, RoundReview>;
}): React.JSX.Element {
  const mine = (id: string): boolean => id.split(':')[1] === String(side);
  const roundOf = (id: string): number => Number(id.split(':')[2]);
  const entries = [
    ...rounds.filter((round) => mine(round.id)).map((round) => ({ round: roundOf(round.id), input: round, review: reviews.get(round.id) ?? null, skip: null })),
    ...skipped.filter((entry) => entry.side === side).map((entry) => ({ round: entry.round, input: null, review: null, skip: entry })),
  ].sort((a, b) => a.round - b.round);
  const isAbove = (entry: (typeof entries)[number]): boolean => entry.review?.reason === 'OUT_OF_RANGE' || entry.skip?.reason === 'ABOVE_RANGE';
  const above = entries.filter(isAbove).length;
  const shown = entries.filter((entry) => !isAbove(entry));

  return (
    <section className="leg-review-side">
      <h4 className="section-mini">{name}</h4>
      {shown.length === 0 ? <p className="muted">評価できるラウンドはありません (351 以上からのラウンドは対象外)。</p> : null}
      <ul className="plain-list leg-review-rounds">
        {shown.map((entry) =>
          entry.skip ? (
            <li key={entry.skip.id} className="muted">
              R{entry.round} ・ 判定不能: {SKIP_NOTE[entry.skip.reason]}
            </li>
          ) : entry.input && entry.review ? (
            <li key={entry.input.id}>
              <RoundRow round={entry.round} input={entry.input} review={entry.review} />
            </li>
          ) : null,
        )}
      </ul>
      {above > 0 ? <p className="tiny muted">351 以上から始まったラウンド ({above} 件) は対象外です。</p> : null}
    </section>
  );
}

function RoundRow({ round, input, review }: { round: number; input: RoundInput; review: RoundReview }): React.JSX.Element {
  const outcome = review.outcome;
  const start = review.start;
  const badges: string[] = [];
  if (start?.checkoutChance) badges.push('チェックアウト機会');
  if (review.status === 'not-evaluated') badges.push('評価対象外');
  else {
    if (outcome?.finished) badges.push('アガリ');
    else if (outcome?.tierJa) badges.push(outcome.tierJa);
    if (review.improvementJa) badges.push('テンパイを作れる範囲');
  }
  return (
    <details className="leg-review-round">
      <summary>
        <span>
          R{round} ・ {input.start} → {outcome ? (outcome.finished ? 'アガリ' : outcome.left) : (NOT_EVALUATED_SHORT.get(review.reason ?? '') ?? '—')}
        </span>
        {badges.map((badge) => (
          <span key={badge} className="badge small">
            {badge}
          </span>
        ))}
      </summary>
      <div className="leg-review-detail">
        {review.noteJa ? <p>{review.noteJa}</p> : null}
        {start?.recommended ? (
          <p>
            開始時の推奨 (残り {start.left}): <strong>{start.recommended.routeText}</strong>
            {start.recommended.leave !== null ? ` → 残り ${start.recommended.leave}` : ''} <span className="muted">({start.recommended.gradeLabel})</span>
          </p>
        ) : null}
        {outcome && !outcome.finished ? (
          <>
            <p>
              残した数字: <strong>{outcome.left}</strong>
              {outcome.tierJa ? ` ・ ${outcome.tierJa}` : ''}
              {outcome.profileJa ? ` ・ ${outcome.profileJa}` : ''}
            </p>
            {outcome.standardRoute ? <p>次のラウンドの基準ルート: {outcome.standardRoute}</p> : null}
            {outcome.reasons.length > 0 ? (
              <ul className="leg-review-reasons">
                {outcome.reasons.map((reason) => (
                  <li key={reason.label} className={`is-${reason.polarity}`}>
                    <strong>{reason.label}</strong>: {reason.summary}
                  </li>
                ))}
              </ul>
            ) : null}
          </>
        ) : null}
        {review.alternatives.length > 0 ? (
          <>
            <p style={{ marginBottom: 4 }}>3 本で届いた残し方 (01 Arrangement Support の上位案):</p>
            <ul className="leg-review-reasons">
              {review.alternatives.map((alternative) => (
                <li key={alternative.routeText}>
                  {alternative.routeText} → 残り {alternative.leave}
                  {alternative.tierJa ? ` ・ ${alternative.tierJa}` : ''} <span className="muted">({alternative.gradeLabel})</span>
                </li>
              ))}
            </ul>
          </>
        ) : null}
        {review.improvementJa ? <p>{review.improvementJa}</p> : null}
      </div>
    </details>
  );
}
