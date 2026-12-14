import { ClaimLedger } from './ledger.js';
import type { ConvergenceReason, LedgerSnapshot, VerdictStatus } from './schema.js';

export interface ConvergenceCheckInput {
  round: number;
  maxRounds: number;
  newAssertsInRound: number;
  newChallengesInRound: number;
  /** Number of applied CONCEDE / REVISE / DEFEND operations in this round. */
  resolvedOpsInRound?: number;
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
 * 1. At least one challenge exists, all challenges have been explicitly responded to (0 open), and no new ASSERT or CHALLENGE occurred this round.
 * 2. 2 consecutive rounds produced 0 substantive ledger operations (ASSERT, CHALLENGE, CONCEDE, REVISE, DEFEND).
 * 3. Reached `maxRounds`.
 */
export function checkConvergence(input: ConvergenceCheckInput): ConvergenceDecision {
  const {
    round,
    maxRounds,
    newAssertsInRound,
    newChallengesInRound,
    resolvedOpsInRound = 0,
    consecutiveStagnantRounds,
    ledger,
  } = input;

  const openChallenges = ledger.getOpenChallenges().length;
  const totalChallenges = ledger.getChallenges().length;
  const isStagnantRound =
    newAssertsInRound === 0 && newChallengesInRound === 0 && resolvedOpsInRound === 0;
  const nextConsecutiveStagnantRounds = isStagnantRound ? consecutiveStagnantRounds + 1 : 0;

  if (
    totalChallenges > 0 &&
    openChallenges === 0 &&
    newChallengesInRound === 0 &&
    newAssertsInRound === 0
  ) {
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
      summary: `Information entropy exhausted: ${nextConsecutiveStagnantRounds} consecutive rounds with 0 substantive ledger operations.`,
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
 * - At least one formal challenge was raised (refusing zero-challenge false consensus), AND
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
  if (liveClaimIds.size === 0 || snapshot.challenges.length === 0) {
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
