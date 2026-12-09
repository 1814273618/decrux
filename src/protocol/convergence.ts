import { ClaimLedger } from './ledger.js';
import type { ConvergenceReason, LedgerSnapshot, VerdictStatus } from './schema.js';

export interface ConvergenceCheckInput {
  round: number;
  maxRounds: number;
  newAssertsInRound: number;
  newChallengesInRound: number;
  consecutiveStagnantRounds: number;
  ledger: ClaimLedger;
}

export interface ConvergenceDecision {
  shouldStop: boolean;
  reason?: ConvergenceReason;
  summary?: string;
  nextConsecutiveStagnantRounds: number;
}

/**
 * Convergence & Stagnation Circuit Breaker.
 *
 * Stops the deliberation early when any of these conditions hold:
 * 1. All challenges have been explicitly responded to (0 open) AND no new challenges were raised this round.
 * 2. 2 consecutive rounds produced 0 new valid ASSERTs and 0 new valid CHALLENGEs (information entropy exhausted).
 * 3. Reached `maxRounds`.
 */
export function checkConvergence(input: ConvergenceCheckInput): ConvergenceDecision {
  const {
    round,
    maxRounds,
    newAssertsInRound,
    newChallengesInRound,
    consecutiveStagnantRounds,
    ledger,
  } = input;

  const openChallenges = ledger.getOpenChallenges().length;
  const isStagnantRound = newAssertsInRound === 0 && newChallengesInRound === 0;
  const nextConsecutiveStagnantRounds = isStagnantRound ? consecutiveStagnantRounds + 1 : 0;

  if (openChallenges === 0 && newChallengesInRound === 0) {
    return {
      shouldStop: true,
      reason: 'ALL_CHALLENGES_RESOLVED',
      summary: `All challenges explicitly addressed with 0 new disputes in Round ${round}.`,
      nextConsecutiveStagnantRounds,
    };
  }

  if (nextConsecutiveStagnantRounds >= 2) {
    return {
      shouldStop: true,
      reason: 'STAGNATION',
      summary: `Information entropy exhausted: ${nextConsecutiveStagnantRounds} consecutive rounds with 0 new ASSERT and 0 new CHALLENGE operations.`,
      nextConsecutiveStagnantRounds,
    };
  }

  if (round >= maxRounds) {
    return {
      shouldStop: true,
      reason: 'MAX_ROUNDS_REACHED',
      summary: `Reached configured round cap (${maxRounds} rounds) with ${openChallenges} open challenge(s).`,
      nextConsecutiveStagnantRounds,
    };
  }

  return {
    shouldStop: false,
    nextConsecutiveStagnantRounds,
  };
}

/**
 * Deterministic final verdict status.
 *
 * Returns `CONVERGED` ONLY when:
 * - There is at least one surviving claim, AND
 * - Zero `open` challenges remain, AND
 * - Zero `rebutted` (defended-but-unresolved) challenges remain on live claims.
 *
 * Otherwise returns `UNRESOLVED_SPLIT` — explicitly refusing to fabricate false consensus.
 */
export function determineVerdictStatus(ledger: ClaimLedger | LedgerSnapshot): VerdictStatus {
  const snapshot = ledger instanceof ClaimLedger ? ledger.snapshot() : ledger;
  const liveClaimIds = new Set(
    snapshot.claims.filter((c) => c.status !== 'conceded').map((c) => c.id),
  );
  if (liveClaimIds.size === 0) {
    return 'UNRESOLVED_SPLIT';
  }

  const hasOpenChallenge = snapshot.challenges.some((ch) => ch.status === 'open');
  if (hasOpenChallenge) {
    return 'UNRESOLVED_SPLIT';
  }

  const hasUnresolvedRebuttalOnLiveClaim = snapshot.challenges.some(
    (ch) => ch.status === 'rebutted' && liveClaimIds.has(ch.targetClaimId),
  );
  if (hasUnresolvedRebuttalOnLiveClaim) {
    return 'UNRESOLVED_SPLIT';
  }

  return 'CONVERGED';
}
