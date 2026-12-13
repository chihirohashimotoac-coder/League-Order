import { useCallback, useEffect, useMemo, useState } from 'react';
import type { ThrowLeg } from '../matches/parse';
import { EngineError, requestEngine, type EngineInfo } from './engineClient';
import { RULES, parseLegReview, roundsKey, roundsOfLeg, type RoundInput, type RoundReview, type SkippedRound } from './review';
import type { InRule } from './matchRules';

export type LegReviewState =
  | { status: 'idle' }
  | { status: 'loading' }
  /** `latest`: the engine that answered is the one 01 Arrangement Support has published (checked just now). */
  | { status: 'done'; reviews: Map<string, RoundReview>; engine: EngineInfo; latest: boolean }
  | { status: 'error'; error: EngineError };

/**
 * The evaluation of one finished 01 leg, asked for only while `open` (the panel is opened) —
 * never at start-up, never for legs nobody looks at. Each opening asks again: the engine client
 * checks first that the engine is the published one, and the engine answers a request it has
 * already answered without working it out again. Failures are shown by the panel; the rest of
 * the game view does not depend on them.
 *
 * `rulesKey` names the rules the leg is evaluated under (`matchRules.evaluationKey`): it is part of
 * the request, so changing or clearing the rules drops every earlier answer, one still on its way included.
 * `inRule` decides which visits up to each side's first score are sent (`roundsOfLeg`).
 */
export function useLegReview(
  leg: ThrowLeg | null,
  open: boolean,
  rulesKey: string | null,
  inRule: InRule | null = null,
): { rounds: RoundInput[]; skipped: SkippedRound[]; state: LegReviewState; retry: () => void } {
  const { rounds, skipped } = useMemo(() => (leg && rulesKey ? roundsOfLeg(leg, inRule) : { rounds: [], skipped: [] }), [leg, rulesKey, inRule]);
  const requestId = rounds.length && rulesKey ? `leg-${rulesKey}-${roundsKey(rounds)}` : null;
  // Tagged with the request it answers, so a corrected record never shows the earlier answer.
  const [tagged, setState] = useState<{ requestId: string | null; state: LegReviewState }>({ requestId: null, state: { status: 'idle' } });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!open || !requestId) {
      setState({ requestId, state: { status: 'idle' } });
      return;
    }
    let live = true;
    setState({ requestId, state: { status: 'loading' } });
    requestEngine('evaluate-rounds', requestId, { rules: RULES, rounds })
      .then(({ data, engine, latest }) => {
        const reviews = parseLegReview(data.rounds, rounds);
        if (!reviews) throw new EngineError('BAD_RESPONSE', '評価エンジンの応答を読めません。');
        if (live) setState({ requestId, state: { status: 'done', reviews, engine, latest } });
      })
      .catch((error: unknown) => {
        if (live) setState({ requestId, state: { status: 'error', error: error instanceof EngineError ? error : new EngineError('ENGINE_ERROR', '評価できませんでした。') } });
      });
    return () => {
      live = false;
    };
    // `rounds` is not a dependency: it follows `requestId` (its fingerprint).
  }, [open, requestId, attempt]);

  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  const state: LegReviewState = tagged.requestId === requestId ? tagged.state : open && requestId ? { status: 'loading' } : { status: 'idle' };
  return { rounds, skipped, state, retry };
}
