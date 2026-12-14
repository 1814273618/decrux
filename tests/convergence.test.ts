import { describe, expect, it } from 'vitest';
import { checkConvergence, determineVerdictStatus } from '../src/protocol/convergence.js';
import { ClaimLedger } from '../src/protocol/ledger.js';
import type { LedgerSnapshot } from '../src/protocol/schema.js';

function createSeededLedger(): ClaimLedger {
  const ledger = new ClaimLedger();
  ledger.addAssert('A', 0, {
    statement: 'Postgres SKIP LOCKED handles background jobs without Redis.',
    assumptions: ['Throughput < 500 jobs/s'],
    evidence: ['Current peak is 120 jobs/s'],
    confidence: 0.85,
  });
  ledger.addAssert('B', 0, {
    statement: 'Redis BullMQ is required for sub-10ms job dispatch.',
    assumptions: ['Email jobs require sub-10ms dispatch'],
    evidence: [],
    confidence: 0.8,
  });
  return ledger;
}

describe('determineVerdictStatus', () => {
  it('returns UNRESOLVED_SPLIT when all claims are conceded (0 live claims)', () => {
    const ledger = createSeededLedger();
    ledger.applyOperation('B', 1, {
      op: 'CHALLENGE',
      targetClaimId: 'C1',
      flawType: 'edge_case',
      argument: 'Long worker transactions block Postgres autovacuum on queue tables.',
    });
    ledger.applyOperation('A', 1, {
      op: 'CHALLENGE',
      targetClaimId: 'C2',
      flawType: 'assumption',
      argument: 'Background email jobs tolerate a 2-second SLA instead of sub-10ms.',
    });
    ledger.applyOperation('A', 2, {
      op: 'CONCEDE',
      targetClaimId: 'C1',
      falsifierChallengeId: 'CH1',
      whatChanged: 'Long-running worker transactions falsify safe single-DB queue isolation.',
    });
    ledger.applyOperation('B', 2, {
      op: 'CONCEDE',
      targetClaimId: 'C2',
      falsifierChallengeId: 'CH2',
      whatChanged: 'Actual 2-second SLA falsifies the sub-10ms latency requirement.',
    });

    expect(ledger.getLiveClaims()).toHaveLength(0);
    expect(ledger.getOpenChallenges()).toHaveLength(0);
    expect(determineVerdictStatus(ledger)).toBe('UNRESOLVED_SPLIT');
    expect(determineVerdictStatus(new ClaimLedger())).toBe('UNRESOLVED_SPLIT');
  });

  it('returns CONVERGED when live claims have only resolved challenges even if a conceded claim retains a historical rebutted challenge', () => {
    const ledger = createSeededLedger();

    // CH1 on C2 is defended -> 'rebutted'
    ledger.applyOperation('A', 1, {
      op: 'CHALLENGE',
      targetClaimId: 'C2',
      flawType: 'assumption',
      argument: 'Email jobs tolerate 2-second delivery delay rather than sub-10ms.',
    });
    ledger.applyOperation('B', 1, {
      op: 'DEFEND',
      targetClaimId: 'C2',
      targetChallengeId: 'CH1',
      argument: 'Webhook retries share the same queue and need sub-10ms dispatch.',
      evidence: ['Webhook p99 budget is 15ms'],
    });

    // CH2 on C2 later falsifies C2 -> C2 becomes 'conceded', while CH1 remains 'rebutted' on dead C2
    ledger.applyOperation('A', 2, {
      op: 'CHALLENGE',
      targetClaimId: 'C2',
      flawType: 'tradeoff',
      argument: 'Dedicated Redis cluster costs more than separating webhook retries onto SQS.',
    });
    ledger.applyOperation('B', 2, {
      op: 'CONCEDE',
      targetClaimId: 'C2',
      falsifierChallengeId: 'CH2',
      whatChanged: 'Separating webhook retries eliminates the sole sub-10ms workload justifying Redis.',
    });

    // Live claim C1 has its challenge resolved via REVISE
    ledger.applyOperation('B', 1, {
      op: 'CHALLENGE',
      targetClaimId: 'C1',
      flawType: 'edge_case',
      argument: 'Long worker transactions on queue tables stall Postgres autovacuum.',
    });
    ledger.applyOperation('A', 2, {
      op: 'REVISE',
      targetClaimId: 'C1',
      triggerChallengeId: 'CH3',
      revisedStatement:
        'Postgres SKIP LOCKED handles background jobs without Redis when dequeue tx stays under 50ms.',
      revisedAssumptions: ['Throughput < 500 jobs/s', 'Dequeue tx closes before job execution'],
    });

    expect(ledger.getLiveClaims().map((c) => c.id)).toEqual(['C1']);
    expect(ledger.getClaim('C2')?.status).toBe('conceded');
    expect(ledger.getChallenge('CH1')).toMatchObject({
      targetClaimId: 'C2',
      status: 'rebutted',
    });
    expect(ledger.getChallenge('CH2')?.status).toBe('conceded');
    expect(ledger.getChallenge('CH3')?.status).toBe('revised');
    expect(ledger.getOpenChallenges()).toHaveLength(0);

    // Historical rebuttal on conceded C2 must not block CONVERGED on live claim C1
    expect(determineVerdictStatus(ledger)).toBe('CONVERGED');
  });

  it('returns UNRESOLVED_SPLIT when a live claim has a rebutted challenge even with 0 open challenges', () => {
    const ledger = createSeededLedger();
    ledger.applyOperation('B', 1, {
      op: 'CHALLENGE',
      targetClaimId: 'C1',
      flawType: 'tradeoff',
      argument: 'Queue table churn degrades primary Postgres write throughput under peak load.',
    });
    ledger.applyOperation('A', 1, {
      op: 'DEFEND',
      targetClaimId: 'C1',
      targetChallengeId: 'CH1',
      argument: 'Measured 120 jobs/s adds less than 2% WAL overhead on our primary.',
      evidence: ['Staging pgbench WAL overhead report'],
    });
    ledger.applyOperation('A', 1, {
      op: 'CHALLENGE',
      targetClaimId: 'C2',
      flawType: 'assumption',
      argument: 'Email jobs tolerate 2-second delay and do not require sub-10ms dispatch.',
    });
    ledger.applyOperation('B', 2, {
      op: 'REVISE',
      targetClaimId: 'C2',
      triggerChallengeId: 'CH2',
      revisedStatement: 'Redis BullMQ is required only for interactive notification jobs.',
      revisedAssumptions: ['Interactive notifications require sub-50ms dispatch'],
    });

    expect(ledger.getOpenChallenges()).toHaveLength(0);
    expect(ledger.getClaim('C1')?.status).toBe('active');
    expect(ledger.getChallenge('CH1')?.status).toBe('rebutted');
    expect(determineVerdictStatus(ledger)).toBe('UNRESOLVED_SPLIT');
  });

  it('returns UNRESOLVED_SPLIT when any open challenge remains', () => {
    const ledger = createSeededLedger();
    ledger.applyOperation('A', 1, {
      op: 'CHALLENGE',
      targetClaimId: 'C2',
      flawType: 'assumption',
      argument: 'Background jobs do not require sub-10ms dispatch latency.',
    });

    expect(ledger.getOpenChallenges()).toHaveLength(1);
    expect(determineVerdictStatus(ledger)).toBe('UNRESOLVED_SPLIT');
  });

  it('accepts both ClaimLedger instances and plain LedgerSnapshot objects consistently', () => {
    const convergedLedger = createSeededLedger();
    convergedLedger.applyOperation('A', 1, {
      op: 'CHALLENGE',
      targetClaimId: 'C2',
      flawType: 'assumption',
      argument: 'Actual SLA is 2 seconds rather than sub-10ms.',
    });
    convergedLedger.applyOperation('B', 1, {
      op: 'CONCEDE',
      targetClaimId: 'C2',
      falsifierChallengeId: 'CH1',
      whatChanged: 'Confirmed 2-second SLA invalidates the sub-10ms Redis premise.',
    });
    convergedLedger.applyOperation('B', 1, {
      op: 'CHALLENGE',
      targetClaimId: 'C1',
      flawType: 'edge_case',
      argument: 'Long transactions stall autovacuum on the queue table.',
    });
    convergedLedger.applyOperation('A', 2, {
      op: 'REVISE',
      targetClaimId: 'C1',
      triggerChallengeId: 'CH2',
      revisedStatement: 'Postgres SKIP LOCKED works when dequeue transactions stay under 50ms.',
      revisedAssumptions: ['Throughput < 500 jobs/s', 'Dequeue tx < 50ms'],
    });

    const convergedSnapshot = convergedLedger.snapshot();
    expect(convergedSnapshot).not.toBeInstanceOf(ClaimLedger);
    expect(determineVerdictStatus(convergedLedger)).toBe('CONVERGED');
    expect(determineVerdictStatus(convergedSnapshot)).toBe('CONVERGED');

    const plainConvergedSnapshot: LedgerSnapshot = {
      claims: [
        {
          id: 'C1',
          author: 'A',
          roundCreated: 0,
          statement: 'Scoped Postgres queue meets SLA under 500 jobs/s.',
          assumptions: ['Throughput < 500 jobs/s'],
          evidence: ['Load test at 500 jobs/s'],
          confidence: 0.85,
          verified: true,
          tags: [],
          status: 'revised',
          revisions: [],
        },
      ],
      challenges: [
        {
          id: 'CH1',
          author: 'B',
          roundCreated: 1,
          targetClaimId: 'C1',
          flawType: 'edge_case',
          argument: 'Queue table bloat degrades scan latency.',
          status: 'revised',
          resolution: {
            round: 2,
            byAgent: 'A',
            action: 'REVISE',
            detail: 'Scoped Postgres queue meets SLA under 500 jobs/s.',
          },
        },
      ],
    };

    expect(determineVerdictStatus(plainConvergedSnapshot)).toBe('CONVERGED');

    const plainOpenSnapshot: LedgerSnapshot = {
      ...plainConvergedSnapshot,
      challenges: [{ ...plainConvergedSnapshot.challenges[0]!, status: 'open', resolution: undefined }],
    };
    expect(determineVerdictStatus(plainOpenSnapshot)).toBe('UNRESOLVED_SPLIT');

    const plainRebuttedSnapshot: LedgerSnapshot = {
      ...plainConvergedSnapshot,
      challenges: [{ ...plainConvergedSnapshot.challenges[0]!, status: 'rebutted' }],
    };
    expect(determineVerdictStatus(plainRebuttedSnapshot)).toBe('UNRESOLVED_SPLIT');
  });

  it('returns UNRESOLVED_SPLIT when live claims exist with zero challenges (no cross-examination)', () => {
    const ledger = createSeededLedger();
    expect(ledger.getLiveClaims()).toHaveLength(2);
    expect(ledger.getChallenges()).toHaveLength(0);
    expect(determineVerdictStatus(ledger)).toBe('UNRESOLVED_SPLIT');
    expect(determineVerdictStatus(ledger.snapshot())).toBe('UNRESOLVED_SPLIT');
  });
});

