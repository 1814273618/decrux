import { describe, expect, it } from 'vitest';
import { determineVerdictStatus } from '../src/protocol/convergence.js';
import { ClaimLedger } from '../src/protocol/ledger.js';

describe('ClaimLedger', () => {
  it('auto-tags ASSERT claims with [UNVERIFIED] when evidence is empty', () => {
    const ledger = new ClaimLedger();
    const rec1 = ledger.addAssert('A', 0, {
      statement: 'Postgres SKIP LOCKED handles 500 jobs/s with zero extra infrastructure.',
      assumptions: ['Average job duration > 50ms'],
      evidence: [],
      confidence: 0.75,
    });
    const rec2 = ledger.addAssert('B', 0, {
      statement: 'High-churn queue updates trigger Postgres vacuum bloat.',
      assumptions: ['> 2,000 jobs/s peak'],
      evidence: ['PostgreSQL MVCC dead-tuple benchmark on 10k TPS'],
      confidence: 0.85,
    });

    expect(rec1.op).toBe('ASSERT');
    const c1 = ledger.getClaim('C1')!;
    const c2 = ledger.getClaim('C2')!;

    expect(c1.verified).toBe(false);
    expect(c1.tags).toEqual(['UNVERIFIED']);
    expect(c2.verified).toBe(true);
    expect(c2.tags).toEqual([]);
    expect(rec2.op).toBe('ASSERT');
  });

  it('tracks CHALLENGE, REVISE, DEFEND, and CONCEDE state transitions accurately', () => {
    const ledger = new ClaimLedger();
    ledger.addAssert('A', 0, {
      statement: 'Single Postgres instance suffices for all queues.',
      assumptions: ['< 1k jobs/s'],
      evidence: [],
      confidence: 0.7,
    });
    ledger.addAssert('B', 0, {
      statement: 'Redis BullMQ is required immediately.',
      assumptions: ['Sub-10ms latency needed'],
      evidence: [],
      confidence: 0.8,
    });

    ledger.applyOperation('B', 1, {
      op: 'CHALLENGE',
      targetClaimId: 'C1',
      flawType: 'edge_case',
      argument: 'Long-running worker transactions block autovacuum on the queue table.',
    });
    expect(ledger.getOpenChallengesTargeting('A')).toHaveLength(1);

    ledger.applyOperation('A', 1, {
      op: 'REVISE',
      targetClaimId: 'C1',
      triggerChallengeId: 'CH1',
      revisedStatement:
        'Postgres SKIP LOCKED suffices only with short dequeue transactions and a dedicated queue table.',
      revisedAssumptions: ['< 1k jobs/s', 'Dequeue tx closes before job execution'],
    });
    expect(ledger.getClaim('C1')?.status).toBe('revised');
    expect(ledger.getClaim('C1')?.revisions).toHaveLength(1);
    expect(ledger.getChallenge('CH1')?.status).toBe('revised');

    ledger.applyOperation('A', 1, {
      op: 'CHALLENGE',
      targetClaimId: 'C2',
      flawType: 'assumption',
      argument: 'Our SLA is 5 seconds, not 10ms; Redis persistence adds failover complexity.',
    });
    ledger.applyOperation('B', 2, {
      op: 'CONCEDE',
      targetClaimId: 'C2',
      falsifierChallengeId: 'CH2',
      whatChanged: 'The 10ms latency premise was false given the actual 5s SLA requirement.',
    });
    expect(ledger.getClaim('C2')?.status).toBe('conceded');
    expect(ledger.getChallenge('CH2')?.status).toBe('conceded');
    expect(ledger.getLiveClaims()).toHaveLength(1);
    expect(ledger.getConcededClaims()).toHaveLength(1);
  });

  it('produces an anonymized prompt view highlighting open challenges for the speaker', () => {
    const ledger = new ClaimLedger();
    ledger.addAssert('A', 0, {
      statement: 'Use SQLite for embedded cache.',
      assumptions: ['Single-node deployment'],
      evidence: [],
      confidence: 0.8,
    });
    ledger.applyOperation('B', 1, {
      op: 'CHALLENGE',
      targetClaimId: 'C1',
      flawType: 'tradeoff',
      argument: 'Write lock contention appears under concurrent horizontal replicas.',
    });

    const viewForA = ledger.toAnonymizedPromptView('A');
    expect(viewForA).toContain('Agent A (YOU)');
    expect(viewForA).toContain('[UNVERIFIED]');
    expect(viewForA).toContain('OPEN CHALLENGES TARGETING YOU (Agent A)');
    expect(viewForA).toContain('CH1');
  });

  it('compacts killed claims and resolved challenges when compact=true while keeping live claims intact', () => {
    const ledger = new ClaimLedger();
    ledger.addAssert('A', 0, {
      statement: 'Live claim that must remain visible in full.',
      assumptions: ['Assumption A'],
      evidence: ['Evidence A'],
      confidence: 0.85,
    });
    ledger.addAssert('B', 0, {
      statement: 'VERY_LONG_KILLED_STATEMENT_SHOULD_BE_FOLDED_IN_COMPACT_VIEW',
      assumptions: [],
      evidence: [],
      confidence: 0.7,
    });
    ledger.applyOperation('A', 1, {
      op: 'CHALLENGE',
      targetClaimId: 'C2',
      flawType: 'assumption',
      argument: 'This assumption fails in production.',
    });
    ledger.applyOperation('B', 1, {
      op: 'CONCEDE',
      targetClaimId: 'C2',
      falsifierChallengeId: 'CH1',
      whatChanged: 'A'.repeat(160) + ' falsified the core premise.',
    });

    const fullView = ledger.toAnonymizedPromptView('A', { compact: false });
    const compactView = ledger.toAnonymizedPromptView('A', { compact: true });

    expect(fullView).toContain('VERY_LONG_KILLED_STATEMENT_SHOULD_BE_FOLDED_IN_COMPACT_VIEW');
    expect(compactView).not.toContain('VERY_LONG_KILLED_STATEMENT_SHOULD_BE_FOLDED_IN_COMPACT_VIEW');
    expect(compactView).toContain('C2 | Agent B (OPPONENT) | KILLED by CH1');
    expect(compactView).toContain('Live claim that must remain visible in full.');
    expect(compactView.length).toBeLessThan(fullView.length);
  });

  it('promotes [UNVERIFIED] claim on real DEFEND evidence, ignores blank evidence, and deduplicates CJK/English trailing punctuation', () => {
    const ledger = new ClaimLedger();
    ledger.addAssert('A', 0, {
      statement: 'Postgres SKIP LOCKED handles peak 200 jobs/s without core p99 regression.',
      assumptions: ['Dedicated queue table with aggressive autovacuum'],
      evidence: [],
      confidence: 0.72,
    });
    ledger.applyOperation('B', 1, {
      op: 'CHALLENGE',
      targetClaimId: 'C1',
      flawType: 'factual',
      argument: 'Dead tuples accumulate rapidly without benchmark proof.',
    });
    ledger.applyOperation('B', 1, {
      op: 'CHALLENGE',
      targetClaimId: 'C1',
      flawType: 'edge_case',
      argument: 'Monthly peak bursts double write amplification.',
    });

    // Blank-only evidence must keep UNVERIFIED status and omit resolution.evidence.
    ledger.applyOperation('A', 1, {
      op: 'DEFEND',
      targetClaimId: 'C1',
      targetChallengeId: 'CH1',
      argument: 'Autovacuum cost limit is raised specifically on the queue table.',
      evidence: ['   ', ''],
    });
    const afterBlankDefend = ledger.getClaim('C1')!;
    expect(afterBlankDefend.verified).toBe(false);
    expect(afterBlankDefend.tags).toEqual(['UNVERIFIED']);
    expect(afterBlankDefend.evidence).toEqual([]);
    expect(ledger.getChallenge('CH1')?.status).toBe('rebutted');
    expect(ledger.getChallenge('CH1')?.resolution?.evidence).toBeUndefined();

    // Real evidence promotes verified=true, removes UNVERIFIED tag, and deduplicates normalized items.
    ledger.applyOperation('A', 2, {
      op: 'DEFEND',
      targetClaimId: 'C1',
      targetChallengeId: 'CH2',
      argument: 'Four-week shadow benchmark verified stable p99 latency under 2x burst.',
      evidence: ['Bench 120 TPS。', 'bench 120 tps; ', 'PG 16 MVCC docs', 'PG 16 MVCC docs,'],
    });
    const afterEvidenceDefend = ledger.getClaim('C1')!;
    expect(afterEvidenceDefend.verified).toBe(true);
    expect(afterEvidenceDefend.tags).toEqual([]);
    expect(afterEvidenceDefend.evidence).toEqual(['Bench 120 TPS。', 'PG 16 MVCC docs']);
    expect(ledger.getChallenge('CH2')?.status).toBe('rebutted');
    expect(ledger.getChallenge('CH2')?.resolution?.evidence).toHaveLength(4);
  });

  it('closes all remaining open challenges on CONCEDE without altering prior resolved challenges', () => {
    const ledger = new ClaimLedger();
    ledger.addAssert('A', 0, {
      statement: 'Migrate all jobs to Postgres SKIP LOCKED immediately.',
      assumptions: ['Zero delayed jobs'],
      evidence: [],
      confidence: 0.7,
    });
    ledger.applyOperation('B', 1, {
      op: 'CHALLENGE',
      targetClaimId: 'C1',
      flawType: 'assumption',
      argument: 'Billing jobs rely on delayed retries.',
    });
    ledger.applyOperation('A', 1, {
      op: 'REVISE',
      targetClaimId: 'C1',
      triggerChallengeId: 'CH1',
      revisedStatement: 'Migrate non-delayed jobs to Postgres SKIP LOCKED.',
      revisedAssumptions: ['Only simple fire-and-forget jobs migrate'],
    });
    ledger.applyOperation('B', 2, {
      op: 'CHALLENGE',
      targetClaimId: 'C1',
      flawType: 'tradeoff',
      argument: 'Running two queue stacks doubles on-call runbooks.',
    });
    ledger.applyOperation('B', 2, {
      op: 'CHALLENGE',
      targetClaimId: 'C1',
      flawType: 'edge_case',
      argument: 'Shared primary DB blast radius still impacts core writes.',
    });

    ledger.applyOperation('A', 2, {
      op: 'CONCEDE',
      targetClaimId: 'C1',
      falsifierChallengeId: 'CH2',
      whatChanged: 'Dual-stack on-call overhead outweighs removing Redis for a subset of jobs.',
    });

    expect(ledger.getClaim('C1')?.status).toBe('conceded');
    expect(ledger.getClaim('C1')?.concession?.falsifierChallengeId).toBe('CH2');
    expect(ledger.getChallenge('CH1')?.status).toBe('revised');
    expect(ledger.getChallenge('CH1')?.resolution?.action).toBe('REVISE');
    expect(ledger.getChallenge('CH2')?.status).toBe('conceded');
    expect(ledger.getChallenge('CH3')?.status).toBe('conceded');
    expect(ledger.getOpenChallenges()).toHaveLength(0);
  });

  it('enforces ownership, existence, and conceded-claim throw guards on direct ledger mutations', () => {
    const ledger = new ClaimLedger();
    ledger.addAssert('A', 0, {
      statement: 'Keep modular monolith with strict package boundaries.',
      assumptions: ['Team size under 25'],
      evidence: ['CI checks import boundaries'],
      confidence: 0.85,
    });
    ledger.addAssert('B', 0, {
      statement: 'Split auth into its own microservice now.',
      assumptions: ['Auth scaling dominates CPU'],
      evidence: [],
      confidence: 0.7,
    });
    ledger.applyOperation('A', 1, {
      op: 'CHALLENGE',
      targetClaimId: 'C2',
      flawType: 'factual',
      argument: 'Profiling shows auth is under 4% of CPU.',
    });

    // Unknown references
    expect(() =>
      ledger.applyOperation('B', 1, {
        op: 'CHALLENGE',
        targetClaimId: 'C999',
        flawType: 'factual',
        argument: 'Unknown claim target.',
      }),
    ).toThrow(/unknown claim/i);

    // Ownership violations
    expect(() =>
      ledger.applyOperation('A', 1, {
        op: 'CHALLENGE',
        targetClaimId: 'C1',
        flawType: 'logical',
        argument: 'Cannot challenge own claim.',
      }),
    ).toThrow(/cannot CHALLENGE own claim/i);
    expect(() =>
      ledger.applyOperation('A', 1, {
        op: 'CONCEDE',
        targetClaimId: 'C2',
        falsifierChallengeId: 'CH1',
        whatChanged: 'Cannot concede opponent claim.',
      }),
    ).toThrow(/cannot CONCEDE opponent claim/i);
    expect(() =>
      ledger.applyOperation('A', 1, {
        op: 'REVISE',
        targetClaimId: 'C2',
        triggerChallengeId: 'CH1',
        revisedStatement: 'Cannot revise opponent claim.',
        revisedAssumptions: [],
      }),
    ).toThrow(/cannot REVISE opponent claim/i);
    expect(() =>
      ledger.applyOperation('A', 1, {
        op: 'DEFEND',
        targetClaimId: 'C2',
        targetChallengeId: 'CH1',
        argument: 'Cannot defend opponent claim.',
        evidence: [],
      }),
    ).toThrow(/cannot DEFEND opponent claim/i);

    // Concede C2 then verify all further operations on dead claim throw
    ledger.applyOperation('B', 1, {
      op: 'CONCEDE',
      targetClaimId: 'C2',
      falsifierChallengeId: 'CH1',
      whatChanged: 'Auth CPU share of 4% falsifies scaling bottleneck premise.',
    });

    expect(() =>
      ledger.applyOperation('A', 2, {
        op: 'CHALLENGE',
        targetClaimId: 'C2',
        flawType: 'logical',
        argument: 'Cannot challenge dead claim.',
      }),
    ).toThrow(/already conceded/i);
    expect(() =>
      ledger.applyOperation('B', 2, {
        op: 'CONCEDE',
        targetClaimId: 'C2',
        falsifierChallengeId: 'CH1',
        whatChanged: 'Duplicate concede.',
      }),
    ).toThrow(/already conceded/i);
    expect(() =>
      ledger.applyOperation('B', 2, {
        op: 'REVISE',
        targetClaimId: 'C2',
        triggerChallengeId: 'CH1',
        revisedStatement: 'Cannot revise dead claim.',
        revisedAssumptions: [],
      }),
    ).toThrow(/already conceded/i);
    expect(() =>
      ledger.applyOperation('B', 2, {
        op: 'DEFEND',
        targetClaimId: 'C2',
        targetChallengeId: 'CH1',
        argument: 'Cannot defend dead claim.',
        evidence: [],
      }),
    ).toThrow(/already conceded/i);
  });

  it('returns deep-cloned snapshots isolated from caller mutations', () => {
    const ledger = new ClaimLedger();
    ledger.addAssert('A', 0, {
      statement: 'Original immutable statement.',
      assumptions: ['Original assumption'],
      evidence: [],
      confidence: 0.8,
    });

    const snap = ledger.snapshot();
    snap.claims[0]!.statement = 'MUTATED_BY_CALLER';
    snap.claims[0]!.assumptions.push('INJECTED_ASSUMPTION');
    snap.claims[0]!.tags.push('MUTATED_TAG');

    const fresh = ledger.getClaim('C1')!;
    expect(fresh.statement).toBe('Original immutable statement.');
    expect(fresh.assumptions).toEqual(['Original assumption']);
    expect(fresh.tags).toEqual(['UNVERIFIED']);
  });

  it('transitions a previously rebutted challenge to revised on REVISE and conceded on CONCEDE so verdict and challenge status stay consistent', () => {
    // 1. DEFEND -> REVISE must transition CH1 from rebutted to revised (allowing CONVERGED).
    const reviseLedger = new ClaimLedger();
    reviseLedger.addAssert('A', 0, {
      statement: 'Keep single Postgres instance for queue workloads.',
      assumptions: ['Queue churn < 200 jobs/s'],
      evidence: ['Current volume is 120 jobs/s'],
      confidence: 0.8,
    });
    reviseLedger.applyOperation('B', 1, {
      op: 'CHALLENGE',
      targetClaimId: 'C1',
      flawType: 'edge_case',
      argument: 'Monthly bursts double dead-tuple churn and stall autovacuum.',
    });
    reviseLedger.applyOperation('A', 1, {
      op: 'DEFEND',
      targetClaimId: 'C1',
      targetChallengeId: 'CH1',
      argument: 'Aggressive queue-table autovacuum keeps bloat below 20%.',
      evidence: [],
    });
    expect(reviseLedger.getChallenge('CH1')?.status).toBe('rebutted');
    expect(determineVerdictStatus(reviseLedger)).toBe('UNRESOLVED_SPLIT');

    reviseLedger.applyOperation('A', 2, {
      op: 'REVISE',
      targetClaimId: 'C1',
      triggerChallengeId: 'CH1',
      revisedStatement: 'Keep Postgres queue only on a dedicated queue DB with burst-tested autovacuum.',
      revisedAssumptions: ['Dedicated queue DB isolates primary', '4-week burst test passes'],
    });
    expect(reviseLedger.getChallenge('CH1')?.status).toBe('revised');
    expect(reviseLedger.getChallenge('CH1')?.resolution?.action).toBe('REVISE');
    expect(determineVerdictStatus(reviseLedger)).toBe('CONVERGED');

    // 2. DEFEND -> CONCEDE citing CH1 must transition CH1 from rebutted to conceded.
    const concedeLedger = new ClaimLedger();
    concedeLedger.addAssert('A', 0, {
      statement: 'Keep single Postgres instance for queue workloads.',
      assumptions: ['Queue churn < 200 jobs/s'],
      evidence: [],
      confidence: 0.8,
    });
    concedeLedger.applyOperation('B', 1, {
      op: 'CHALLENGE',
      targetClaimId: 'C1',
      flawType: 'edge_case',
      argument: 'Monthly bursts double dead-tuple churn and stall autovacuum.',
    });
    concedeLedger.applyOperation('A', 1, {
      op: 'DEFEND',
      targetClaimId: 'C1',
      targetChallengeId: 'CH1',
      argument: 'Aggressive queue-table autovacuum keeps bloat below 20%.',
      evidence: [],
    });
    concedeLedger.applyOperation('A', 2, {
      op: 'CONCEDE',
      targetClaimId: 'C1',
      falsifierChallengeId: 'CH1',
      whatChanged: 'Burst benchmark showed primary p99 latency regressed 35%, falsifying single-DB safety.',
    });
    expect(concedeLedger.getClaim('C1')?.status).toBe('conceded');
    expect(concedeLedger.getChallenge('CH1')?.status).toBe('conceded');
    expect(concedeLedger.getChallenge('CH1')?.resolution?.action).toBe('CONCEDE');
  });

  it('rejects direct ClaimLedger DEFEND mutations against non-open challenges', () => {
    const ledger = new ClaimLedger();
    ledger.addAssert('A', 0, {
      statement: 'Keep modular monolith with module-owned schemas.',
      assumptions: ['Team size under 25'],
      evidence: ['CI import lint'],
      confidence: 0.82,
    });
    ledger.applyOperation('B', 1, {
      op: 'CHALLENGE',
      targetClaimId: 'C1',
      flawType: 'tradeoff',
      argument: 'Coupled deploys delay independent billing hotfixes.',
    });
    ledger.applyOperation('A', 1, {
      op: 'REVISE',
      targetClaimId: 'C1',
      triggerChallengeId: 'CH1',
      revisedStatement: 'Keep modular monolith with feature flags isolating hotfixes.',
      revisedAssumptions: ['Team size under 25', 'Feature flags isolate rollouts'],
    });

    expect(() =>
      ledger.applyOperation('A', 2, {
        op: 'DEFEND',
        targetClaimId: 'C1',
        targetChallengeId: 'CH1',
        argument: 'Attempting to overwrite an already revised challenge resolution.',
        evidence: [],
      }),
    ).toThrow(/non-open challenge CH1/i);

    expect(() =>
      ledger.applyOperation('A', 2, {
        op: 'REVISE',
        targetClaimId: 'C1',
        triggerChallengeId: 'CH1',
        revisedStatement: 'Attempting to revise using an already-revised challenge.',
        revisedAssumptions: ['Team size under 25'],
      }),
    ).toThrow(/already-resolved challenge CH1/i);

    expect(() =>
      ledger.applyOperation('A', 2, {
        op: 'CONCEDE',
        targetClaimId: 'C1',
        falsifierChallengeId: 'CH1',
        whatChanged: 'Attempting to concede using an already-revised challenge.',
      }),
    ).toThrow(/already-resolved challenge CH1/i);
  });
});
