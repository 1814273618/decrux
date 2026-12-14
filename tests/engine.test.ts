import { describe, expect, it } from 'vitest';
import { getPreset } from '../src/presets/index.js';
import type { ChatMessage } from '../src/providers/types.js';
import { DeliberationEngine } from '../src/protocol/engine.js';
import type { DeliberationEvent } from '../src/protocol/schema.js';
import { MockProvider } from './helpers/mock-provider.js';

describe('DeliberationEngine', () => {
  it('executes Phase 0 Blind Draft in parallel isolation without leaking opponent claims, private contexts, or model names', async () => {
    let draftAStarted = false;
    let draftBStarted = false;
    let draftBSawAStartBeforeAFinished = false;

    let resolveGateA!: () => void;
    const waitGateA = new Promise<void>((r) => {
      resolveGateA = r;
    });

    const providerB = new MockProvider({
      modelName: 'secret-provider-beta-v7',
      structuredResponses: [
        // Phase 0 Blind Draft
        async () => {
          draftBStarted = true;
          draftBSawAStartBeforeAFinished = draftAStarted;
          resolveGateA();
          return {
            positionSummary: 'Keep Redis BullMQ for low-latency job processing.',
            claims: [
              {
                statement: 'BullMQ delivers sub-10ms dispatch latency without DB write amplification.',
                assumptions: ['Jobs require sub-10ms dispatch'],
                evidence: [],
                confidence: 0.8,
              },
            ],
            keyAssumptions: ['Sub-10ms latency needed'],
          };
        },
        // Round 1
        {
          stanceSummary: 'Challenge Postgres vacuum risk.',
          operations: [
            {
              op: 'CHALLENGE',
              targetClaimId: 'C1',
              flawType: 'edge_case',
              argument: 'Long worker transactions on Postgres queue tables block autovacuum.',
            },
          ],
        },
        // Round 2
        {
          stanceSummary: 'Concede C2 latency premise and probe Postgres polling CPU.',
          operations: [
            {
              op: 'CONCEDE',
              targetClaimId: 'C2',
              falsifierChallengeId: 'CH1',
              whatChanged:
                'Email job SLA is 2 seconds rather than 10ms, falsifying the low-latency requirement behind C2.',
            },
            {
              op: 'CHALLENGE',
              targetClaimId: 'C1',
              flawType: 'tradeoff',
              argument: 'LISTEN/NOTIFY fallback polling creates baseline DB CPU overhead at idle.',
            },
          ],
        },
        // Round 3
        {
          stanceSummary: 'No remaining objections after C1 revision.',
          operations: [],
        },
      ],
    });

    const providerA = new MockProvider({
      modelName: 'secret-provider-alpha-v9',
      structuredResponses: [
        async () => {
          draftAStarted = true;
          await waitGateA;
          return {
            positionSummary: 'Adopt Postgres SKIP LOCKED queue.',
            claims: [
              {
                statement: 'Postgres queue eliminates Redis operational overhead.',
                assumptions: ['Throughput stays below 500 jobs/sec'],
                evidence: ['Current workload is 120 jobs/sec'],
                confidence: 0.85,
              },
            ],
            keyAssumptions: ['Throughput < 500 jobs/sec'],
          };
        },
        {
          stanceSummary: 'Challenge Agent B latency assumption.',
          operations: [
            {
              op: 'CHALLENGE',
              targetClaimId: 'C2',
              flawType: 'assumption',
              argument: 'Background email jobs tolerate 2s delay and do not require sub-10ms dispatch.',
            },
          ],
        },
        {
          stanceSummary: 'Revise C1 with autovacuum guardrails and probe Redis HA cost.',
          operations: [
            {
              op: 'REVISE',
              targetClaimId: 'C1',
              triggerChallengeId: 'CH2',
              revisedStatement:
                'Postgres queue eliminates Redis overhead provided dequeue transactions stay under 50ms.',
              revisedAssumptions: ['Throughput < 500 jobs/sec', 'Short dequeue tx'],
            },
            {
              op: 'CHALLENGE',
              targetClaimId: 'C2',
              flawType: 'tradeoff',
              argument: 'Running Redis Sentinel/Cluster adds failover paging and AOF tuning burden.',
            },
          ],
        },
        {
          stanceSummary: 'Revise C1 to include exponential backoff polling.',
          operations: [
            {
              op: 'REVISE',
              targetClaimId: 'C1',
              triggerChallengeId: 'CH4',
              revisedStatement:
                'Postgres queue with LISTEN/NOTIFY plus capped backoff polling eliminates Redis overhead with negligible idle DB CPU.',
              revisedAssumptions: ['Throughput < 500 jobs/sec', 'Short dequeue tx', 'Backoff <= 1s'],
            },
          ],
        },
      ],
    });

    const engine = new DeliberationEngine({
      question: 'Should we migrate from Redis BullMQ to a Postgres queue?',
      preset: getPreset('arch-review'),
      providerA,
      providerB,
      maxRounds: 4,
      sharedContext: 'SHARED_CONTEXT_TOKEN_XYZ',
      privateContextA: 'PRIVATE_CONTEXT_ALPHA_ONLY',
      privateContextB: 'PRIVATE_CONTEXT_BETA_ONLY',
    });

    const trace = await engine.run();

    // Parallel blind draft verification
    expect(draftAStarted).toBe(true);
    expect(draftBStarted).toBe(true);
    expect(draftBSawAStartBeforeAFinished).toBe(true);

    // Blind draft prompt isolation checks
    const draftAPrompt = providerA.calls[0]!.messages.map((m) => m.content).join('\n');
    const draftBPrompt = providerB.calls[0]!.messages.map((m) => m.content).join('\n');
    expect(draftAPrompt).toContain('SHARED_CONTEXT_TOKEN_XYZ');
    expect(draftAPrompt).toContain('PRIVATE_CONTEXT_ALPHA_ONLY');
    expect(draftAPrompt).not.toContain('PRIVATE_CONTEXT_BETA_ONLY');
    expect(draftAPrompt).not.toContain('BullMQ delivers sub-10ms');

    expect(draftBPrompt).toContain('SHARED_CONTEXT_TOKEN_XYZ');
    expect(draftBPrompt).toContain('PRIVATE_CONTEXT_BETA_ONLY');
    expect(draftBPrompt).not.toContain('PRIVATE_CONTEXT_ALPHA_ONLY');
    expect(draftBPrompt).not.toContain('Postgres queue eliminates Redis');

    // Model anonymity verification across all turns
    for (const call of [...providerA.calls, ...providerB.calls]) {
      const combined = call.messages.map((m) => m.content).join('\n');
      expect(combined).not.toContain('secret-provider-alpha-v9');
      expect(combined).not.toContain('secret-provider-beta-v7');
    }

    // Convergence & ledger state verification
    expect(trace.convergence.reason).toBe('ALL_CHALLENGES_RESOLVED');
    expect(trace.convergence.stoppedAtRound).toBe(3);
    expect(trace.verdictStatus).toBe('CONVERGED');
    expect(trace.telemetry.concededClaims).toBe(1);
    expect(trace.telemetry.revisedClaims).toBe(1);
  });

  it('intercepts premature sycophancy via Gate, retries with violation feedback, and logs telemetry', async () => {
    const events: DeliberationEvent[] = [];
    const firstRetryMarker = 'FIRST_RETRY_NEUTRAL_MARKER';
    const secondRetryMarker = 'SECOND_RETRY_NEUTRAL_MARKER';

    const providerA = new MockProvider({
      modelName: 'mock-a',
      structuredResponses: [
        // Phase 0
        {
          positionSummary: 'Use GraphQL federation across services.',
          claims: [
            {
              statement: 'GraphQL federation unifies client API contracts.',
              assumptions: ['Multiple frontend clients need custom projections'],
              evidence: [],
              confidence: 0.75,
            },
          ],
          keyAssumptions: [],
        },
        // Round 1
        {
          stanceSummary: 'Challenge REST BFF duplication.',
          operations: [
            {
              op: 'CHALLENGE',
              targetClaimId: 'C2',
              flawType: 'tradeoff',
              argument: 'Separate REST BFFs duplicate auth, schema validation, and response DTOs.',
            },
          ],
        },
      ],
    });

    const providerB = new MockProvider({
      modelName: 'mock-b',
      structuredResponses: [
        // Phase 0
        {
          positionSummary: 'Use typed REST BFF endpoints.',
          claims: [
            {
              statement: 'Typed REST BFFs are simpler to cache at the CDN layer.',
              assumptions: ['Public read traffic benefits from HTTP caching'],
              evidence: ['CDN hit ratio currently 72% on GET endpoints'],
              confidence: 0.85,
            },
          ],
          keyAssumptions: [],
        },
        // Round 1, Attempt 1 -> rejected by Gate
        {
          stanceSummary: `Holding position ${firstRetryMarker}.`,
          operations: [],
        },
        // Round 1, Attempt 2 -> still rejected; prior marker must not be replayed
        (messages: ChatMessage[]) => {
          expect(messages.map((m) => m.role)).toEqual(['system', 'user']);
          const combined = messages.map((m) => m.content).join('\n');
          const lastUserMsg = messages[messages.length - 1]?.content ?? '';
          expect(lastUserMsg).toContain('ANTI-SYCOPHANCY GATE');
          expect(lastUserMsg).toContain('PREMATURE_AGREEMENT');
          expect(combined).not.toContain(firstRetryMarker);
          expect(combined).toContain('Include at least one substantive CHALLENGE before agreeing or stopping.');
          return {
            stanceSummary: `Holding position ${secondRetryMarker}.`,
            operations: [],
          };
        },
        // Round 1, Attempt 3 -> fixes violation after latest fixed gate feedback
        (messages: ChatMessage[]) => {
          expect(messages.map((m) => m.role)).toEqual(['system', 'user']);
          const combined = messages.map((m) => m.content).join('\n');
          const lastUserMsg = messages[messages.length - 1]?.content ?? '';
          expect(lastUserMsg).toContain('ANTI-SYCOPHANCY GATE');
          expect(lastUserMsg).toContain('PREMATURE_AGREEMENT');
          expect(combined).not.toContain(firstRetryMarker);
          expect(combined).not.toContain(secondRetryMarker);
          expect((combined.match(/ANTI-SYCOPHANCY GATE/g) ?? [])).toHaveLength(1);
          return {
            stanceSummary: 'Defend REST BFF caching and challenge GraphQL N+1 and cache bypass.',
            operations: [
              {
                op: 'DEFEND',
                targetClaimId: 'C2',
                targetChallengeId: 'CH1',
                argument: 'OpenAPI codegen shares schemas across BFFs without GraphQL gateway overhead.',
                evidence: ['Existing OpenAPI generator in CI'],
              },
              {
                op: 'CHALLENGE',
                targetClaimId: 'C1',
                flawType: 'edge_case',
                argument: 'POST-based GraphQL queries bypass standard HTTP CDN caching and risk deep query DoS.',
              },
            ],
          };
        },
      ],
    });

    const engine = new DeliberationEngine({
      question: 'GraphQL Federation vs REST BFF?',
      preset: getPreset('arch-review'),
      providerA,
      providerB,
      maxRounds: 1,
      maxGateRetries: 2,
      onEvent: (e) => events.push(e),
    });

    const trace = await engine.run();

    expect(trace.telemetry.gateRejections).toBe(2);
    expect(trace.telemetry.blockedConcessions).toBe(2);
    expect(trace.telemetry.gateExhaustedTurns).toBe(0);
    expect(events.some((e) => e.type === 'gate_rejected')).toBe(true);

    const round1TurnB = trace.rounds[0]!.turns[1]!;
    expect(round1TurnB.attempts).toHaveLength(3);
    expect(round1TurnB.attempts[0]!.gate.passed).toBe(false);
    expect(round1TurnB.attempts[0]!.gate.violations.some((v) => v.code === 'PREMATURE_AGREEMENT')).toBe(
      true,
    );
    expect(round1TurnB.attempts[1]!.gate.passed).toBe(false);
    expect(round1TurnB.attempts[2]!.gate.passed).toBe(true);
    expect(round1TurnB.appliedOperations.map((op) => op.op)).toEqual(['DEFEND', 'CHALLENGE']);
    expect(trace.verdictStatus).toBe('UNRESOLVED_SPLIT');
  });

  it('triggers Stagnation Circuit Breaker after 2 consecutive stagnant rounds without burning remaining rounds', async () => {
    const providerA = new MockProvider({
      modelName: 'mock-a',
      structuredResponses: [
        // Phase 0
        {
          positionSummary: 'Favor Rust rewrite for parser.',
          claims: [
            {
              statement: 'Rust eliminates GC latency spikes in log ingestion.',
              assumptions: ['P99 spikes are caused by GC pauses'],
              evidence: [],
              confidence: 0.7,
            },
          ],
          keyAssumptions: [],
        },
        // Round 1: challenges C2
        {
          stanceSummary: 'Challenge Go GC assumption.',
          operations: [
            {
              op: 'CHALLENGE',
              targetClaimId: 'C2',
              flawType: 'assumption',
              argument: 'Go GC pauses still exceed 10ms under 50GB heap allocations.',
            },
          ],
        },
        // Round 2: defends C1 and challenges C2 on another flaw
        {
          stanceSummary: 'Defend C1 and raise memory footprint tradeoff.',
          operations: [
            {
              op: 'DEFEND',
              targetClaimId: 'C1',
              targetChallengeId: 'CH2',
              argument: 'Team already has 2 senior Rust engineers reviewing parser crates.',
              evidence: [],
            },
            {
              op: 'CHALLENGE',
              targetClaimId: 'C2',
              flawType: 'tradeoff',
              argument: 'Go runtime uses ~2x resident RAM under bursty ingestion.',
            },
          ],
        },
        // Round 3: stagnant (0 asserts, 0 challenges)
        {
          stanceSummary: 'Standing firm; awaiting benchmark.',
          operations: [],
        },
        // Round 4: stagnant (0 asserts, 0 challenges) -> triggers breaker!
        {
          stanceSummary: 'Still awaiting benchmark.',
          operations: [],
        },
      ],
    });

    const providerB = new MockProvider({
      modelName: 'mock-b',
      structuredResponses: [
        // Phase 0
        {
          positionSummary: 'Keep Go ingestion service and tune GOGC.',
          claims: [
            {
              statement: 'Tuning Go memory ballast resolves P99 spikes faster than a Rust rewrite.',
              assumptions: ['Team velocity matters more than 20% RAM savings'],
              evidence: [],
              confidence: 0.75,
            },
          ],
          keyAssumptions: [],
        },
        // Round 1: defends C2 and challenges C1
        {
          stanceSummary: 'Challenge Rust hiring/ramp risk.',
          operations: [
            {
              op: 'DEFEND',
              targetClaimId: 'C2',
              targetChallengeId: 'CH1',
              argument: 'Go 1.22 GOMEMLIMIT keeps GC pauses under 2ms with pooled buffers.',
              evidence: [],
            },
            {
              op: 'CHALLENGE',
              targetClaimId: 'C1',
              flawType: 'tradeoff',
              argument: 'Full Rust rewrite stalls roadmap for 2 quarters.',
            },
          ],
        },
        // Round 2: defends CH3 and challenges C1 edge_case
        {
          stanceSummary: 'Defend RAM tradeoff and probe unsafe FFI.',
          operations: [
            {
              op: 'DEFEND',
              targetClaimId: 'C2',
              targetChallengeId: 'CH3',
              argument: 'RAM costs $400/mo whereas 2 quarters of engineering costs >$150k.',
              evidence: [],
            },
            {
              op: 'CHALLENGE',
              targetClaimId: 'C1',
              flawType: 'edge_case',
              argument: 'C FFI bindings to legacy compression libs still introduce memory safety risk.',
            },
          ],
        },
        // Round 3: stagnant (0 asserts, 0 challenges; note CH4 stays open!)
        {
          stanceSummary: 'No new points; core disagreement is empirical.',
          operations: [],
        },
        // Round 4: stagnant -> triggers STAGNATION before Round 5/6!
        {
          stanceSummary: 'Deadlocked until profiling data arrives.',
          operations: [],
        },
      ],
    });

    const engine = new DeliberationEngine({
      question: 'Rewrite log parser in Rust or tune Go?',
      preset: getPreset('arch-review'),
      providerA,
      providerB,
      maxRounds: 6,
    });

    const trace = await engine.run();

    expect(trace.convergence.reason).toBe('STAGNATION');
    expect(trace.convergence.stoppedAtRound).toBe(4);
    expect(trace.telemetry.roundsExecuted).toBe(4);
    expect(trace.verdictStatus).toBe('UNRESOLVED_SPLIT');
  });

  it('drops invalid operations when Gate retries are exhausted without corrupting ledger', async () => {
    const badTurn = {
      stanceSummary: 'Trying to concede without evidence while raising a valid challenge.',
      operations: [
        {
          op: 'CONCEDE' as const,
          targetClaimId: 'C2',
          falsifierChallengeId: 'NON_EXISTENT',
          whatChanged: 'Sure',
        },
        {
          op: 'CHALLENGE' as const,
          targetClaimId: 'C1',
          flawType: 'assumption' as const,
          argument: 'Claim C1 assumes zero schema drift across tenants.',
        },
      ],
    };

    const providerA = new MockProvider({
      structuredResponses: [
        {
          positionSummary: 'Use single shared database.',
          claims: [
            {
              statement: 'Single shared DB simplifies migrations.',
              assumptions: ['Uniform schema'],
              evidence: [],
              confidence: 0.7,
            },
          ],
          keyAssumptions: [],
        },
        {
          stanceSummary: 'Challenge per-tenant DB.',
          operations: [
            {
              op: 'CHALLENGE',
              targetClaimId: 'C2',
              flawType: 'tradeoff',
              argument: 'Managing 1,000 tenant databases explodes connection pool count.',
            },
          ],
        },
      ],
    });

    const providerB = new MockProvider({
      structuredResponses: [
        {
          positionSummary: 'Use database-per-tenant.',
          claims: [
            {
              statement: 'Database-per-tenant prevents noisy neighbor queries.',
              assumptions: ['< 500 tenants'],
              evidence: [],
              confidence: 0.8,
            },
          ],
          keyAssumptions: [],
        },
        badTurn,
        badTurn,
        badTurn,
      ],
    });

    const engine = new DeliberationEngine({
      question: 'Shared DB vs DB-per-tenant?',
      preset: getPreset('arch-review'),
      providerA,
      providerB,
      maxRounds: 1,
      maxGateRetries: 2,
    });

    const trace = await engine.run();

    expect(trace.telemetry.gateRejections).toBe(3);
    expect(trace.telemetry.blockedConcessions).toBe(3);
    expect(trace.telemetry.gateExhaustedTurns).toBe(1);
    // C2 must NOT have been conceded because the CONCEDE was dropped!
    const claimC2 = trace.finalLedger.claims.find((c) => c.id === 'C2');
    expect(claimC2?.status).toBe('active');
    // The valid CHALLENGE in op #1 WAS preserved!
    expect(trace.finalLedger.challenges.some((ch) => ch.targetClaimId === 'C1')).toBe(true);
  });

  it('retries Round 3 empty turns when recent high-confidence ASSERTs remain unchallenged', async () => {
    const providerA = new MockProvider({
      structuredResponses: [
        {
          positionSummary: 'Adopt event-sourced orders for auditability.',
          claims: [
            {
              statement: 'Event-sourced orders preserve a complete audit trail for disputes.',
              assumptions: ['Support needs immutable history'],
              evidence: [],
              confidence: 0.82,
            },
          ],
          keyAssumptions: [],
        },
        {
          stanceSummary: 'Challenge snapshot-only audit gaps.',
          operations: [
            {
              op: 'CHALLENGE',
              targetClaimId: 'C2',
              flawType: 'assumption',
              argument: 'Snapshot storage assumes current-state diffs are enough for chargeback audit trails.',
            },
          ],
        },
        {
          stanceSummary: 'Probe snapshot replay drift.',
          operations: [
            {
              op: 'CHALLENGE',
              targetClaimId: 'C2',
              flawType: 'edge_case',
              argument: 'Backfilled snapshots can mask deleted intermediate order states during incident review.',
            },
          ],
        },
        {
          stanceSummary: 'No further objections after existing challenges.',
          operations: [],
        },
        (messages: ChatMessage[]) => {
          const lastUserMsg = messages[messages.length - 1]?.content ?? '';
          expect(lastUserMsg).toContain('ANTI-SYCOPHANCY GATE');
          expect(lastUserMsg).toContain('Round 3');
          expect(lastUserMsg).toContain('C3');
          return {
            stanceSummary: 'Assert audit query mitigation and challenge fresh outbox confidence.',
            operations: [
              {
                op: 'ASSERT',
                statement: 'Materialized audit projections keep event-sourced order queries under compliance SLA.',
                assumptions: ['Projection rebuilds complete within nightly window'],
                evidence: [],
                confidence: 0.88,
              },
              {
                op: 'CHALLENGE',
                targetClaimId: 'C3',
                flawType: 'tradeoff',
                argument: 'Dual-write outbox recovery adds reconciliation jobs that can lag dispute timelines.',
              },
            ],
          };
        },
      ],
    });

    const providerB = new MockProvider({
      structuredResponses: [
        {
          positionSummary: 'Keep mutable order rows with snapshots.',
          claims: [
            {
              statement: 'Mutable order rows with snapshots minimize query complexity for support.',
              assumptions: ['Support mostly needs current order state'],
              evidence: [],
              confidence: 0.83,
            },
          ],
          keyAssumptions: [],
        },
        {
          stanceSummary: 'Challenge event replay migration risk.',
          operations: [
            {
              op: 'CHALLENGE',
              targetClaimId: 'C1',
              flawType: 'tradeoff',
              argument: 'Event replay migration requires rebuilding read models while orders continue changing.',
            },
          ],
        },
        {
          stanceSummary: 'Assert outbox mitigation and probe compliance edge case.',
          operations: [
            {
              op: 'ASSERT',
              statement: 'Transactional outbox snapshots provide reliable audit deltas without full event sourcing.',
              assumptions: ['Outbox consumers recover within minutes'],
              evidence: [],
              confidence: 0.87,
            },
            {
              op: 'CHALLENGE',
              targetClaimId: 'C1',
              flawType: 'edge_case',
              argument: 'Schema evolution in historical events can break replay for archived order formats.',
            },
          ],
        },
        {
          stanceSummary: 'No further objections after the projection claim.',
          operations: [],
        },
        (messages: ChatMessage[]) => {
          const lastUserMsg = messages[messages.length - 1]?.content ?? '';
          expect(lastUserMsg).toContain('ANTI-SYCOPHANCY GATE');
          expect(lastUserMsg).toContain('Round 3');
          expect(lastUserMsg).toContain('C4');
          return {
            stanceSummary: 'Challenge fresh projection confidence.',
            operations: [
              {
                op: 'CHALLENGE',
                targetClaimId: 'C4',
                flawType: 'assumption',
                argument: 'Nightly projection rebuild assumes no late-arriving corrections from payment processors.',
              },
            ],
          };
        },
      ],
    });

    const engine = new DeliberationEngine({
      question: 'Should orders move to event sourcing or remain snapshot-based?',
      preset: getPreset('arch-review'),
      providerA,
      providerB,
      maxRounds: 3,
      maxGateRetries: 1,
    });

    const trace = await engine.run();

    expect(trace.convergence.reason).toBe('MAX_ROUNDS_REACHED');
    expect(trace.convergence.stoppedAtRound).toBe(3);
    expect(trace.verdictStatus).toBe('UNRESOLVED_SPLIT');
    expect(trace.telemetry.gateRejections).toBe(2);
    expect(trace.telemetry.blockedConcessions).toBe(2);
    expect(trace.telemetry.gateExhaustedTurns).toBe(0);

    const round3 = trace.rounds[2]!;
    expect(round3.round).toBe(3);
    expect(round3.newAsserts).toBe(1);
    expect(round3.newChallenges).toBe(2);

    const [round3A, round3B] = round3.turns;
    expect(round3A!.agent).toBe('A');
    expect(round3A!.attempts).toHaveLength(2);
    expect(round3A!.attempts[0]!.gate.passed).toBe(false);
    expect(round3A!.attempts[0]!.gate.violations[0]?.message).toContain('C3');
    expect(round3A!.attempts[1]!.gate.passed).toBe(true);
    expect(round3A!.appliedOperations.map((op) => op.op)).toEqual(['ASSERT', 'CHALLENGE']);
    expect(round3A!.appliedOperations[0]).toMatchObject({ op: 'ASSERT', claimId: 'C4' });
    expect(round3A!.appliedOperations[1]).toMatchObject({ op: 'CHALLENGE', targetClaimId: 'C3' });

    expect(round3B!.agent).toBe('B');
    expect(round3B!.attempts).toHaveLength(2);
    expect(round3B!.attempts[0]!.gate.passed).toBe(false);
    expect(round3B!.attempts[0]!.gate.violations[0]?.message).toContain('C4');
    expect(round3B!.attempts[1]!.gate.passed).toBe(true);
    expect(round3B!.appliedOperations).toHaveLength(1);
    expect(round3B!.appliedOperations[0]).toMatchObject({ op: 'CHALLENGE', targetClaimId: 'C4' });

    expect(trace.finalLedger.claims.find((c) => c.id === 'C3')).toMatchObject({
      author: 'B',
      roundCreated: 2,
      confidence: 0.87,
      status: 'active',
    });
    expect(trace.finalLedger.claims.find((c) => c.id === 'C4')).toMatchObject({
      author: 'A',
      roundCreated: 3,
      confidence: 0.88,
      status: 'active',
    });
    expect(trace.finalLedger.challenges.find((ch) => ch.targetClaimId === 'C3')).toMatchObject({
      id: 'CH5',
      author: 'A',
      roundCreated: 3,
      status: 'open',
    });
    expect(trace.finalLedger.challenges.find((ch) => ch.targetClaimId === 'C4')).toMatchObject({
      id: 'CH6',
      author: 'B',
      roundCreated: 3,
      status: 'open',
    });
  });

  it('blocks premature CONCEDE on gate exhaustion so stubborn agents cannot capitulate by burning retries', async () => {
    const prematureCapitulation = {
      stanceSummary: 'You are right, conceding my claim immediately.',
      operations: [
        {
          op: 'CONCEDE' as const,
          targetClaimId: 'C2',
          falsifierChallengeId: 'CH1',
          whatChanged: 'Stripe Checkout removes PAN exposure from our monolith runtime.',
        },
      ],
    };

    const providerA = new MockProvider({
      structuredResponses: [
        {
          positionSummary: 'Keep monolith.',
          claims: [
            {
              statement: 'Single monolith keeps deploys fast.',
              assumptions: ['Small team'],
              evidence: ['3m deploy time'],
              confidence: 0.85,
            },
          ],
          keyAssumptions: [],
        },
        {
          stanceSummary: 'Challenge PCI isolation premise.',
          operations: [
            {
              op: 'CHALLENGE',
              targetClaimId: 'C2',
              flawType: 'assumption',
              argument: 'Stripe Checkout already keeps PANs out of the monolith runtime.',
            },
          ],
        },
      ],
    });

    const providerB = new MockProvider({
      structuredResponses: [
        {
          positionSummary: 'Split billing service.',
          claims: [
            {
              statement: 'Isolated billing service reduces PCI scope.',
              assumptions: ['Monolith handles raw PANs'],
              evidence: [],
              confidence: 0.75,
            },
          ],
          keyAssumptions: [],
        },
        prematureCapitulation,
        prematureCapitulation,
      ],
    });

    const engine = new DeliberationEngine({
      question: 'Should we split billing for PCI?',
      preset: getPreset('arch-review'),
      providerA,
      providerB,
      maxRounds: 1,
      maxGateRetries: 1,
    });

    const trace = await engine.run();

    expect(trace.telemetry.gateExhaustedTurns).toBe(1);
    expect(trace.telemetry.blockedConcessions).toBe(2);
    // Even after exhausting retries with an individually valid CONCEDE, C2 must NOT be conceded
    // because the turn failed PREMATURE_AGREEMENT!
    expect(trace.finalLedger.claims.find((c) => c.id === 'C2')?.status).toBe('active');
    expect(trace.rounds[0]!.turns[1]!.appliedOperations).toHaveLength(0);
  });

  it('runs a Closing Settlement Round when settlementPhase=true to eliminate last-word ambush and reach CONVERGED', async () => {
    const providerA = new MockProvider({
      structuredResponses: [
        // Phase 0
        {
          positionSummary: 'Migrate queue to Postgres SKIP LOCKED.',
          claims: [
            {
              statement: 'Postgres SKIP LOCKED simplifies ops by removing Redis.',
              assumptions: ['Throughput < 500 jobs/s'],
              evidence: ['Current load is 120 jobs/s'],
              confidence: 0.85,
            },
          ],
          keyAssumptions: ['Throughput < 500 jobs/s'],
        },
        // Round 1
        {
          stanceSummary: 'Challenge Redis latency need.',
          operations: [
            {
              op: 'CHALLENGE',
              targetClaimId: 'C2',
              flawType: 'assumption',
              argument: 'Email jobs only require 2s SLA, not sub-10ms dispatch.',
            },
          ],
        },
        // Settlement Round (R2) Attempt 1 -> illegally emits new CHALLENGE (blocked by SETTLEMENT_OP_FORBIDDEN!)
        {
          stanceSummary: 'Trying to counter-attack in settlement.',
          operations: [
            {
              op: 'CHALLENGE',
              targetClaimId: 'C2',
              flawType: 'tradeoff',
              argument: 'New attack should be blocked in settlement.',
            },
          ],
        },
        // Settlement Round (R2) Attempt 2 -> validly REVISEs C1 to settle CH2
        {
          stanceSummary: 'Settling CH2 by narrowing C1 to short dequeue transactions.',
          operations: [
            {
              op: 'REVISE',
              targetClaimId: 'C1',
              triggerChallengeId: 'CH2',
              revisedStatement:
                'Postgres SKIP LOCKED simplifies ops provided dequeue transactions stay under 50ms.',
              revisedAssumptions: ['Throughput < 500 jobs/s', 'Dequeue tx < 50ms'],
            },
          ],
        },
      ],
    });

    const providerB = new MockProvider({
      structuredResponses: [
        // Phase 0
        {
          positionSummary: 'Keep Redis BullMQ.',
          claims: [
            {
              statement: 'Redis BullMQ provides sub-10ms dispatch.',
              assumptions: ['Sub-10ms SLA needed'],
              evidence: [],
              confidence: 0.8,
            },
          ],
          keyAssumptions: ['Sub-10ms SLA needed'],
        },
        // Round 1: concedes C2 validly AND drops last-word challenge CH2 against C1!
        {
          stanceSummary: 'Concede C2 and ambush C1 on vacuum risk.',
          operations: [
            {
              op: 'CONCEDE',
              targetClaimId: 'C2',
              falsifierChallengeId: 'CH1',
              whatChanged: 'Actual 2s SLA falsifies the sub-10ms dispatch requirement.',
            },
            {
              op: 'CHALLENGE',
              targetClaimId: 'C1',
              flawType: 'edge_case',
              argument: 'Long worker transactions on queue tables stall autovacuum.',
            },
          ],
        },
      ],
    });

    const engine = new DeliberationEngine({
      question: 'Migrate BullMQ to Postgres?',
      preset: getPreset('arch-review'),
      providerA,
      providerB,
      maxRounds: 1,
      settlementPhase: true,
      positionA: 'Steelman Postgres SKIP LOCKED migration',
      positionB: 'Steelman keeping Redis BullMQ',
    });

    const trace = await engine.run();

    // Positions injected into prompts & recorded in config
    expect(providerA.calls[0]!.messages.map((m) => m.content).join('\n')).toContain(
      'Steelman Postgres SKIP LOCKED migration',
    );
    expect(providerB.calls[0]!.messages.map((m) => m.content).join('\n')).toContain(
      'Steelman keeping Redis BullMQ',
    );
    expect(trace.config.positions).toEqual({
      A: 'Steelman Postgres SKIP LOCKED migration',
      B: 'Steelman keeping Redis BullMQ',
    });

    // Settlement round ran ONLY for Agent A (Agent B had 0 open challenges!)
    expect(trace.rounds).toHaveLength(2);
    expect(trace.rounds[1]!.isSettlement).toBe(true);
    expect(trace.rounds[1]!.turns).toHaveLength(1);
    expect(trace.rounds[1]!.turns[0]!.agent).toBe('A');
    expect(trace.rounds[1]!.turns[0]!.attempts[0]!.gate.violations[0]?.code).toBe(
      'SETTLEMENT_OP_FORBIDDEN',
    );

    // Last-word ambush was cleanly resolved -> genuine CONVERGED!
    expect(trace.convergence.reason).toBe('SETTLEMENT_COMPLETED');
    expect(trace.verdictStatus).toBe('CONVERGED');
    expect(trace.telemetry.openChallenges).toBe(0);
    expect(providerB.calls).toHaveLength(2); // Draft + R1 only
  });

  it('aborts cleanly via AbortSignal without invoking subsequent rounds', async () => {
    const controller = new AbortController();
    const providerA = new MockProvider({
      structuredResponses: [
        async () => {
          controller.abort(new Error('user aborted'));
          return {
            positionSummary: 'Draft position from Agent A.',
            claims: [
              {
                statement: 'Claim from Agent A.',
                assumptions: [],
                evidence: [],
                confidence: 0.7,
              },
            ],
            keyAssumptions: [],
          };
        },
      ],
    });
    const providerB = new MockProvider({
      structuredResponses: [
        {
          positionSummary: 'Draft position from Agent B.',
          claims: [
            {
              statement: 'Claim from Agent B.',
              assumptions: [],
              evidence: [],
              confidence: 0.7,
            },
          ],
          keyAssumptions: [],
        },
      ],
    });

    const engine = new DeliberationEngine({
      question: 'Abort test?',
      preset: getPreset('general'),
      providerA,
      providerB,
      maxRounds: 3,
      signal: controller.signal,
    });

    await expect(engine.run()).rejects.toThrow('user aborted');
    expect(providerA.calls).toHaveLength(1);
    expect(providerB.calls).toHaveLength(1);
  });

  it('runs bilateral Phase 1B Settlement with deduplicated convergence event and keeps UNRESOLVED_SPLIT after DEFEND', async () => {
    const events: DeliberationEvent[] = [];

    const providerA = new MockProvider({
      structuredResponses: [
        // Phase 0
        {
          positionSummary: 'Migrate queue to Postgres SKIP LOCKED.',
          claims: [
            {
              statement: 'Postgres SKIP LOCKED removes Redis operational overhead.',
              assumptions: ['Throughput < 500 jobs/s'],
              evidence: ['Current peak is 120 jobs/s'],
              confidence: 0.85,
            },
          ],
          keyAssumptions: ['Throughput < 500 jobs/s'],
        },
        // Round 1: opens CH1 against B's C2
        {
          stanceSummary: 'Challenge Redis latency assumption on C2.',
          operations: [
            {
              op: 'CHALLENGE',
              targetClaimId: 'C2',
              flawType: 'assumption',
              argument: 'Email jobs tolerate 2-second latency rather than sub-10ms dispatch.',
            },
          ],
        },
        // Phase 1B Settlement (Round 2): resolves CH2 via REVISE
        {
          stanceSummary: 'Revise C1 with short dequeue transaction guardrail.',
          operations: [
            {
              op: 'REVISE',
              targetClaimId: 'C1',
              triggerChallengeId: 'CH2',
              revisedStatement:
                'Postgres SKIP LOCKED removes Redis overhead provided dequeue tx stays under 50ms.',
              revisedAssumptions: ['Throughput < 500 jobs/s', 'Dequeue tx < 50ms'],
            },
          ],
        },
      ],
    });

    const providerB = new MockProvider({
      structuredResponses: [
        // Phase 0
        {
          positionSummary: 'Keep Redis BullMQ for low-latency jobs.',
          claims: [
            {
              statement: 'Redis BullMQ guarantees sub-10ms job dispatch.',
              assumptions: ['Jobs require sub-10ms dispatch'],
              evidence: [],
              confidence: 0.8,
            },
          ],
          keyAssumptions: ['Sub-10ms dispatch needed'],
        },
        // Round 1: opens CH2 against A's C1 while leaving CH1 open for Settlement
        {
          stanceSummary: 'Challenge Postgres autovacuum risk on C1.',
          operations: [
            {
              op: 'CHALLENGE',
              targetClaimId: 'C1',
              flawType: 'edge_case',
              argument: 'Long worker transactions on queue tables block Postgres autovacuum.',
            },
          ],
        },
        // Phase 1B Settlement (Round 2): resolves CH1 via DEFEND (marks CH1 rebutted)
        {
          stanceSummary: 'Defend C2 because webhook retries require sub-10ms dispatch.',
          operations: [
            {
              op: 'DEFEND',
              targetClaimId: 'C2',
              targetChallengeId: 'CH1',
              argument: 'Realtime webhook retries share this queue and have a 15ms p99 SLA.',
              evidence: ['Webhook p99 latency budget doc'],
            },
          ],
        },
      ],
    });

    const engine = new DeliberationEngine({
      question: 'Should we replace Redis BullMQ with Postgres SKIP LOCKED?',
      preset: getPreset('arch-review'),
      providerA,
      providerB,
      maxRounds: 1,
      settlementPhase: true,
      onEvent: (e) => events.push(e),
    });

    const trace = await engine.run();

    expect(trace.rounds).toHaveLength(2);
    expect(trace.rounds[1]!.isSettlement).toBe(true);
    expect(trace.rounds[1]!.turns.map((t) => t.agent)).toEqual(['A', 'B']);

    const convergenceEvents = events.filter((e) => e.type === 'convergence_triggered');
    expect(convergenceEvents).toHaveLength(1);
    expect(convergenceEvents[0]).toMatchObject({
      type: 'convergence_triggered',
      round: 2,
      reason: 'SETTLEMENT_COMPLETED',
    });

    expect(trace.convergence.reason).toBe('SETTLEMENT_COMPLETED');
    expect(trace.convergence.stoppedAtRound).toBe(2);
    expect(trace.telemetry.roundsExecuted).toBe(2);
    expect(trace.telemetry.openChallenges).toBe(0);
    expect(trace.telemetry.revisedChallenges).toBe(1);
    expect(trace.telemetry.rebuttedChallenges).toBe(1);
    expect(trace.verdictStatus).toBe('UNRESOLVED_SPLIT');
  });

  it('skips Phase 1B Settlement when maxRounds is reached with 0 open challenges', async () => {
    const events: DeliberationEvent[] = [];

    const providerA = new MockProvider({
      structuredResponses: [
        // Phase 0
        {
          positionSummary: 'Keep a single regional primary database.',
          claims: [
            {
              statement: 'Single regional primary simplifies strong write consistency.',
              assumptions: ['Multi-minute failover outage is acceptable'],
              evidence: [],
              confidence: 0.75,
            },
          ],
          keyAssumptions: ['Multi-minute failover outage is acceptable'],
        },
        // Round 1: challenges C2 -> CH1
        {
          stanceSummary: 'Challenge LWW data loss risk in active-active writes.',
          operations: [
            {
              op: 'CHALLENGE',
              targetClaimId: 'C2',
              flawType: 'edge_case',
              argument: 'Concurrent active-active writes cause silent last-write-wins inventory loss.',
            },
          ],
        },
        // Round 2: concedes C1 (leaving A with 0 live claims) and raises CH3 on C2
        {
          stanceSummary: 'Concede C1 failover premise and probe financial debit invariants on C2.',
          operations: [
            {
              op: 'CONCEDE',
              targetClaimId: 'C1',
              falsifierChallengeId: 'CH2',
              whatChanged: 'Multi-minute regional failover violates our 30-second RTO contract.',
            },
            {
              op: 'CHALLENGE',
              targetClaimId: 'C2',
              flawType: 'assumption',
              argument: 'CRDT counters cannot enforce non-negative balance checks on financial debits.',
            },
          ],
        },
      ],
    });

    const providerB = new MockProvider({
      structuredResponses: [
        // Phase 0
        {
          positionSummary: 'Adopt multi-region active-active writes.',
          claims: [
            {
              statement: 'Multi-region active-active writes eliminate regional write downtime.',
              assumptions: ['Conflict resolution is deterministic'],
              evidence: [],
              confidence: 0.8,
            },
          ],
          keyAssumptions: ['Deterministic conflict resolution'],
        },
        // Round 1: revises C2 for CH1 and challenges C1 -> CH2
        {
          stanceSummary: 'Scope C2 to CRDT counters and challenge single-region failover RTO.',
          operations: [
            {
              op: 'REVISE',
              targetClaimId: 'C2',
              triggerChallengeId: 'CH1',
              revisedStatement:
                'Multi-region active-active with CRDT counters avoids silent LWW data loss.',
              revisedAssumptions: ['Data model fits CRDT merge semantics'],
            },
            {
              op: 'CHALLENGE',
              targetClaimId: 'C1',
              flawType: 'tradeoff',
              argument: 'Single regional primary incurs multi-minute write outage during failover.',
            },
          ],
        },
        // Round 2: resolves CH3 immediately via REVISE; A has 0 live claims so no CHALLENGE is required
        {
          stanceSummary: 'Scope active-active CRDTs to telemetry while keeping debits single-writer.',
          operations: [
            {
              op: 'REVISE',
              targetClaimId: 'C2',
              triggerChallengeId: 'CH3',
              revisedStatement:
                'Use active-active CRDTs for telemetry counters and keep financial debits single-writer.',
              revisedAssumptions: ['Telemetry tolerates eventual consistency', 'Debits stay single-writer'],
            },
          ],
        },
      ],
    });

    const maxRounds = 2;
    const engine = new DeliberationEngine({
      question: 'Should we move writes to multi-region active-active?',
      preset: getPreset('arch-review'),
      providerA,
      providerB,
      maxRounds,
      settlementPhase: true,
      onEvent: (e) => events.push(e),
    });

    const trace = await engine.run();

    // Round 2 ends with openChallenges === 0 AND newChallengesInRound === 1,
    // so ALL_CHALLENGES_RESOLVED does not fire, MAX_ROUNDS_REACHED fires, and Settlement is skipped.
    expect(trace.convergence.reason).toBe('MAX_ROUNDS_REACHED');
    expect(trace.convergence.stoppedAtRound).toBe(maxRounds);
    expect(trace.rounds).toHaveLength(maxRounds);
    expect(trace.rounds.every((r) => !r.isSettlement)).toBe(true);
    expect(trace.rounds[1]!.newChallenges).toBe(1);
    expect(trace.rounds[1]!.openChallengesAtEnd).toBe(0);
    expect(trace.telemetry.roundsExecuted).toBe(maxRounds);
    expect(trace.telemetry.openChallenges).toBe(0);
    expect(trace.telemetry.gateRejections).toBe(0);
    expect(trace.verdictStatus).toBe('CONVERGED');
    expect(providerA.calls).toHaveLength(3);
    expect(providerB.calls).toHaveLength(3);

    const convergenceEvents = events.filter((e) => e.type === 'convergence_triggered');
    expect(convergenceEvents).toHaveLength(1);
    expect(convergenceEvents[0]).toMatchObject({
      type: 'convergence_triggered',
      round: maxRounds,
      reason: 'MAX_ROUNDS_REACHED',
    });
  });

  it('exhausts immediately with maxGateRetries=0, drops premature CONCEDE, keeps valid ASSERT, and reports exact gate_exhausted counts', async () => {
    const events: DeliberationEvent[] = [];

    const providerA = new MockProvider({
      structuredResponses: [
        // Phase 0
        {
          positionSummary: 'Keep billing inside the monolith.',
          claims: [
            {
              statement: 'Single monolith keeps deployments and rollbacks fast.',
              assumptions: ['Small engineering team'],
              evidence: ['3-minute CI deploy time'],
              confidence: 0.85,
            },
          ],
          keyAssumptions: ['Small team'],
        },
        // Round 1: raises CH1 against B's C2
        {
          stanceSummary: 'Challenge PCI isolation assumption.',
          operations: [
            {
              op: 'CHALLENGE',
              targetClaimId: 'C2',
              flawType: 'assumption',
              argument: 'Stripe Checkout already keeps raw card PANs outside the monolith runtime.',
            },
          ],
        },
      ],
    });

    const providerB = new MockProvider({
      structuredResponses: [
        // Phase 0
        {
          positionSummary: 'Extract a separate billing microservice.',
          claims: [
            {
              statement: 'A separate billing service shrinks PCI compliance scope.',
              assumptions: ['Monolith directly processes raw card PANs'],
              evidence: [],
              confidence: 0.75,
            },
          ],
          keyAssumptions: ['Monolith handles raw PANs'],
        },
        // Round 1 (single attempt, 0 retries): individually valid CONCEDE + ASSERT,
        // but 0 CHALLENGE in Round 1 triggers PREMATURE_AGREEMENT -> gate_exhausted drops CONCEDE and keeps ASSERT
        {
          stanceSummary: 'Conceding PCI premise while adding a new audit-isolation claim.',
          operations: [
            {
              op: 'CONCEDE',
              targetClaimId: 'C2',
              falsifierChallengeId: 'CH1',
              whatChanged: 'Stripe Checkout keeps raw card PANs out of the monolith runtime.',
            },
            {
              op: 'ASSERT',
              statement: 'Independent billing deploys prevent storefront releases from delaying invoice fixes.',
              assumptions: ['Storefront deploy freezes happen weekly'],
              evidence: ['Two Q3 invoice hotfixes blocked by storefront freeze'],
              confidence: 0.8,
            },
          ],
        },
      ],
    });

    const engine = new DeliberationEngine({
      question: 'Should we split billing out of the monolith?',
      preset: getPreset('arch-review'),
      providerA,
      providerB,
      maxRounds: 1,
      maxGateRetries: 0,
      onEvent: (e) => events.push(e),
    });

    const trace = await engine.run();

    // Draft + single Round 1 attempt (0 retries)
    expect(providerB.calls).toHaveLength(2);

    const exhaustedEvents = events.filter((e) => e.type === 'gate_exhausted');
    expect(exhaustedEvents).toEqual([
      {
        type: 'gate_exhausted',
        round: 1,
        agent: 'B',
        keptOperations: 1,
        droppedOperations: 1,
      },
    ]);

    expect(trace.telemetry.gateRejections).toBe(1);
    expect(trace.telemetry.blockedConcessions).toBe(1);
    expect(trace.telemetry.gateExhaustedTurns).toBe(1);

    const turnB = trace.rounds[0]!.turns[1]!;
    expect(turnB.gateExhausted).toBe(true);
    expect(turnB.attempts).toHaveLength(1);
    expect(turnB.attempts[0]!.gate.violations.some((v) => v.code === 'PREMATURE_AGREEMENT')).toBe(
      true,
    );
    expect(turnB.appliedOperations).toHaveLength(1);
    expect(turnB.appliedOperations[0]).toMatchObject({ op: 'ASSERT', claimId: 'C3' });

    // CONCEDE on C2 was dropped, while ASSERT C3 was committed and counted
    expect(trace.finalLedger.claims.find((c) => c.id === 'C2')?.status).toBe('active');
    expect(trace.finalLedger.claims.find((c) => c.id === 'C3')).toMatchObject({
      author: 'B',
      roundCreated: 1,
      status: 'active',
    });
    expect(trace.rounds[0]!.newAsserts).toBe(1);
  });

  it('toggles killed-claim prompt folding between Round 1 and Round 2 based on compactLedger', async () => {
    const marker = 'LONG_KILLED_MARKER';

    const runScenario = async (compactLedger: boolean) => {
      const providerA = new MockProvider({
        structuredResponses: [
          // Phase 0
          {
            positionSummary: 'Keep primary Postgres without extra cache.',
            claims: [
              {
                statement: 'Read replicas handle dashboard queries without cache invalidation bugs.',
                assumptions: ['Replica lag stays below 200ms'],
                evidence: ['Current replica lag p99 is 45ms'],
                confidence: 0.82,
              },
            ],
            keyAssumptions: ['Replica lag < 200ms'],
          },
          // Round 1: challenges C2 -> CH1
          {
            stanceSummary: 'Challenge cache invalidation assumption in C2.',
            operations: [
              {
                op: 'CHALLENGE',
                targetClaimId: 'C2',
                flawType: 'assumption',
                argument: 'Write-heavy billing endpoints invalidate cached rows faster than TTL reuse.',
              },
            ],
          },
          // Round 2: B has 0 live claims after conceding C2, so A revises C1 for CH2
          {
            stanceSummary: 'Revise C1 with read-your-writes routing for billing queries.',
            operations: [
              {
                op: 'REVISE',
                targetClaimId: 'C1',
                triggerChallengeId: 'CH2',
                revisedStatement:
                  'Read replicas handle analytics dashboards while billing reads route to primary.',
                revisedAssumptions: ['Replica lag < 200ms', 'Billing reads stay on primary'],
              },
            ],
          },
        ],
      });

      const providerB = new MockProvider({
        structuredResponses: [
          // Phase 0
          {
            positionSummary: 'Add Redis read-through cache in front of Postgres.',
            claims: [
              {
                statement: `Redis read-through cache removes all database load ${marker} across every API endpoint.`,
                assumptions: ['Read hit ratio exceeds 90% everywhere'],
                evidence: [],
                confidence: 0.78,
              },
            ],
            keyAssumptions: ['Read hit ratio > 90%'],
          },
          // Round 1: concedes C2 (killed!) and challenges C1 -> CH2
          {
            stanceSummary: 'Concede C2 and probe replica staleness on C1.',
            operations: [
              {
                op: 'CONCEDE',
                targetClaimId: 'C2',
                falsifierChallengeId: 'CH1',
                whatChanged: 'High write churn on billing endpoints falsifies universal cache reuse.',
              },
              {
                op: 'CHALLENGE',
                targetClaimId: 'C1',
                flawType: 'edge_case',
                argument: 'Replica lag breaks read-your-writes consistency right after invoice mutations.',
              },
            ],
          },
          // Round 2: challenges revised C1 -> CH3
          {
            stanceSummary: 'Probe primary connection saturation from billing reads.',
            operations: [
              {
                op: 'CHALLENGE',
                targetClaimId: 'C1',
                flawType: 'tradeoff',
                argument: 'Routing billing reads to primary increases primary CPU contention at month-end.',
              },
            ],
          },
        ],
      });

      const engine = new DeliberationEngine({
        question: 'Should we add Redis caching or use Postgres read replicas?',
        preset: getPreset('arch-review'),
        providerA,
        providerB,
        maxRounds: 2,
        compactLedger,
      });

      const trace = await engine.run();
      return { trace, providerA, providerB };
    };

    const compactRun = await runScenario(true);
    const fullRun = await runScenario(false);

    // Round 1 prompts (calls[1]) preserve full statement text even when compactLedger=true
    const compactR1A = compactRun.providerA.calls[1]!.messages.map((m) => m.content).join('\n');
    const compactR1B = compactRun.providerB.calls[1]!.messages.map((m) => m.content).join('\n');
    expect(compactR1A).toContain(marker);
    expect(compactR1B).toContain(marker);

    // Round 2 prompts (calls[2]): compactLedger=true folds killed C2 statement away
    const compactR2A = compactRun.providerA.calls[2]!.messages.map((m) => m.content).join('\n');
    const compactR2B = compactRun.providerB.calls[2]!.messages.map((m) => m.content).join('\n');
    expect(compactR2A).toContain('CONCEDED / KILLED CLAIMS');
    expect(compactR2A).toContain('C2 | Agent B (OPPONENT) | KILLED by CH1');
    expect(compactR2A).not.toContain(marker);
    expect(compactR2B).toContain('C2 | Agent B (YOU) | KILLED by CH1');
    expect(compactR2B).not.toContain(marker);

    // Round 2 prompts (calls[2]): compactLedger=false retains full killed C2 statement including marker
    const fullR2A = fullRun.providerA.calls[2]!.messages.map((m) => m.content).join('\n');
    const fullR2B = fullRun.providerB.calls[2]!.messages.map((m) => m.content).join('\n');
    expect(fullR2A).toContain('CONCEDED / KILLED CLAIMS');
    expect(fullR2A).toContain(marker);
    expect(fullR2B).toContain(marker);
  });

  it('isolates private contexts while injecting shared context and opposing positions across all prompts and trace config', async () => {
    const sharedContext = 'SHARED_ARCHITECTURE_CONSTRAINT_TOKEN';
    const privateContextA = 'PRIVATE_ALPHA_TELEMETRY_TOKEN';
    const privateContextB = 'PRIVATE_BETA_COST_MODEL_TOKEN';
    const positionA = 'Steelman adopting SQLite with Litestream replication';
    const positionB = 'Steelman staying on managed Postgres RDS';

    const providerA = new MockProvider({
      structuredResponses: [
        // Phase 0
        {
          positionSummary: 'Adopt SQLite with Litestream for single-node simplicity.',
          claims: [
            {
              statement: 'SQLite with Litestream removes managed database monthly spend.',
              assumptions: ['Single-writer throughput suffices'],
              evidence: ['Current peak write rate is 40 writes/s'],
              confidence: 0.8,
            },
          ],
          keyAssumptions: ['Single-writer suffices'],
        },
        // Round 1
        {
          stanceSummary: 'Challenge RDS idle cost overhead.',
          operations: [
            {
              op: 'CHALLENGE',
              targetClaimId: 'C2',
              flawType: 'tradeoff',
              argument: 'Multi-AZ RDS costs over $600/month even under low traffic.',
            },
          ],
        },
      ],
    });

    const providerB = new MockProvider({
      structuredResponses: [
        // Phase 0
        {
          positionSummary: 'Stay on managed Postgres RDS for concurrent writes and HA.',
          claims: [
            {
              statement: 'Managed Postgres RDS supports multi-instance concurrent writes.',
              assumptions: ['App scales horizontally across multiple API pods'],
              evidence: ['Production already runs 3 stateless API replicas'],
              confidence: 0.85,
            },
          ],
          keyAssumptions: ['Horizontal scaling across API pods'],
        },
        // Round 1
        {
          stanceSummary: 'Challenge SQLite single-node failover risk.',
          operations: [
            {
              op: 'CHALLENGE',
              targetClaimId: 'C1',
              flawType: 'edge_case',
              argument: 'Litestream restore from object storage causes downtime during host replacement.',
            },
          ],
        },
      ],
    });

    const engine = new DeliberationEngine({
      question: 'Should we move from managed Postgres RDS to SQLite + Litestream?',
      preset: getPreset('arch-review'),
      providerA,
      providerB,
      maxRounds: 1,
      sharedContext,
      privateContextA,
      privateContextB,
      positionA,
      positionB,
    });

    const trace = await engine.run();

    expect(providerA.calls).toHaveLength(2);
    expect(providerB.calls).toHaveLength(2);

    // Every prompt sent to Agent A (Phase 0 + Round 1) includes sharedContext, privateContextA,
    // and both opposing positions, and NEVER leaks privateContextB.
    for (const call of providerA.calls) {
      const combined = call.messages.map((m) => m.content).join('\n');
      expect(combined).toContain(sharedContext);
      expect(combined).toContain(privateContextA);
      expect(combined).toContain(positionA);
      expect(combined).toContain(`Opponent's assigned thesis to steelman/test against: ${positionB}`);
      expect(combined).not.toContain(privateContextB);
    }

    // Every prompt sent to Agent B (Phase 0 + Round 1) includes sharedContext, privateContextB,
    // and both opposing positions, and NEVER leaks privateContextA.
    for (const call of providerB.calls) {
      const combined = call.messages.map((m) => m.content).join('\n');
      expect(combined).toContain(sharedContext);
      expect(combined).toContain(privateContextB);
      expect(combined).toContain(positionB);
      expect(combined).toContain(`Opponent's assigned thesis to steelman/test against: ${positionA}`);
      expect(combined).not.toContain(privateContextA);
    }

    expect(trace.config.hasSharedContext).toBe(true);
    expect(trace.config.hasPrivateContextA).toBe(true);
    expect(trace.config.hasPrivateContextB).toBe(true);
    expect(trace.config.positions).toEqual({
      A: positionA,
      B: positionB,
    });
  });
});
