import { z } from 'zod';

export const AgentIdSchema = z.enum(['A', 'B']);
export type AgentId = z.infer<typeof AgentIdSchema>;

export const FlawTypeSchema = z.preprocess(
  (val) => {
    if (typeof val === 'string') {
      return val.trim().toLowerCase().replace(/[\s-]+/g, '_');
    }
    return val;
  },
  z.enum(['factual', 'logical', 'assumption', 'edge_case', 'tradeoff']),
);
export type FlawType = z.infer<typeof FlawTypeSchema>;

const CleanStringArraySchema = z.preprocess(
  (val) => {
    if (val === undefined || val === null) return [];
    if (typeof val === 'string') {
      const trimmed = val.trim();
      return trimmed.length > 0 ? [trimmed] : [];
    }
    if (Array.isArray(val)) {
      return val
        .filter((item): item is string => typeof item === 'string')
        .map((item) => item.trim())
        .filter((item) => item.length > 0);
    }
    return val;
  },
  z.array(z.string()),
);

const OptionalEvidenceStringSchema = z.preprocess((val) => {
  if (val === undefined || val === null) return undefined;
  if (Array.isArray(val)) {
    const joined = val
      .filter((item): item is string => typeof item === 'string')
      .map((item) => item.trim())
      .filter((item) => item.length > 0)
      .join('; ');
    return joined.length > 0 ? joined : undefined;
  }
  if (typeof val === 'string') {
    const trimmed = val.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  }
  return val;
}, z.string().optional());

export const AssertPayloadSchema = z.object({
  statement: z.string().trim().min(5, 'statement must be at least 5 characters'),
  assumptions: CleanStringArraySchema.default([]),
  evidence: CleanStringArraySchema.default([]),
  confidence: z.number().min(0).max(1),
});
export type AssertPayload = z.infer<typeof AssertPayloadSchema>;

export const AssertOpSchema = AssertPayloadSchema.extend({
  op: z.literal('ASSERT'),
});
export type AssertOp = z.infer<typeof AssertOpSchema>;

export const ChallengeOpSchema = z.object({
  op: z.literal('CHALLENGE'),
  targetClaimId: z.string().trim().min(1),
  flawType: FlawTypeSchema,
  argument: z.string().trim().min(8, 'argument must be at least 8 characters'),
  counterEvidence: OptionalEvidenceStringSchema,
});
export type ChallengeOp = z.infer<typeof ChallengeOpSchema>;

/**
 * CONCEDE keeps falsifierChallengeId and whatChanged permissive at schema level
 * so the Anti-Sycophancy Gate can explicitly detect, classify, and count
 * unsubstantiated or hollow concessions in telemetry (`blockedConcessions`).
 */
export const ConcedeOpSchema = z.object({
  op: z.literal('CONCEDE'),
  targetClaimId: z.string().trim().default(''),
  falsifierChallengeId: z.string().trim().default(''),
  whatChanged: z.string().trim().default(''),
});
export type ConcedeOp = z.infer<typeof ConcedeOpSchema>;

export const ReviseOpSchema = z.object({
  op: z.literal('REVISE'),
  targetClaimId: z.string().trim().min(1),
  triggerChallengeId: z.string().trim().default(''),
  revisedStatement: z.string().trim().min(5, 'revisedStatement must be at least 5 characters'),
  revisedAssumptions: CleanStringArraySchema.default([]),
});
export type ReviseOp = z.infer<typeof ReviseOpSchema>;

export const DefendOpSchema = z.object({
  op: z.literal('DEFEND'),
  targetClaimId: z.string().trim().min(1),
  targetChallengeId: z.string().trim().default(''),
  argument: z.string().trim().min(8, 'argument must be at least 8 characters'),
  evidence: CleanStringArraySchema.default([]),
});
export type DefendOp = z.infer<typeof DefendOpSchema>;

const RawLedgerOperationSchema = z.discriminatedUnion('op', [
  AssertOpSchema,
  ChallengeOpSchema,
  ConcedeOpSchema,
  ReviseOpSchema,
  DefendOpSchema,
]);

export const LedgerOperationSchema = z.preprocess((val) => {
  if (val && typeof val === 'object' && 'op' in val) {
    const raw = val as Record<string, unknown>;
    if (typeof raw.op === 'string') {
      return { ...raw, op: raw.op.trim().toUpperCase() };
    }
  }
  return val;
}, RawLedgerOperationSchema);
export type LedgerOperation = z.infer<typeof LedgerOperationSchema>;

