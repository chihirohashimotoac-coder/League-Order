import { useState } from 'react';
import { Icon } from '../../components/icons';
import type { ThrowLeg } from '../matches/parse';
import { useArrangeReviewEnabled } from './preference';
import { afterInconsistent, type RoundInput, type RoundReview, type SkippedRound } from './review';
import { useLegReview } from './useLegReview';
import {
  BULL_LABELS,
  OUT_LABELS,
  evaluationGate,
  isUnsaved,
  resolveRules,
  ruleScopes,
  saveUserRules,
  useStoredRules,
  type BullRule,
  type GameRuleContext,
  type OfficialGame,
  type OfficialRuleSource,
  type OutRule,
  type RuleScope,
  type RuleVerdict,
} from './matchRules';

/** A leg shown without its game (no caller passes one): nothing to look the rules up by. */
const NO_CONTEXT: RuleVerdict = { kind: 'unknown', reason: 'NO_SOURCE', note: 'この試合のルールを確認できません。', official: null, partial: null, scope: null };

function blockedNote(verdict: RuleVerdict): string {
  if (verdict.kind === 'unsupported') return '評価対象外 (01AS 非対応のルール)';
  if (verdict.kind === 'unknown') return '評価対象外 (ルール未確認)';
  return '評価対象外 (この Leg にルールを当てはめられません)';
}

/** Which items came from the rulebook and which from the user, for the panel's notes. */
function basisText(verdict: RuleVerdict): string {
  if (verdict.kind === 'official') return verdict.source.basis === 'owner' ? '公式ルール (オーナー確認)' : '公式ルール';
  if (verdict.kind !== 'user' || !verdict.official) return '利用者による指定';
  const of = (official: boolean): string => (official ? '公式ルール' : '利用者による指定');
  return `上がり方: ${of(verdict.official.source.out !== null)} / ブル: ${of(verdict.official.source.bull !== null)}`;
}

function SourceLine({ source }: { source: OfficialRuleSource }): React.JSX.Element {
  const links = source.documents.map((doc, i) => (
    <span key={doc.url}>
      {i > 0 ? '・' : null}
      <a href={doc.url} target="_blank" rel="noreferrer noopener">
        {doc.title}
      </a>
    </span>
  ));
  return (
    <p className="tiny muted" style={{ margin: '4px 0 0' }} data-testid="rule-source">
      {source.basis === 'owner' ? (
        <>
          根拠: {source.organization} のルールとしてオーナーが確認 (確認日 {source.checkedOn})
          {links.length ? <> ・ 入り方の出典: {links}</> : null}
        </>
      ) : (
        <>
          出典: {source.organization} {links}(確認日 {source.checkedOn})
        </>
      )}
    </p>
  );
}

/** The game format and in rule the source names, when it names this game's. */
const gameText = (game: OfficialGame | null): string => (game ? ` ・ ${game.label} (${game.in === 'double' ? 'ダブルイン' : 'ストレートイン'})` : '');

const rulesText = (out: OutRule | null, bull: BullRule | null): string => [out ? OUT_LABELS[out] : null, bull ? BULL_LABELS[bull] : null].filter(Boolean).join('・');

/**
 * Where the rules come from — 公式ルール確認済み / 利用者による指定 / ルール未確認 / 01AS 非対応 — and,
 * when no rulebook settles them all, the choice of the rest (never pre-selected), for this game alone
 * unless the user shares it with the games of the same format.
 */
