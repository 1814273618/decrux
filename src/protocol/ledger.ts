import type {
  AgentId,
  AppliedOperationRecord,
  AssertOp,
  AssertPayload,
  Challenge,
  ChallengeOp,
  Claim,
  ConcedeOp,
  DefendOp,
  LedgerOperation,
  LedgerSnapshot,
  ReviseOp,
} from './schema.js';

export function opponentOf(agent: AgentId): AgentId {
  return agent === 'A' ? 'B' : 'A';
}

export class ClaimLedger {
  private claims: Claim[] = [];
  private challenges: Challenge[] = [];
  private nextClaimSeq = 1;
  private nextChallengeSeq = 1;

  getClaims(): readonly Claim[] {
    return this.claims;
  }

  getChallenges(): readonly Challenge[] {
    return this.challenges;
  }

  getClaim(id: string): Claim | undefined {
    return this.claims.find((c) => c.id === id);
  }

  getChallenge(id: string): Challenge | undefined {
    return this.challenges.find((ch) => ch.id === id);
  }

  getLiveClaims(author?: AgentId): Claim[] {
    return this.claims.filter(
      (c) => c.status !== 'conceded' && (author === undefined || c.author === author),
    );
  }

  getConcededClaims(author?: AgentId): Claim[] {
    return this.claims.filter(
      (c) => c.status === 'conceded' && (author === undefined || c.author === author),
    );
  }

  getOpenChallenges(): Challenge[] {
    return this.challenges.filter((ch) => ch.status === 'open');
  }

  getOpenChallengesTargeting(agent: AgentId): Challenge[] {
    return this.challenges.filter((ch) => {
      if (ch.status !== 'open') return false;
      const target = this.getClaim(ch.targetClaimId);
      return target !== undefined && target.author === agent;
    });
  }

  getChallengesForClaim(claimId: string): Challenge[] {
    return this.challenges.filter((ch) => ch.targetClaimId === claimId);
  }

  addAssert(agent: AgentId, round: number, payload: AssertPayload | AssertOp): AppliedOperationRecord {
    const id = `C${this.nextClaimSeq++}`;
    const evidence = payload.evidence.map((e) => e.trim()).filter((e) => e.length > 0);
    const assumptions = payload.assumptions.map((a) => a.trim()).filter((a) => a.length > 0);
    const verified = evidence.length > 0;
    const tags = verified ? [] : ['UNVERIFIED'];

    const claim: Claim = {
      id,
      author: agent,
      roundCreated: round,
      statement: payload.statement.trim(),
      assumptions,
      evidence,
      confidence: payload.confidence,
      verified,
      tags,
      status: 'active',
      revisions: [],
    };
    this.claims.push(claim);

    return {
      op: 'ASSERT',
      agent,
      round,
      claimId: id,
      statement: claim.statement,
      evidence: [...claim.evidence],
      confidence: claim.confidence,
      verified,
      tags,
    };
  }

  applyOperation(agent: AgentId, round: number, op: LedgerOperation): AppliedOperationRecord {
    switch (op.op) {
      case 'ASSERT':
        return this.addAssert(agent, round, op);
      case 'CHALLENGE':
        return this.applyChallenge(agent, round, op);
      case 'CONCEDE':
        return this.applyConcede(agent, round, op);
      case 'REVISE':
        return this.applyRevise(agent, round, op);
      case 'DEFEND':
        return this.applyDefend(agent, round, op);
    }
  }

  private applyChallenge(agent: AgentId, round: number, op: ChallengeOp): AppliedOperationRecord {
    const target = this.getClaim(op.targetClaimId);
    if (!target) {
      throw new Error(`Cannot CHALLENGE unknown claim ${op.targetClaimId}`);
    }
    if (target.author === agent) {
      throw new Error(`Agent ${agent} cannot CHALLENGE own claim ${op.targetClaimId}`);
    }
    if (target.status === 'conceded') {
      throw new Error(`Cannot CHALLENGE already conceded claim ${op.targetClaimId}`);
    }

    const id = `CH${this.nextChallengeSeq++}`;
    const challenge: Challenge = {
      id,
      author: agent,
      roundCreated: round,
      targetClaimId: op.targetClaimId,
      flawType: op.flawType,
      argument: op.argument.trim(),
      counterEvidence: op.counterEvidence?.trim() || undefined,
      status: 'open',
    };
    this.challenges.push(challenge);

    return {
      op: 'CHALLENGE',
      agent,
      round,
      challengeId: id,
      targetClaimId: challenge.targetClaimId,
      flawType: challenge.flawType,
      argument: challenge.argument,
      counterEvidence: challenge.counterEvidence,
    };
  }