export const BlindDraftOutputSchema = z.object({
  positionSummary: z.string().trim().min(10, 'positionSummary must be at least 10 characters'),
  claims: z.array(AssertPayloadSchema).min(1, 'must assert at least 1 claim').max(6),
  keyAssumptions: CleanStringArraySchema.default([]),
});
export type BlindDraftOutput = z.infer<typeof BlindDraftOutputSchema>;

export const RoundTurnOutputSchema = z.object({
  stanceSummary: z.string().trim().min(5, 'stanceSummary must be at least 5 characters'),
  operations: z.array(LedgerOperationSchema).default([]),
  unaddressedCruxNote: z.preprocess(
    (v) => (typeof v === 'string' && v.trim().length > 0 ? v.trim() : undefined),
    z.string().optional(),
  ),
});
export type RoundTurnOutput = z.infer<typeof RoundTurnOutputSchema>;

export interface ClaimRevision {
  round: number;
  triggerChallengeId: string;
  previousStatement: string;
  previousAssumptions: string[];
  revisedStatement: string;
  revisedAssumptions: string[];
}

export interface ClaimConcession {
  round: number;
  falsifierChallengeId: string;
  whatChanged: string;
}

export type ClaimStatus = 'active' | 'revised' | 'conceded';

export interface Claim {
  id: string;
  author: AgentId;
  roundCreated: number;
  statement: string;
  assumptions: string[];
  evidence: string[];
  confidence: number;
  verified: boolean;
  tags: string[];
  status: ClaimStatus;
  revisions: ClaimRevision[];
  concession?: ClaimConcession;
}

export type ChallengeStatus = 'open' | 'conceded' | 'revised' | 'rebutted';

export interface ChallengeResolution {
  round: number;
  byAgent: AgentId;
  action: 'CONCEDE' | 'REVISE' | 'DEFEND';
  detail: string;
  evidence?: string[];
}

export interface Challenge {
  id: string;
  author: AgentId;
  roundCreated: number;
  targetClaimId: string;
  flawType: FlawType;
  argument: string;
  counterEvidence?: string;
  status: ChallengeStatus;
  resolution?: ChallengeResolution;
}

export type AppliedOperationRecord =
  | {
      op: 'ASSERT';
      agent: AgentId;
      round: number;
      claimId: string;
      statement: string;
      evidence?: string[];
      confidence: number;
      verified: boolean;
      tags: string[];
    }
  | {
      op: 'CHALLENGE';
      agent: AgentId;
      round: number;
      challengeId: string;
      targetClaimId: string;
      flawType: FlawType;
      argument: string;
      counterEvidence?: string;
    }
  | {
      op: 'CONCEDE';
      agent: AgentId;
      round: number;
      targetClaimId: string;
      falsifierChallengeId: string;
      whatChanged: string;
    }
  | {
      op: 'REVISE';
      agent: AgentId;
      round: number;
      targetClaimId: string;
      triggerChallengeId: string;
      revisedStatement: string;
      revisedAssumptions: string[];
    }
  | {
      op: 'DEFEND';
      agent: AgentId;
      round: number;
      targetClaimId: string;
      targetChallengeId: string;
      argument: string;
      evidence: string[];
    };

export type GateViolationCode =
  | 'INVALID_REFERENCE'
  | 'OWNERSHIP_VIOLATION'
  | 'TARGET_ALREADY_CONCEDED'
  | 'CHALLENGE_NOT_OPEN'
  | 'UNSUBSTANTIATED_CONCESSION'
  | 'HOLLOW_CONCESSION'
  | 'PREMATURE_AGREEMENT'
  | 'REDUNDANT_OPERATION'
  | 'SETTLEMENT_OP_FORBIDDEN'
  | 'SETTLEMENT_RESPONSE_REQUIRED';

export interface GateViolation {
  code: GateViolationCode;
  operationIndex?: number;
  operationType?: LedgerOperation['op'];
  /** Engine-generated ledger IDs (e.g. `C3`, `CH2`) safe to surface in retry feedback. */
  safeTargetIds?: string[];
  message: string;
  isBlockedConcession: boolean;
}

