import { useCallback, useEffect, useMemo, useState } from 'react';
import type { ThrowLeg } from '../matches/parse';
import { EngineError, requestEngine, type EngineInfo } from './engineClient';
import { RULES, parseLegReview, roundsKey, roundsOfLeg, type RoundInput, type RoundReview, type SkippedRound } from './review';

export type LegReviewState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'done'; reviews: Map<string, RoundReview>; engine: EngineInfo }
  | { status: 'error'; error: EngineError };

/** Answers already received this session, by request: reopening a leg does not ask again. */
const answers = new Map<string, { reviews: Map<string, RoundReview>; engine: EngineInfo }>();
const MAX_ANSWERS = 100;

/**
 * The evaluation of one finished 01 leg, asked for only while `open` (the panel is opened) —
 * never at start-up, never for legs nobody looks at. Failures are shown by the panel; the rest of
 * the game view does not depend on them.
 */
export function useLegReview(leg: ThrowLeg | null, open: boolean): { rounds: RoundInput[]; skipped: SkippedRound[]; state: LegReviewState; retry: () => void } {
  const { rounds, skipped } = useMemo(() => (leg ? roundsOfLeg(leg) : { rounds: [], skipped: [] }), [leg]);
  const requestId = rounds.length ? `leg-${roundsKey(rounds)}` : null;
  const [state, setState] = useState<LegReviewState>({ status: 'idle' });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!open || !requestId) {
      setState({ status: 'idle' });
      return;
    }
    const held = answers.get(requestId);
    if (held) {
      setState({ status: 'done', ...held });
      return;
    }
    let live = true;
    setState({ status: 'loading' });
    requestEngine('evaluate-rounds', requestId, { rules: RULES, rounds })
      .then(({ data, engine }) => {
        const reviews = parseLegReview(data.rounds, rounds);
        if (!reviews) throw new EngineError('BAD_RESPONSE', '評価エンジンの応答を読めません。');
        if (answers.size >= MAX_ANSWERS) answers.delete(answers.keys().next().value as string);
        answers.set(requestId, { reviews, engine });
        if (live) setState({ status: 'done', reviews, engine });
      })
      .catch((error: unknown) => {
        if (live) setState({ status: 'error', error: error instanceof EngineError ? error : new EngineError('ENGINE_ERROR', '評価できませんでした。') });
      });
    return () => {
      live = false;
    };
    // `rounds` is not a dependency: it follows `requestId` (its fingerprint).
  }, [open, requestId, attempt]);

  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  return { rounds, skipped, state, retry };
}

/** For tests. */
export function clearLegReviewsForTests(): void {
  answers.clear();
}