  private applyConcede(agent: AgentId, round: number, op: ConcedeOp): AppliedOperationRecord {
    const target = this.getClaim(op.targetClaimId);
    if (!target) {
      throw new Error(`Cannot CONCEDE unknown claim ${op.targetClaimId}`);
    }
    if (target.author !== agent) {
      throw new Error(`Agent ${agent} cannot CONCEDE opponent claim ${op.targetClaimId}`);
    }
    if (target.status === 'conceded') {
      throw new Error(`Claim ${op.targetClaimId} is already conceded`);
    }

    const falsifier = this.getChallenge(op.falsifierChallengeId);
    if (!falsifier || falsifier.targetClaimId !== target.id || falsifier.author === agent) {
      throw new Error(
        `Invalid falsifierChallengeId ${op.falsifierChallengeId} for claim ${op.targetClaimId}`,
      );
    }
    if (falsifier.status !== 'open' && falsifier.status !== 'rebutted') {
      throw new Error(
        `Cannot CONCEDE using already-resolved challenge ${falsifier.id} (status=${falsifier.status})`,
      );
    }

    target.status = 'conceded';
    target.concession = {
      round,
      falsifierChallengeId: falsifier.id,
      whatChanged: op.whatChanged.trim(),
    };

    // Mark the falsifying challenge (open or previously rebutted) and any other open challenges on this killed claim as resolved.
    for (const ch of this.challenges) {
      if (
        ch.targetClaimId === target.id &&
        (ch.status === 'open' || (ch.id === falsifier.id && ch.status === 'rebutted'))
      ) {
        ch.status = 'conceded';
        ch.resolution = {
          round,
          byAgent: agent,
          action: 'CONCEDE',
          detail: op.whatChanged.trim(),
        };
      }
    }

    return {
      op: 'CONCEDE',
      agent,
      round,
      targetClaimId: target.id,
      falsifierChallengeId: falsifier.id,
      whatChanged: op.whatChanged.trim(),
    };
  }

  private applyRevise(agent: AgentId, round: number, op: ReviseOp): AppliedOperationRecord {
    const target = this.getClaim(op.targetClaimId);
    if (!target) {
      throw new Error(`Cannot REVISE unknown claim ${op.targetClaimId}`);
    }
    if (target.author !== agent) {
      throw new Error(`Agent ${agent} cannot REVISE opponent claim ${op.targetClaimId}`);
    }
    if (target.status === 'conceded') {
      throw new Error(`Cannot REVISE already conceded claim ${op.targetClaimId}`);
    }

    const trigger = this.getChallenge(op.triggerChallengeId);
    if (!trigger || trigger.targetClaimId !== target.id || trigger.author === agent) {
      throw new Error(
        `Invalid triggerChallengeId ${op.triggerChallengeId} for claim ${op.targetClaimId}`,
      );
    }
    if (trigger.status !== 'open' && trigger.status !== 'rebutted') {
      throw new Error(
        `Cannot REVISE using already-resolved challenge ${trigger.id} (status=${trigger.status})`,
      );
    }

    const revisedAssumptions = op.revisedAssumptions
      .map((a) => a.trim())
      .filter((a) => a.length > 0);

    target.revisions.push({
      round,
      triggerChallengeId: trigger.id,
      previousStatement: target.statement,
      previousAssumptions: [...target.assumptions],
      revisedStatement: op.revisedStatement.trim(),
      revisedAssumptions,
    });
    target.statement = op.revisedStatement.trim();
    target.assumptions = revisedAssumptions;
    target.status = 'revised';

    if (trigger.status === 'open' || trigger.status === 'rebutted') {
      trigger.status = 'revised';
      trigger.resolution = {
        round,
        byAgent: agent,
        action: 'REVISE',
        detail: target.statement,
      };
    }

    return {
      op: 'REVISE',
      agent,
      round,
      targetClaimId: target.id,
      triggerChallengeId: trigger.id,
      revisedStatement: target.statement,
      revisedAssumptions,
    };
  }

  private applyDefend(agent: AgentId, round: number, op: DefendOp): AppliedOperationRecord {
    const target = this.getClaim(op.targetClaimId);
    if (!target) {
      throw new Error(`Cannot DEFEND unknown claim ${op.targetClaimId}`);
    }
    if (target.author !== agent) {
      throw new Error(`Agent ${agent} cannot DEFEND opponent claim ${op.targetClaimId}`);
    }
    if (target.status === 'conceded') {
      throw new Error(`Cannot DEFEND already conceded claim ${op.targetClaimId}`);
    }

    const challenge = this.getChallenge(op.targetChallengeId);
    if (!challenge || challenge.targetClaimId !== target.id || challenge.author === agent) {
      throw new Error(
        `Invalid targetChallengeId ${op.targetChallengeId} for claim ${op.targetClaimId}`,
      );
    }
    if (challenge.status !== 'open') {
      throw new Error(
        `Cannot DEFEND non-open challenge ${challenge.id} (status=${challenge.status})`,
      );
    }

    const addedEvidence = op.evidence.map((e) => e.trim()).filter((e) => e.length > 0);
    if (addedEvidence.length > 0) {
      const normalizeEv = (s: string) => s.trim().toLowerCase().replace(/[。.;；,，\s]+$/g, '');
      const existingNorm = new Set(target.evidence.map(normalizeEv));
      for (const item of addedEvidence) {
        const norm = normalizeEv(item);
        if (!existingNorm.has(norm)) {
          existingNorm.add(norm);
          target.evidence.push(item);
        }
      }
      target.verified = true;
      target.tags = target.tags.filter((t) => t !== 'UNVERIFIED');
    }

    challenge.status = 'rebutted';
    challenge.resolution = {
      round,
      byAgent: agent,
      action: 'DEFEND',
      detail: op.argument.trim(),
      evidence: addedEvidence.length > 0 ? addedEvidence : undefined,
    };

    return {
      op: 'DEFEND',
      agent,
      round,
      targetClaimId: target.id,
      targetChallengeId: challenge.id,
      argument: op.argument.trim(),
      evidence: addedEvidence,
    };
  }

