import { useState } from 'react';
import { Icon } from '../../components/icons';
import type { ThrowLeg } from '../matches/parse';
import { useArrangeReviewEnabled } from './preference';
import { afterInconsistent, type RoundInput, type RoundReview, type SkippedRound } from './review';
import { useLegReview } from './useLegReview';
import {
  BULL_LABELS,
  OUT_LABELS,
  OWNER_CHECKED_ON,
  TDO_DOCUMENTS,
  evaluationKey,
  inRuleOf,
  resolveRules,
  saveUserRules,
  useStoredRule,
  type BullRule,
  type GameRuleContext,
  type InRule,
  type OutRule,
  type RuleVerdict,
} from './matchRules';

const rulesText = (out: OutRule | null, bull: BullRule | null): string => [out ? OUT_LABELS[out] : null, bull ? BULL_LABELS[bull] : null].filter(Boolean).join('・');

/** What the leg is evaluated under, in a few words (the panel's summary and its footer). */
function basisText(verdict: RuleVerdict): string {
  if (verdict.kind === 'owner') return 'ルール確認済み・オーナー確認';
  if (verdict.kind === 'user') return '利用者指定';
  return '標準ルール';
}

/**
 * Where the rules come from — 標準ルールで評価 / ルール確認済み (オーナー確認) / 利用者指定 / 非対応ルール /
 * 判定不能 — and, when the user may settle them, the choice for this game (folded away for a standard game).
 */
function RuleStatus({ verdict, mid, inRule, retry }: { verdict: RuleVerdict; mid: string | null; inRule: { rule: InRule; label: string } | null; retry?: () => void }): React.JSX.Element {
  const [editing, setEditing] = useState(false);
  const choosable = mid !== null && (verdict.kind !== 'unknown' || verdict.choosable);
  const chosen = verdict.rules;
  // Settled without a choice (the owner's confirmation, the standard): the choice is folded away until asked for.
  const open = choosable && (editing || verdict.kind === 'unknown' || verdict.kind === 'unsupported');
  const badge = { owner: 'ルール確認済み (オーナー確認)', user: '利用者指定', standard: '標準ルールで評価', unsupported: '非対応ルール', unknown: '判定不能' }[verdict.kind];
  return (
    <div className="rule-status" data-testid="rule-status" data-kind={verdict.kind}>
      <p style={{ margin: 0 }}>
        <span className="badge small">{badge}</span>{' '}
        {verdict.kind === 'owner' || verdict.kind === 'standard' ? 'ダブルアウト・セパレートブル' : chosen ? rulesText(chosen.out, chosen.bull) : ''}
        {choosable && !open ? (
          <>
            {' '}
            <button type="button" className="btn small" onClick={() => setEditing(true)} data-testid="rule-edit">
              {verdict.kind === 'user' ? '変更' : 'ルールが違う場合'}
            </button>
          </>
        ) : null}
      </p>
      <p className="tiny muted" style={{ margin: '4px 0 0' }} data-testid="rule-source">
        {verdict.kind === 'owner' ? `根拠: ${verdict.organization} のルールとしてオーナーが確認 (確認日 ${OWNER_CHECKED_ON})。` : null}
        {verdict.kind === 'standard' ? 'n01 の 01 ゲームをセパレートブル・ダブルアウトとして評価しています。' : null}
        {verdict.kind === 'user' ? 'この試合だけに、この端末で指定したルールです。' : null}
        {verdict.kind === 'unknown' ? verdict.note : null}
        {verdict.kind === 'unknown' && retry ? (
          <>
            {' '}
            <button type="button" className="btn small" onClick={retry} data-testid="rule-retry">
              再取得
            </button>
          </>
        ) : null}
      </p>
      {inRule ? (
        <p className="tiny muted" style={{ margin: '4px 0 0' }} data-testid="rule-in">
          入り方: {inRule.rule === 'double' ? 'ダブルイン' : 'ストレートイン'} ({inRule.label}。出典:{' '}
          {TDO_DOCUMENTS.map((doc, i) => (
            <span key={doc.url}>
              {i > 0 ? '・' : null}
              <a href={doc.url} target="_blank" rel="noreferrer noopener">
                {doc.title}
              </a>
            </span>
          ))}
          )
        </p>
      ) : null}
      {open && mid ? <RulePicker mid={mid} out={chosen?.out ?? null} bull={chosen?.bull ?? null} /> : null}
    </div>
  );
}