function RuleStatus({ verdict, context }: { verdict: RuleVerdict; context: GameRuleContext | null }): React.JSX.Element {
  const [editing, setEditing] = useState(false);
  if (verdict.kind === 'official' || (verdict.kind === 'unsupported' && verdict.by === 'official')) {
    const source = verdict.source!;
    return (
      <div className="rule-status" data-testid="rule-status" data-kind={verdict.kind === 'official' ? 'official' : 'unsupported'}>
        <p style={{ margin: 0 }}>
          <span className="badge small">{verdict.kind === 'official' ? (source.basis === 'owner' ? '公式ルール確認済み (オーナー確認)' : '公式ルール確認済み') : '01AS 非対応のルール (公式)'}</span>{' '}
          {rulesText(source.out, source.bull)}
          {verdict.kind === 'official' ? gameText(verdict.game) : ''}
        </p>
        <SourceLine source={source} />
      </div>
    );
  }
  const official = verdict.official;
  const scopes = context ? ruleScopes(context) : { match: null, shared: null };
  const chosen = verdict.kind === 'user' ? verdict.rules : verdict.kind === 'unsupported' ? { out: verdict.out, bull: verdict.bull } : verdict.partial;
  const picker =
    scopes.match && (verdict.kind !== 'user' || editing) ? (
      <RulePicker
        scopes={scopes}
        current={verdict.scope}
        out={chosen?.out ?? null}
        bull={chosen?.bull ?? null}
        fixedOut={official?.source.out ?? null}
        fixedBull={official?.source.bull ?? null}
      />
    ) : null;
  const badge = verdict.kind === 'user' ? '利用者による指定' : verdict.kind === 'unknown' ? 'ルール未確認' : '01AS 非対応のルール';
  const kind = verdict.kind === 'user' ? 'user' : verdict.kind === 'unknown' ? 'unknown' : 'unsupported';
  const userPart = verdict.kind === 'unknown' ? '' : rulesText(official?.source.out ? null : chosen?.out ?? null, official?.source.bull ? null : chosen?.bull ?? null);
  return (
    <div className="rule-status" data-testid="rule-status" data-kind={kind}>
      {official ? (
        <div data-testid="rule-official-part">
          <p style={{ margin: 0 }}>
            <span className="badge small">
              公式で確認済み: {[official.source.out ? '上がり方' : null, official.source.bull ? 'ブル' : null, official.game ? '入り方' : null].filter(Boolean).join('・')}
            </span>{' '}
            {rulesText(official.source.out, official.source.bull)}
            {gameText(official.game)}
          </p>
          <SourceLine source={official.source} />
        </div>
      ) : null}
      <p style={{ margin: official ? '6px 0 0' : 0 }}>
        <span className="badge small">{badge}</span> {userPart}
        {verdict.kind !== 'unknown' ? (
          <>
            {' '}
            <span className="tiny muted">(公式ルールの確認ではありません)</span>
          </>
        ) : null}{' '}
        {verdict.kind === 'user' && !editing ? (
          <button type="button" className="btn small" onClick={() => setEditing(true)} data-testid="rule-edit">
            変更
          </button>
        ) : null}
      </p>
      {verdict.scope && !picker ? <p className="tiny muted" style={{ margin: '4px 0 0' }}>適用範囲: {verdict.scope.label}</p> : null}
      {picker ?? (verdict.kind === 'unknown' ? <p className="tiny muted">この試合はルールを指定できません。</p> : null)}
      {[scopes.match, scopes.shared].some((scope) => scope && isUnsaved(scope.key)) ? (
        <p role="alert" className="tiny" style={{ margin: '4px 0 0' }} data-testid="rule-save-failed">
          この端末に保存できませんでした。このタブを閉じると (再読み込みすると)、この指定は消えます。
        </p>
      ) : null}
    </div>
  );
}