export interface GateEvaluation {
  passed: boolean;
  violations: GateViolation[];
  blockedConcessions: number;
  validOperationIndices: number[];
  rejectedOperationIndices: number[];
}

export interface TokenUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  reasoningTokens?: number;
}

export type ConvergenceReason =
  | 'ALL_CHALLENGES_RESOLVED'
  | 'SETTLEMENT_COMPLETED'
  | 'STAGNATION'
  | 'MAX_ROUNDS_REACHED';

export type VerdictStatus = 'CONVERGED' | 'UNRESOLVED_SPLIT';

export interface LedgerSnapshot {
  claims: Claim[];
  challenges: Challenge[];
}

export interface TurnAttemptTrace {
  attempt: number;
  stanceSummary: string;
  operations: LedgerOperation[];
  gate: GateEvaluation;
  usage: TokenUsage;
  latencyMs: number;
  formatRetries: number;
  reasoningChars?: number;
  unaddressedCruxNote?: string;
}

export interface TurnTrace {
  round: number;
  agent: AgentId;
  attempts: TurnAttemptTrace[];
  appliedOperations: AppliedOperationRecord[];
  gateExhausted: boolean;
}

export interface BlindDraftTrace {
  agent: AgentId;
  positionSummary: string;
  keyAssumptions: string[];
  appliedOperations: AppliedOperationRecord[];
  usage: TokenUsage;
  latencyMs: number;
  formatRetries: number;
  reasoningChars?: number;
}

export interface RoundTrace {
  round: number;
  isSettlement?: boolean;
  turns: TurnTrace[];
  newAsserts: number;
  newChallenges: number;
  openChallengesAtEnd: number;
  consecutiveStagnantRounds: number;
}

export interface DeliberationTelemetry {
  roundsExecuted: number;
  maxRounds: number;
  totalClaims: number;
  activeClaims: number;
  revisedClaims: number;
  concededClaims: number;
  unverifiedClaims: number;
  totalChallenges: number;
  openChallenges: number;
  concededChallenges: number;
  revisedChallenges: number;
  rebuttedChallenges: number;
  gateRejections: number;
  blockedConcessions: number;
  gateExhaustedTurns: number;
  formatRetries: number;
  durationMs: number;
  tokenUsage: {
    agentA: TokenUsage;
    agentB: TokenUsage;
    total: TokenUsage;
  };
}

export interface DeliberationTrace {
  schemaVersion: '0.1.0';
  runId: string;
  timestamp: string;
  question: string;
  preset: string;
  models: {
    agentA: string;
    agentB: string;
  };
  config: {
    maxRounds: number;
    maxGateRetries: number;
    settlementPhase?: boolean;
    compactLedger?: boolean;
    positions?: {
      A?: string;
      B?: string;
    };
    hasSharedContext: boolean;
    hasPrivateContextA: boolean;
    hasPrivateContextB: boolean;
  };
  blindDrafts: {
    A: BlindDraftTrace;
    B: BlindDraftTrace;
  };
  rounds: RoundTrace[];
  convergence: {
    reason: ConvergenceReason;
    stoppedAtRound: number;
    summary: string;
  };
  verdictStatus: VerdictStatus;
  finalLedger: LedgerSnapshot;
  telemetry: DeliberationTelemetry;
}

export type DeliberationEvent =
  | { type: 'phase_start'; phase: 0 | 1 | 2; label: string }
  | { type: 'blind_draft_done'; agent: AgentId; positionSummary: string; operations: AppliedOperationRecord[]; usage: TokenUsage; latencyMs: number }
  | { type: 'round_start'; round: number; maxRounds: number; isSettlement?: boolean }
  | { type: 'turn_start'; round: number; maxRounds: number; agent: AgentId; isSettlement?: boolean }
  | { type: 'gate_rejected'; round: number; agent: AgentId; attempt: number; maxAttempts: number; evaluation: GateEvaluation }
  | { type: 'gate_exhausted'; round: number; agent: AgentId; keptOperations: number; droppedOperations: number }
  | { type: 'turn_committed'; round: number; agent: AgentId; stanceSummary: string; operations: AppliedOperationRecord[]; usage: TokenUsage; latencyMs: number }
  | { type: 'convergence_triggered'; round: number; reason: ConvergenceReason; summary: string }
  | { type: 'complete'; verdictStatus: VerdictStatus; telemetry: DeliberationTelemetry };