  snapshot(): LedgerSnapshot {
    return structuredClone({
      claims: this.claims,
      challenges: this.challenges,
    });
  }

  /**
   * Produces a strictly anonymized representation of the ledger for a speaker:
   * only uses `Agent A` / `Agent B` labels and never exposes model or provider identity.
   *
   * When `compact: true`, killed claims and already-resolved challenges are folded to
   * concise single-line indices to control token growth in later rounds while keeping
   * all live claims and open challenges in full detail.
   */
  toAnonymizedPromptView(forAgent: AgentId, options?: { compact?: boolean }): string {
    const compact = options?.compact ?? false;
    const clip = (s: string, maxLen: number) => {
      const oneLine = s.replace(/\s+/g, ' ').trim();
      return oneLine.length <= maxLen ? oneLine : `${oneLine.slice(0, maxLen - 1)}…`;
    };
    const lines: string[] = [];
    const liveClaims = this.getLiveClaims();
    const concededClaims = this.getConcededClaims();
    const openForMe = this.getOpenChallengesTargeting(forAgent);
    const otherOpen = this.getOpenChallenges().filter((ch) => !openForMe.some((m) => m.id === ch.id));
    const resolvedChallenges = this.challenges.filter((ch) => ch.status !== 'open');

    const labelOf = (id: AgentId) => (id === forAgent ? `Agent ${id} (YOU)` : `Agent ${id} (OPPONENT)`);

    lines.push('### LIVE CLAIMS');
    if (liveClaims.length === 0) {
      lines.push('(none)');
    } else {
      for (const c of liveClaims) {
        const tagStr = c.tags.length > 0 ? ` ${c.tags.map((t) => `[${t}]`).join(' ')}` : '';
        const statusStr = c.status === 'revised' ? ' [REVISED]' : '';
        lines.push(
          `- ${c.id} | ${labelOf(c.author)} | conf=${c.confidence.toFixed(2)}${statusStr}${tagStr}: ${c.statement}`,
        );
        if (c.assumptions.length > 0) {
          const aText = compact ? clip(c.assumptions.join(' ; '), 180) : c.assumptions.join(' ; ');
          lines.push(`  Assumptions: ${aText}`);
        }
        if (c.evidence.length > 0) {
          const eText = compact ? clip(c.evidence.join(' ; '), 180) : c.evidence.join(' ; ');
          lines.push(`  Evidence: ${eText}`);
        } else {
          lines.push(`  Evidence: (none — [UNVERIFIED])`);
        }
      }
    }

    if (concededClaims.length > 0) {
      lines.push('');
      lines.push('### CONCEDED / KILLED CLAIMS (do not challenge or revise)');
      for (const c of concededClaims) {
        lines.push(
          compact
            ? `- ${c.id} | ${labelOf(c.author)} | KILLED by ${c.concession?.falsifierChallengeId ?? '?'}`
            : `- ${c.id} | ${labelOf(c.author)} | KILLED by ${c.concession?.falsifierChallengeId ?? '?'}: ${c.statement}`,
        );
      }
    }

    lines.push('');
    lines.push(`### OPEN CHALLENGES TARGETING YOU (Agent ${forAgent}) — RESPOND EXPLICITLY`);
    if (openForMe.length === 0) {
      lines.push('(none)');
    } else {
      for (const ch of openForMe) {
        lines.push(
          `- ${ch.id} (by ${labelOf(ch.author)} on ${ch.targetClaimId}, flawType=${ch.flawType}): ${ch.argument}`,
        );
        if (ch.counterEvidence) {
          lines.push(`  Counter-evidence: ${ch.counterEvidence}`);
        }
      }
    }

    if (otherOpen.length > 0) {
      lines.push('');
      lines.push('### OPEN CHALLENGES AGAINST OPPONENT');
      for (const ch of otherOpen) {
        lines.push(
          `- ${ch.id} (by ${labelOf(ch.author)} on ${ch.targetClaimId}, flawType=${ch.flawType}): ${ch.argument}`,
        );
      }
    }

    if (resolvedChallenges.length > 0) {
      lines.push('');
      lines.push('### RESOLVED / REBUTTED CHALLENGES');
      for (const ch of resolvedChallenges) {
        const detail = compact
          ? clip(ch.resolution?.detail ?? '', 100)
          : (ch.resolution?.detail ?? '');
        lines.push(
          `- ${ch.id} on ${ch.targetClaimId} (${ch.flawType}) -> ${ch.status.toUpperCase()} by ${labelOf(ch.resolution?.byAgent ?? opponentOf(ch.author))}: ${detail}`,
        );
      }
    }

    return lines.join('\n');
  }
}