/** The rules of this game alone, saved on this device. Nothing is pre-selected; a choice that could not be saved is not used. */
function RulePicker({ mid, out, bull }: { mid: string; out: OutRule | null; bull: BullRule | null }): React.JSX.Element {
  const [failed, setFailed] = useState(false);
  const save = (nextOut: OutRule | null, nextBull: BullRule | null): void => setFailed(!saveUserRules(mid, nextOut === null && nextBull === null ? null : { out: nextOut, bull: nextBull }));
  const select = <T extends string>(id: string, labels: Record<T, string>, value: T | null, onChange: (next: T | null) => void): React.JSX.Element => (
    <select value={value ?? ''} onChange={(event) => onChange((event.target.value || null) as T | null)} data-testid={id}>
      <option value="">未確認</option>
      {(Object.keys(labels) as T[]).map((key) => (
        <option key={key} value={key}>
          {labels[key]}
        </option>
      ))}
    </select>
  );
  return (
    <fieldset className="rule-picker" data-testid="rule-picker">
      <legend className="tiny">この試合のルールを指定</legend>
      <label>
        <span>上がり方</span>
        {select('rule-out', OUT_LABELS, out, (next) => save(next, bull))}
      </label>
      <label>
        <span>ブル</span>
        {select('rule-bull', BULL_LABELS, bull, (next) => save(out, next))}
      </label>
      <p className="tiny muted" style={{ margin: 0 }} data-testid="rule-scope">
        この試合 (ゲーム) だけに使い、ほかの試合には引き継ぎません。この端末にだけ保存します。評価できるのはダブルアウト・セパレートブルだけです。
      </p>
      {failed ? (
        <p role="alert" className="tiny" style={{ margin: 0 }} data-testid="rule-save-failed">
          この端末に保存できなかったため、指定は反映していません。
        </p>
      ) : null}
      {out !== null || bull !== null ? (
        <button type="button" className="btn small" onClick={() => save(null, null)} data-testid="rule-clear">
          指定を解除
        </button>
      ) : null}
    </fieldset>
  );
}

const SKIP_NOTE: Record<SkippedRound['reason'], string> = {
  ABOVE_RANGE: '',
  NO_START: '開始の残りが記録に無いため判定できません。',
  GAP: '前のラウンドの記録が欠けているため、開始の残りが分からず判定できません。',
  AFTER_INCONSISTENT: '前のラウンドの記録のつじつまが合わないため、開始の残りが分からず判定できません。',
  DUPLICATE: '同じラウンドに食い違う記録が複数あるため、このラウンド以降は開始の残りが分からず判定できません。',
  NO_DARTS: '上がりの本数が記録に無いため判定できません。',
  LEG_MISMATCH: '上がり・勝者・先攻後攻・終了時の残りの記録が互いに合わないため、この Leg は判定できません。',
  UNREADABLE: '読み取れない投擲の記録があるため、この Leg は判定できません。',
  BEFORE_START: '最初の得点より前のラウンド (0 点) のため評価しません (入り方を確認できない試合では、入る前かどうかを区別できません)。',
  START_ROUND: '最初に得点したラウンドのため評価しません (ダブルインでは、入る前に投げた本数を記録から再現できません)。',
  RULE_MISMATCH: '最初の得点が、ダブルインでは出せない点数として記録されています。記録とルールが合わないため、この Leg は判定できません。',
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
 * 01 Arrangement Support is asked for Double Out with a separate bull only, so a leg is evaluated only
 * when its game is evaluated under them (`matchRules`: the owner's confirmation, the user's choice for
 * the game, or the standard for n01's 01 games). Otherwise the panel says why (docs/ARRANGE_INTEGRATION.md §4.1).
 */
export function LegReview({
  leg,
  names,
  at,
  rules = null,
}: {
  leg: ThrowLeg;
  names: [string, string];
  at: (side: 0 | 1) => 0 | 1;
  /** The game the leg belongs to (where its record came from; league, season, game slot), as read from n01. */
  rules?: GameRuleContext | null;
}): React.JSX.Element | null {
  const enabled = useArrangeReviewEnabled();
  const [open, setOpen] = useState(false);
  const mid = rules?.mid ?? null;
  const own = useStoredRule(mid);
  const verdict = resolveRules(rules, own, leg.start);
  const inRule = inRuleOf(rules, leg);
  const rulesKey = evaluationKey(verdict, inRule?.rule ?? null);
  const { rounds, skipped, state, retry } = useLegReview(enabled ? leg : null, open, rulesKey, inRule?.rule ?? null);
  if (!enabled || !leg.ended || leg.bull) return null;
  if (!rulesKey) {
    return (
      <details className="disclosure leg-review" onToggle={(event) => setOpen(event.currentTarget.open)} data-testid="leg-review">
        <summary>
          <Icon name="target" />
          <span className="grow" style={{ minWidth: 0 }}>
            <span className="summary-title">Leg {leg.index + 1} のアレンジ評価</span>
            <span className="summary-note">{verdict.kind === 'unsupported' ? '評価対象外 (非対応ルール)' : '判定不能 (ルールを確定できません)'}</span>
          </span>
          <Icon name="chevronDown" className="chev" />
        </summary>
        <div className="disclosure-body small-text">
          <p className="muted" style={{ marginTop: 0 }} data-testid="leg-review-rules">
            {verdict.kind === 'unsupported' ? '01 Arrangement Support が評価できるのは、ダブルアウト・セパレートブルの試合だけです。' : 'ルールを推測して評価することはしません。'}
          </p>
          <RuleStatus key={verdict.kind} verdict={verdict} mid={mid} inRule={inRule} retry={rules?.retry} />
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
          <span className="summary-note">残し方・結果 ({basisText(verdict)})</span>
        </span>
        <Icon name="chevronDown" className="chev" />
      </summary>
      <div className="disclosure-body small-text">
        <p className="muted" style={{ marginTop: 0 }}>
          記録された得点と残りから、01 Arrangement Support が「残し方」と「結果」を評価します。記録に狙いは無いため、判断の良し悪しは評価しません。
        </p>
        <RuleStatus key={verdict.kind} verdict={verdict} mid={mid} inRule={inRule} retry={rules?.retry} />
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
            評価: 01 Arrangement Support {state.engine.appVersion} ({state.engine.commit.slice(0, 7)}) ・ ダブルアウト・セパレートブルとして評価 ({basisText(verdict)})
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
