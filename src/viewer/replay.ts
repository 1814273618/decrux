import type {
  AgentId,
  AppliedOperationRecord,
  Challenge,
  Claim,
  DeliberationTrace,
  LedgerSnapshot,
  TokenUsage,
  TurnAttemptTrace,
} from '../protocol/schema.js';

export interface ReplayStep {
  index: number;
  phase: 0 | 1;
  round: number;
  isSettlement?: boolean;
  agent: AgentId | 'BOTH';
  title: string;
  subtitle: string;
  positionSummary?: string;
  positionSummaryA?: string;
  positionSummaryB?: string;
  attempts: TurnAttemptTrace[];
  appliedOperations: AppliedOperationRecord[];
  gateRejectionsInStep: number;
  blockedConcessionsInStep: number;
  gateExhausted: boolean;
  usage: TokenUsage;
  latencyMs: number;
  ledgerSnapshot: LedgerSnapshot;
}

export interface ReplayTimeline {
  runId: string;
  question: string;
  preset: string;
  totalSteps: number;
  steps: ReplayStep[];
}

function emptyUsage(): TokenUsage {
  return {
    promptTokens: 0,
    completionTokens: 0,
    totalTokens: 0,
    reasoningTokens: 0,
  };
}

function sumUsage(items: TokenUsage[]): TokenUsage {
  const total = emptyUsage();
  for (const u of items) {
    total.promptTokens += u.promptTokens;
    total.completionTokens += u.completionTokens;
    total.totalTokens += u.totalTokens;
    if (u.reasoningTokens !== undefined) {
      total.reasoningTokens = (total.reasoningTokens ?? 0) + u.reasoningTokens;
    }
  }
  return total;
}

/**
 * Reconstructs a deterministic step-by-step replay timeline from any V0.1/V0.2 `trace.json`,
 * including exact incremental `ClaimLedger` snapshots after Phase 0 and every Round/Agent turn.
 */
