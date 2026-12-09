import type {
  Challenge,
  Claim,
  DeliberationTelemetry,
  FlawType,
  VerdictStatus,
} from '../protocol/schema.js';

export interface CruxEntry {
  cruxId: string;
  claimId: string;
  claimAuthor: 'A' | 'B';
  claimStatement: string;
  flawType: FlawType | 'unverified_assumption';
  status: 'open_dispute' | 'rebutted_dispute' | 'key_assumption';
  agentAPosition: string;
  agentBPosition: string;
  decisiveExperiment: string;
  relatedChallengeIds: string[];
}

export interface KilledClaimEntry {
  claim: Claim;
  falsifierChallenge?: Challenge;
  whatChanged: string;
  roundConceded: number;
}

export interface CompiledDecision {
  verdictStatus: VerdictStatus;
  verdictSummary: string;
  cruxMatrix: CruxEntry[];
  survivedClaims: Claim[];
  killedClaims: KilledClaimEntry[];
  openRisks: string[];
  nextSteps: string[];
  telemetry: DeliberationTelemetry;
}

export interface WrittenArtifacts {
  outDir: string;
  decisionPath: string;
  tracePath: string;
  decisionMarkdown: string;
  compiled: CompiledDecision;
}