function RulePicker({
  scopes,
  current,
  out,
  bull,
  fixedOut,
  fixedBull,
}: {
  scopes: { match: RuleScope | null; shared: RuleScope | null };
  /** Where the choice shown is stored (`null`: nothing chosen yet). */
  current: RuleScope | null;
  out: OutRule | null;
  bull: BullRule | null;
  /** Items the rulebook settles: shown, not chosen. */
  fixedOut: OutRule | null;
  fixedBull: BullRule | null;
}): React.JSX.Element {
  // Shared only when the user says so: by default a choice is for this game alone. A stored choice
  // says where it is (another tab may move it); the box only remembers the wish before anything is chosen.
  const [draftShare, setDraftShare] = useState(false);
  const share = current ? current.key === scopes.shared?.key : draftShare;
  const target = share && scopes.shared ? scopes.shared : scopes.match!;
  const save = (nextOut: OutRule | null, nextBull: BullRule | null, toShared: boolean): void => {
    const to = toShared && scopes.shared ? scopes.shared : scopes.match!;
    const cleared = nextOut === null && nextBull === null;
    const changes: [string, { out: OutRule | null; bull: BullRule | null } | null][] = [[cleared ? (current?.key ?? to.key) : to.key, cleared ? null : { out: nextOut, bull: nextBull }]];
    if (!cleared && current && current.key !== to.key) changes.push([current.key, null]);
    saveUserRules(changes);
  };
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
      <legend className="tiny">{fixedOut || fixedBull ? '公式文書に無い項目を指定' : 'この試合のルールを指定'}</legend>
      <label>
        <span>上がり方</span>
        {fixedOut ? <strong data-testid="rule-out-fixed">{OUT_LABELS[fixedOut]} (公式)</strong> : select('rule-out', OUT_LABELS, out, (next) => save(next, bull, share))}
      </label>
      <label>
        <span>ブル</span>
        {fixedBull ? <strong data-testid="rule-bull-fixed">{BULL_LABELS[fixedBull]} (公式)</strong> : select('rule-bull', BULL_LABELS, bull, (next) => save(out, next, share))}
      </label>
      {scopes.shared ? (
        <label className="rule-share">
          <input
            type="checkbox"
            checked={share}
            onChange={(event) => {
              setDraftShare(event.target.checked);
              // Moving a choice is the only way a shared one is removed: on this explicit untick.
              if (current) save(out, bull, event.target.checked);
            }}
            data-testid="rule-share"
          />
          <span>{scopes.shared.label}に使う</span>
        </label>
      ) : null}
      <p className="tiny muted" style={{ margin: 0 }} data-testid="rule-scope">
        適用範囲: {target.label}。ほかのシーズン・形式には引き継ぎません。この端末にだけ保存し、公式ルールの確認としては扱いません。評価できるのはダブルアウト・セパレートブルだけです。
      </p>
      {out !== null || bull !== null ? (
        <button type="button" className="btn small" onClick={() => save(null, null, share)} data-testid="rule-clear">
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
 * only when its game is known to play them (`matchRules`): an official rulebook checked for this
 * league, season and game, or the rules the user chose for it. n01 records neither, and the rules
 * are never guessed: otherwise the panel says why and where to set them (docs/ARRANGE_INTEGRATION.md §4.1).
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
  /** The game the leg belongs to (league, season, game slot), as read from n01. */
  rules?: GameRuleContext | null;
}): React.JSX.Element | null {
  const enabled = useArrangeReviewEnabled();
  const [open, setOpen] = useState(false);
  const stored = useStoredRules();
  const verdict = rules ? resolveRules(rules, stored) : NO_CONTEXT;
  const gate = evaluationGate(verdict, rules, leg);
  const rulesKey = 'key' in gate ? gate.key : null;
  const { rounds, skipped, state, retry } = useLegReview(enabled ? leg : null, open, rulesKey);
  if (!enabled || !leg.ended || leg.bull) return null;
  if (!rulesKey) {
    return (
      <details className="disclosure leg-review" onToggle={(event) => setOpen(event.currentTarget.open)} data-testid="leg-review">
        <summary>
          <Icon name="target" />
          <span className="grow" style={{ minWidth: 0 }}>
            <span className="summary-title">Leg {leg.index + 1} のアレンジ評価</span>
            <span className="summary-note">{blockedNote(verdict)}</span>
          </span>
          <Icon name="chevronDown" className="chev" />
        </summary>
        <div className="disclosure-body small-text">
          <p className="muted" style={{ marginTop: 0 }} data-testid="leg-review-rules">
            {'blocked' in gate ? gate.blocked : ''} ルールを推測して評価することはしません。
          </p>
          <RuleStatus key={verdict.kind} verdict={verdict} context={rules} />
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
          <span className="summary-note">残し方・結果 ({verdict.kind === 'official' ? (verdict.source.basis === 'owner' ? '公式ルール確認済み・オーナー確認' : '公式ルール確認済み') : verdict.official ? '公式ルールと利用者の指定' : '利用者が指定したルール'})</span>
        </span>
        <Icon name="chevronDown" className="chev" />
      </summary>
      <div className="disclosure-body small-text">
        <p className="muted" style={{ marginTop: 0 }}>
          記録された得点と残りから、01 Arrangement Support が「残し方」と「結果」を評価します。記録に狙いは無いため、判断の良し悪しは評価しません。
        </p>
        <RuleStatus key={verdict.kind} verdict={verdict} context={rules} />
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