describe('checkConvergence', () => {
  it('stops with ALL_CHALLENGES_RESOLVED when 0 open challenges and 0 new challenges occurred in the round', () => {
    const ledger = createSeededLedger();
    ledger.applyOperation('A', 1, {
      op: 'CHALLENGE',
      targetClaimId: 'C2',
      flawType: 'assumption',
      argument: 'Actual SLA is 2 seconds instead of sub-10ms.',
    });
    ledger.applyOperation('B', 1, {
      op: 'CONCEDE',
      targetClaimId: 'C2',
      falsifierChallengeId: 'CH1',
      whatChanged: 'Actual 2-second SLA falsifies the sub-10ms dispatch assumption.',
    });
    ledger.applyOperation('B', 1, {
      op: 'CHALLENGE',
      targetClaimId: 'C1',
      flawType: 'edge_case',
      argument: 'Long transactions stall autovacuum on queue tables.',
    });
    ledger.applyOperation('A', 2, {
      op: 'REVISE',
      targetClaimId: 'C1',
      triggerChallengeId: 'CH2',
      revisedStatement: 'Postgres SKIP LOCKED handles jobs cleanly with short dequeue transactions.',
      revisedAssumptions: ['Throughput < 500 jobs/s', 'Dequeue tx < 50ms'],
    });

    expect(ledger.getOpenChallenges()).toHaveLength(0);
    expect(ledger.getChallenges()).toHaveLength(2);

    const resolved = checkConvergence({
      round: 2,
      maxRounds: 4,
      newAssertsInRound: 0,
      newChallengesInRound: 0,
      consecutiveStagnantRounds: 0,
      ledger,
    });
    expect(resolved).toMatchObject({
      shouldStop: true,
      reason: 'ALL_CHALLENGES_RESOLVED',
      nextConsecutiveStagnantRounds: 1,
    });
    expect(resolved.summary).toContain('Round 2');

    // Guard check: 0 open challenges does NOT stop early when a new challenge was raised this round
    const stillActiveRound = checkConvergence({
      round: 2,
      maxRounds: 4,
      newAssertsInRound: 0,
      newChallengesInRound: 1,
      consecutiveStagnantRounds: 0,
      ledger,
    });
    expect(stillActiveRound).toEqual({
      shouldStop: false,
      nextConsecutiveStagnantRounds: 0,
    });
  });

  it('tracks STAGNATION across consecutive empty rounds and resets counter on new ASSERT or CHALLENGE', () => {
    const ledger = createSeededLedger();
    ledger.applyOperation('A', 1, {
      op: 'CHALLENGE',
      targetClaimId: 'C2',
      flawType: 'assumption',
      argument: 'Background jobs do not need sub-10ms dispatch latency.',
    });

    // 1st consecutive stagnant round -> do not stop yet, increment counter to 1
    const firstStagnant = checkConvergence({
      round: 2,
      maxRounds: 6,
      newAssertsInRound: 0,
      newChallengesInRound: 0,
      consecutiveStagnantRounds: 0,
      ledger,
    });
    expect(firstStagnant).toEqual({
      shouldStop: false,
      nextConsecutiveStagnantRounds: 1,
    });

    // New ASSERT resets stagnant streak back to 0
    const resetByAssert = checkConvergence({
      round: 3,
      maxRounds: 6,
      newAssertsInRound: 1,
      newChallengesInRound: 0,
      consecutiveStagnantRounds: firstStagnant.nextConsecutiveStagnantRounds,
      ledger,
    });
    expect(resetByAssert).toEqual({
      shouldStop: false,
      nextConsecutiveStagnantRounds: 0,
    });

    // New CHALLENGE also resets stagnant streak back to 0
    const resetByChallenge = checkConvergence({
      round: 3,
      maxRounds: 6,
      newAssertsInRound: 0,
      newChallengesInRound: 1,
      consecutiveStagnantRounds: firstStagnant.nextConsecutiveStagnantRounds,
      ledger,
    });
    expect(resetByChallenge).toEqual({
      shouldStop: false,
      nextConsecutiveStagnantRounds: 0,
    });

    // 2nd consecutive stagnant round -> triggers STAGNATION early before maxRounds
    const secondStagnant = checkConvergence({
      round: 4,
      maxRounds: 6,
      newAssertsInRound: 0,
      newChallengesInRound: 0,
      consecutiveStagnantRounds: firstStagnant.nextConsecutiveStagnantRounds,
      ledger,
    });
    expect(secondStagnant).toMatchObject({
      shouldStop: true,
      reason: 'STAGNATION',
      nextConsecutiveStagnantRounds: 2,
    });
    expect(secondStagnant.summary).toContain('2 consecutive rounds');
  });

  it('stops with MAX_ROUNDS_REACHED when round reaches maxRounds with open challenges remaining', () => {
    const ledger = createSeededLedger();
    ledger.applyOperation('A', 1, {
      op: 'CHALLENGE',
      targetClaimId: 'C2',
      flawType: 'tradeoff',
      argument: 'Operating Redis Sentinel adds failover paging and persistence overhead.',
    });

    const beforeCap = checkConvergence({
      round: 2,
      maxRounds: 3,
      newAssertsInRound: 0,
      newChallengesInRound: 1,
      consecutiveStagnantRounds: 0,
      ledger,
    });
    expect(beforeCap).toEqual({
      shouldStop: false,
      nextConsecutiveStagnantRounds: 0,
    });

    const atCap = checkConvergence({
      round: 3,
      maxRounds: 3,
      newAssertsInRound: 0,
      newChallengesInRound: 1,
      consecutiveStagnantRounds: 0,
      ledger,
    });
    expect(atCap).toMatchObject({
      shouldStop: true,
      reason: 'MAX_ROUNDS_REACHED',
      nextConsecutiveStagnantRounds: 0,
    });
    expect(atCap.summary).toContain('3 rounds');
    expect(atCap.summary).toContain('1 open challenge(s)');
  });

  it('does not stop with ALL_CHALLENGES_RESOLVED when zero challenges have ever been raised', () => {
    const ledger = createSeededLedger();

    const round1 = checkConvergence({
      round: 1,
      maxRounds: 3,
      newAssertsInRound: 0,
      newChallengesInRound: 0,
      consecutiveStagnantRounds: 0,
      ledger,
    });

    expect(round1).toEqual({
      shouldStop: false,
      nextConsecutiveStagnantRounds: 1,
    });
  });

  it('does not stop with ALL_CHALLENGES_RESOLVED when a new ASSERT was introduced in the same round', () => {
    const ledger = createSeededLedger();
    ledger.applyOperation('A', 1, {
      op: 'CHALLENGE',
      targetClaimId: 'C2',
      flawType: 'assumption',
      argument: 'Background email jobs tolerate a 2-second SLA rather than sub-10ms.',
    });
    ledger.applyOperation('B', 2, {
      op: 'REVISE',
      targetClaimId: 'C2',
      triggerChallengeId: 'CH1',
      revisedStatement: 'Redis BullMQ is only needed for sub-50ms interactive notifications.',
      revisedAssumptions: ['Interactive notifications require sub-50ms latency'],
    });
    ledger.addAssert('B', 3, {
      statement: 'Unvetted late-round claim introduced after challenges cleared.',
      assumptions: ['Needs opponent review in next round'],
      evidence: [],
      confidence: 0.75,
    });

    const round3 = checkConvergence({
      round: 3,
      maxRounds: 4,
      newAssertsInRound: 1,
      newChallengesInRound: 0,
      consecutiveStagnantRounds: 0,
      ledger,
    });

    expect(round3).toEqual({
      shouldStop: false,
      nextConsecutiveStagnantRounds: 0,
    });
  });

  it('resets consecutiveStagnantRounds when resolvedOpsInRound > 0 instead of tripping STAGNATION', () => {
    const ledger = createSeededLedger();
    ledger.applyOperation('A', 1, {
      op: 'CHALLENGE',
      targetClaimId: 'C2',
      flawType: 'tradeoff',
      argument: 'Redis Sentinel adds failover paging overhead.',
    });

    const activeResolutionRound = checkConvergence({
      round: 3,
      maxRounds: 5,
      newAssertsInRound: 0,
      newChallengesInRound: 0,
      resolvedOpsInRound: 1,
      consecutiveStagnantRounds: 1,
      ledger,
    });

    expect(activeResolutionRound).toEqual({
      shouldStop: false,
      nextConsecutiveStagnantRounds: 0,
    });
  });
});