export function buildReplayTimeline(trace: DeliberationTrace): ReplayTimeline {
  const finalClaimMap = new Map(trace.finalLedger.claims.map((c) => [c.id, c]));

  const normalizeEv = (s: string) => s.trim().toLowerCase().replace(/[。.;；,，\s]+$/g, '');

  // Collect evidence strings added during DEFEND ops as a fallback for legacy v0.1.0 traces
  // whose ASSERT records predate storing initial `evidence`.
  const defendEvidenceByClaim = new Map<string, Set<string>>();
  for (const round of trace.rounds) {
    for (const turn of round.turns) {
      for (const op of turn.appliedOperations) {
        if (op.op === 'DEFEND' && op.evidence.length > 0) {
          let set = defendEvidenceByClaim.get(op.targetClaimId);
          if (!set) {
            set = new Set<string>();
            defendEvidenceByClaim.set(op.targetClaimId, set);
          }
          for (const ev of op.evidence) {
            const norm = normalizeEv(ev);
            if (norm.length > 0) {
              set.add(norm);
            }
          }
        }
      }
    }
  }

  const liveClaims: Claim[] = [];
  const liveChallenges: Challenge[] = [];
  const claimIndex = new Map<string, Claim>();
  const challengeIndex = new Map<string, Challenge>();

  const applyRecord = (op: AppliedOperationRecord): void => {
    switch (op.op) {
      case 'ASSERT': {
        const finalClaim = finalClaimMap.get(op.claimId);
        const firstRev = finalClaim?.revisions[0];
        const initialStatement = firstRev ? firstRev.previousStatement : op.statement;
        const initialAssumptions = firstRev
          ? [...firstRev.previousAssumptions]
          : [...(finalClaim?.assumptions ?? [])];
        let initialEvidence: string[];
        if (Array.isArray(op.evidence)) {
          initialEvidence = [...op.evidence];
        } else {
          const addedLater = defendEvidenceByClaim.get(op.claimId);
          const finalEv = finalClaim?.evidence ?? [];
          // ClaimLedger evidence is append-only, so Phase 0 evidence forms a contiguous prefix of finalEv.
          let lastInitialIdx = -1;
          for (let i = 0; i < finalEv.length; i++) {
            if (!addedLater?.has(normalizeEv(finalEv[i]!))) {
              lastInitialIdx = i;
            }
          }
          initialEvidence =
            lastInitialIdx >= 0
              ? finalEv.slice(0, lastInitialIdx + 1)
              : op.verified && finalEv.length > 0
                ? [finalEv[0]!]
                : [];
        }

        const claim: Claim = {
          id: op.claimId,
          author: op.agent,
          roundCreated: op.round,
          statement: initialStatement,
          assumptions: initialAssumptions,
          evidence: op.verified ? initialEvidence : [],
          confidence: op.confidence,
          verified: op.verified,
          tags: [...op.tags],
          status: 'active',
          revisions: [],
        };
        liveClaims.push(claim);
        claimIndex.set(claim.id, claim);
        break;
      }

      case 'CHALLENGE': {
        const challenge: Challenge = {
          id: op.challengeId,
          author: op.agent,
          roundCreated: op.round,
          targetClaimId: op.targetClaimId,
          flawType: op.flawType,
          argument: op.argument,
          counterEvidence: op.counterEvidence,
          status: 'open',
        };
        liveChallenges.push(challenge);
        challengeIndex.set(challenge.id, challenge);
        break;
      }

      case 'CONCEDE': {
        const claim = claimIndex.get(op.targetClaimId);
        if (claim) {
          claim.status = 'conceded';
          claim.concession = {
            round: op.round,
            falsifierChallengeId: op.falsifierChallengeId,
            whatChanged: op.whatChanged,
          };
        }
        for (const ch of liveChallenges) {
          if (
            ch.targetClaimId === op.targetClaimId &&
            (ch.status === 'open' || (ch.id === op.falsifierChallengeId && ch.status === 'rebutted'))
          ) {
            ch.status = 'conceded';
            ch.resolution = {
              round: op.round,
              byAgent: op.agent,
              action: 'CONCEDE',
              detail: op.whatChanged,
            };
          }
        }
        break;
      }

      case 'REVISE': {
        const claim = claimIndex.get(op.targetClaimId);
        if (claim) {
          claim.revisions.push({
            round: op.round,
            triggerChallengeId: op.triggerChallengeId,
            previousStatement: claim.statement,
            previousAssumptions: [...claim.assumptions],
            revisedStatement: op.revisedStatement,
            revisedAssumptions: [...op.revisedAssumptions],
          });
          claim.statement = op.revisedStatement;
          claim.assumptions = [...op.revisedAssumptions];
          claim.status = 'revised';
        }
        const trigger = challengeIndex.get(op.triggerChallengeId);
        if (trigger && (trigger.status === 'open' || trigger.status === 'rebutted')) {
          trigger.status = 'revised';
          trigger.resolution = {
            round: op.round,
            byAgent: op.agent,
            action: 'REVISE',
            detail: op.revisedStatement,
          };
        }
        break;
      }

      case 'DEFEND': {
        const claim = claimIndex.get(op.targetClaimId);
        if (claim && op.evidence.length > 0) {
          const existingNorm = new Set(claim.evidence.map(normalizeEv));
          for (const item of op.evidence) {
            const norm = normalizeEv(item);
            if (!existingNorm.has(norm)) {
              existingNorm.add(norm);
              claim.evidence.push(item);
            }
          }
          claim.verified = true;
          claim.tags = claim.tags.filter((t) => t !== 'UNVERIFIED');
        }
        const ch = challengeIndex.get(op.targetChallengeId);
        if (ch) {
          ch.status = 'rebutted';
          ch.resolution = {
            round: op.round,
            byAgent: op.agent,
            action: 'DEFEND',
            detail: op.argument,
            evidence: op.evidence.length > 0 ? [...op.evidence] : undefined,
          };
        }
        break;
      }
    }
  };

  const steps: ReplayStep[] = [];

  // Step 0: Phase 0 Blind Draft (A & B committed in deterministic order)
  const draftOps = [
    ...trace.blindDrafts.A.appliedOperations,
    ...trace.blindDrafts.B.appliedOperations,
  ];
  for (const op of draftOps) {
    applyRecord(op);
  }

  steps.push({
    index: 0,
    phase: 0,
    round: 0,
    agent: 'BOTH',
    title: 'Phase 0 — Blind Draft',
    subtitle: `Agent A (${trace.blindDrafts.A.appliedOperations.length} claims) & Agent B (${trace.blindDrafts.B.appliedOperations.length} claims) drafted in parallel isolation`,
    positionSummaryA: trace.blindDrafts.A.positionSummary,
    positionSummaryB: trace.blindDrafts.B.positionSummary,
    attempts: [],
    appliedOperations: draftOps,
    gateRejectionsInStep: 0,
    blockedConcessionsInStep: 0,
    gateExhausted: false,
    usage: sumUsage([trace.blindDrafts.A.usage, trace.blindDrafts.B.usage]),
    latencyMs: Math.max(trace.blindDrafts.A.latencyMs, trace.blindDrafts.B.latencyMs),
    ledgerSnapshot: structuredClone({ claims: liveClaims, challenges: liveChallenges }),
  });

  // Steps 1..N: Every Cross-Examination Turn
  for (const round of trace.rounds) {
    for (const turn of round.turns) {
      for (const op of turn.appliedOperations) {
        applyRecord(op);
      }

      const gateRejectionsInStep = turn.attempts.filter((a) => !a.gate.passed).length;
      const blockedConcessionsInStep = turn.attempts.reduce(
        (acc, a) => acc + a.gate.blockedConcessions,
        0,
      );
      const lastAttempt = turn.attempts[turn.attempts.length - 1];
      const opSummary =
        turn.appliedOperations.length === 0
          ? 'No new operations (quiescent)'
          : turn.appliedOperations.map((o) => o.op).join(', ');

      steps.push({
        index: steps.length,
        phase: 1,
        round: round.round,
        ...(round.isSettlement ? { isSettlement: true } : {}),
        agent: turn.agent,
        title: round.isSettlement
          ? `Settlement Round (R${round.round}) — Agent ${turn.agent}`
          : `Round ${round.round} — Agent ${turn.agent}`,
        subtitle:
          gateRejectionsInStep > 0
            ? `${opSummary} · ${gateRejectionsInStep} gate rejection(s)`
            : opSummary,
        positionSummary: lastAttempt?.stanceSummary,
        attempts: turn.attempts,
        appliedOperations: turn.appliedOperations,
        gateRejectionsInStep,
        blockedConcessionsInStep,
        gateExhausted: turn.gateExhausted,
        usage: sumUsage(turn.attempts.map((a) => a.usage)),
        latencyMs: turn.attempts.reduce((acc, a) => acc + a.latencyMs, 0),
        ledgerSnapshot: structuredClone({ claims: liveClaims, challenges: liveChallenges }),
      });
    }
  }

  return {
    runId: trace.runId,
    question: trace.question,
    preset: trace.preset,
    totalSteps: steps.length,
    steps,
  };
}
