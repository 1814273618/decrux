import { describe, expect, it } from 'vitest';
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
});
