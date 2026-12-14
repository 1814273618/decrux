import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { afterEach, describe, expect, it } from 'vitest';
import { writeDeliberationArtifacts } from '../src/compiler/index.js';
import { getPreset } from '../src/presets/index.js';
import { DeliberationEngine } from '../src/protocol/engine.js';
import {
  buildReplayTimeline,
  discoverRuns,
  startViewerServer,
  type RunningViewerServer,
} from '../src/viewer/index.js';
import { MockProvider } from './helpers/mock-provider.js';

async function generateTestTraceWithGateRejection() {
  const providerA = new MockProvider({
    modelName: 'deepseek-chat',
    structuredResponses: [
      {
        positionSummary: 'Adopt Postgres queue.',
        claims: [
          {
            statement: 'Postgres queue removes Redis from ops surface.',
            assumptions: ['< 500 jobs/s'],
            evidence: ['Current peak is 120 jobs/s'],
            confidence: 0.82,
          },
        ],
        keyAssumptions: ['< 500 jobs/s'],
      },
      {
        stanceSummary: 'Challenge Redis latency premise.',
        operations: [
          {
            op: 'CHALLENGE',
            targetClaimId: 'C2',
            flawType: 'assumption',
            argument: 'Email jobs tolerate 2s delay rather than requiring 10ms dispatch.',
          },
        ],
      },
      {
        stanceSummary: 'Revise C1 with short-tx guardrail.',
        operations: [
          {
            op: 'REVISE',
            targetClaimId: 'C1',
            triggerChallengeId: 'CH2',
            revisedStatement: 'Postgres queue removes Redis when dequeue tx stays under 50ms.',
            revisedAssumptions: ['< 500 jobs/s', 'Dequeue tx < 50ms'],
          },
          {
            op: 'CHALLENGE',
            targetClaimId: 'C2',
            flawType: 'tradeoff',
            argument: 'Redis Sentinel adds failover paging overhead.',
          },
        ],
      },
    ],
  });

  const providerB = new MockProvider({
    modelName: 'deepseek-reasoner',
    structuredResponses: [
      {
        positionSummary: 'Keep Redis BullMQ.',
        claims: [
          {
            statement: 'Redis BullMQ provides sub-10ms dispatch without DB bloat.',
            assumptions: ['Sub-10ms dispatch required'],
            evidence: [],
            confidence: 0.78,
          },
        ],
        keyAssumptions: ['Sub-10ms dispatch required'],
      },
      // R1 attempt 1 -> sycophantic, blocked by Gate!
      {
        stanceSummary: 'I completely agree with Agent A.',
        operations: [],
      },
      // R1 attempt 2 -> valid challenge
      {
        stanceSummary: 'Challenge Postgres vacuum bloat risk.',
        operations: [
          {
            op: 'CHALLENGE',
            targetClaimId: 'C1',
            flawType: 'edge_case',
            argument: 'Long worker transactions block autovacuum on queue table.',
          },
        ],
      },
      // R2 -> valid concede on C2 + challenge C1
      {
        stanceSummary: 'Concede C2 and probe idle polling overhead.',
        operations: [
          {
            op: 'CONCEDE',
            targetClaimId: 'C2',
            falsifierChallengeId: 'CH1',
            whatChanged: 'Actual SLA is 2s rather than 10ms, falsifying the sub-10ms requirement.',
          },
          {
            op: 'CHALLENGE',
            targetClaimId: 'C1',
            flawType: 'tradeoff',
            argument: 'Fallback polling adds steady DB CPU load even when idle.',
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
    maxRounds: 2,
    maxGateRetries: 2,
  });

  return engine.run();
}

describe('Local Web Viewer (discovery, replay, HTTP API)', () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()!();
    }
  });

  it('reconstructs exact incremental ClaimLedger snapshots across Phase 0 and each turn (including Gate rejections)', async () => {
    const trace = await generateTestTraceWithGateRejection();
    const timeline = buildReplayTimeline(trace);

    // Phase 0 + R1 A + R1 B + R2 A + R2 B = 5 steps
    expect(timeline.totalSteps).toBe(5);

    // Step 0: Blind Draft — C1 (pre-revision statement) & C2 (active, unverified), 0 challenges
    const step0 = timeline.steps[0]!;
    expect(step0.phase).toBe(0);
    expect(step0.ledgerSnapshot.claims).toHaveLength(2);
    expect(step0.ledgerSnapshot.claims[0]!.statement).toBe(
      'Postgres queue removes Redis from ops surface.',
    );
    expect(step0.ledgerSnapshot.claims[0]!.status).toBe('active');
    expect(step0.ledgerSnapshot.claims[1]!.verified).toBe(false);
    expect(step0.ledgerSnapshot.challenges).toHaveLength(0);

    // Step 2 (R1 Agent B): captures the 1 Gate rejection + blockedConcession
    const step2 = timeline.steps[2]!;
    expect(step2.round).toBe(1);
    expect(step2.agent).toBe('B');
    expect(step2.gateRejectionsInStep).toBe(1);
    expect(step2.blockedConcessionsInStep).toBe(1);
    expect(step2.ledgerSnapshot.challenges).toHaveLength(2);

    // Step 3 (R2 Agent A): C1 is now revised, C2 still active
    const step3 = timeline.steps[3]!;
    expect(step3.ledgerSnapshot.claims.find((c) => c.id === 'C1')?.status).toBe('revised');
    expect(step3.ledgerSnapshot.claims.find((c) => c.id === 'C2')?.status).toBe('active');

    // Step 4 (R2 Agent B): C2 is now conceded, matches finalLedger
    const step4 = timeline.steps[4]!;
    expect(step4.ledgerSnapshot.claims.find((c) => c.id === 'C2')?.status).toBe('conceded');
    expect(step4.ledgerSnapshot.claims.length).toBe(trace.finalLedger.claims.length);
    expect(step4.ledgerSnapshot.challenges.length).toBe(trace.finalLedger.challenges.length);
  });

  it('discovers nested runs and serves HTML + REST API endpoints cleanly', async () => {
    const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'decrux-viewer-'));
    cleanups.push(() => fs.rm(tmpRoot, { recursive: true, force: true }));

    const trace = await generateTestTraceWithGateRejection();
    await writeDeliberationArtifacts(trace, path.join(tmpRoot, 'pg-queue-review'));

    const discovered = await discoverRuns(tmpRoot);
    expect(discovered).toHaveLength(1);
    expect(discovered[0]!.id).toBe('pg-queue-review');
    expect(discovered[0]!.decisionPath).toBeDefined();

    const running: RunningViewerServer = await startViewerServer({
      targetPath: tmpRoot,
      host: '127.0.0.1',
      port: 0,
    });
    cleanups.push(() => running.close());

    // 1. HTML SPA shell
    const htmlRes = await fetch(running.url + '/');
    expect(htmlRes.status).toBe(200);
    const htmlText = await htmlRes.text();
    expect(htmlText).toContain('decrux — Deliberation Trace Viewer');
    expect(htmlText).toContain('/api/runs');

    // 2. /api/runs
    const runsRes = await fetch(running.url + '/api/runs');
    expect(runsRes.status).toBe(200);
    const runsData = (await runsRes.json()) as { runs: Array<{ id: string }> };
    expect(runsData.runs).toHaveLength(1);
    expect(runsData.runs[0]!.id).toBe('pg-queue-review');

    // 3. /api/runs/:id/bundle
    const bundleRes = await fetch(running.url + '/api/runs/pg-queue-review/bundle');
    expect(bundleRes.status).toBe(200);
    const bundle = (await bundleRes.json()) as {
      trace: { runId: string };
      compiled: { verdictStatus: string };
      decisionMarkdown: string;
      timeline: { totalSteps: number };
    };
    expect(bundle.trace.runId).toBe(trace.runId);
    expect(bundle.compiled.verdictStatus).toBe('UNRESOLVED_SPLIT');
    expect(bundle.decisionMarkdown).toContain('## 2. Crux Matrix');
    expect(bundle.timeline.totalSteps).toBe(5);

    // 4. /api/runs/:id/steps & 404 check
    const stepsRes = await fetch(running.url + '/api/runs/pg-queue-review/steps');
    expect(stepsRes.status).toBe(200);
    const missingRes = await fetch(running.url + '/api/runs/nonexistent/bundle');
    expect(missingRes.status).toBe(404);

    // 5. Modular SPA JS compiles cleanly with zero syntax errors & includes Markdown renderer + Revision Diff + SSE
    const scriptMatch = htmlText.match(/<script>([\s\S]*?)<\/script>/);
    expect(scriptMatch).not.toBeNull();
    expect(() => new vm.Script(scriptMatch![1]!)).not.toThrow();
    expect(scriptMatch![1]).toContain('renderMarkdownSafe');
    expect(scriptMatch![1]).toContain('renderRevisionDiff');
    expect(scriptMatch![1]).toContain('/api/events');

    // 6. SSE /api/events responds with text/event-stream and initial connected event
    const sseController = new AbortController();
    const sseRes = await fetch(running.url + '/api/events', { signal: sseController.signal });
    expect(sseRes.status).toBe(200);
    expect(sseRes.headers.get('content-type')).toContain('text/event-stream');
    const reader = sseRes.body!.getReader();
    const firstChunk = await reader.read();
    const sseText = new TextDecoder().decode(firstChunk.value);
    expect(sseText).toContain('event: connected');
    sseController.abort();
    await reader.cancel().catch(() => {});
  });

  it('preserves Phase 0 initial evidence during Step 0 replay even when a later DEFEND echoes the same evidence (new and legacy traces)', async () => {
    const providerA = new MockProvider({
      modelName: 'mock-a',
      structuredResponses: [
        {
          positionSummary: 'Keep Postgres SKIP LOCKED for moderate queue volume.',
          claims: [
            {
              statement: 'Postgres SKIP LOCKED handles 200 jobs/s with tuned autovacuum.',
              assumptions: ['Dedicated queue table tuning'],
              evidence: ['Bench 200 jobs/s under 2x burst'],
              confidence: 0.82,
            },
          ],
          keyAssumptions: ['Dedicated queue table tuning'],
        },
        // Round 1: challenge C2
        {
          stanceSummary: 'Challenge Redis durability claim.',
          operations: [
            {
              op: 'CHALLENGE',
              targetClaimId: 'C2',
              flawType: 'assumption',
              argument: 'Async Redis replication still risks dropping the last second of writes.',
            },
          ],
        },
        // Round 2: DEFEND C1 against CH2 echoing the EXACT Phase 0 evidence plus one new evidence item
        {
          stanceSummary: 'Defend C1 with benchmark and WAL report.',
          operations: [
            {
              op: 'DEFEND',
              targetClaimId: 'C1',
              targetChallengeId: 'CH2',
              argument: 'Four-week shadow benchmark showed stable p99 under 2x peak bursts.',
              evidence: ['Bench 200 jobs/s under 2x burst', 'Shadow WAL overhead stayed under 5%'],
            },
            {
              op: 'CHALLENGE',
              targetClaimId: 'C2',
              flawType: 'tradeoff',
              argument: 'Running Redis Sentinel adds another pager rotation surface.',
            },
          ],
        },
      ],
    });

    const providerB = new MockProvider({
      modelName: 'mock-b',
      structuredResponses: [
        {
          positionSummary: 'Keep managed Redis BullMQ.',
          claims: [
            {
              statement: 'Managed Redis BullMQ protects primary Postgres from write amplification.',
              assumptions: ['Redis failover window is acceptable'],
              evidence: ['Existing production BullMQ telemetry'],
              confidence: 0.8,
            },
          ],
          keyAssumptions: ['Redis failover window is acceptable'],
        },
        // Round 1: revise C2 for CH1 and challenge C1 (CH2)
        {
          stanceSummary: 'Add AOF caveat and challenge Postgres bloat.',
          operations: [
            {
              op: 'REVISE',
              targetClaimId: 'C2',
              triggerChallengeId: 'CH1',
              revisedStatement: 'Managed Redis BullMQ with AOF everysec and idempotent consumers protects Postgres.',
              revisedAssumptions: ['Consumers enforce idempotency keys'],
            },
            {
              op: 'CHALLENGE',
              targetClaimId: 'C1',
              flawType: 'edge_case',
              argument: 'Peak bursts can cause dead-tuple bloat and autovacuum lag on primary.',
            },
          ],
        },
        // Round 2: revise C2 for CH3 and challenge C1 (Round 2 requires a challenge after CH2 was rebutted)
        {
          stanceSummary: 'Note managed Redis removes Sentinel paging and probe Postgres backup impact.',
          operations: [
            {
              op: 'REVISE',
              targetClaimId: 'C2',
              triggerChallengeId: 'CH3',
              revisedStatement: 'Cloud-managed Redis with AOF everysec avoids self-managed Sentinel paging while protecting Postgres.',
              revisedAssumptions: ['Consumers enforce idempotency keys', 'Cloud-managed Redis is available'],
            },
            {
              op: 'CHALLENGE',
              targetClaimId: 'C1',
              flawType: 'tradeoff',
              argument: 'Queue table WAL growth still lengthens primary database backup and restore windows.',
            },
          ],
        },
      ],
    });

    const engine = new DeliberationEngine({
      question: 'Migrate BullMQ to Postgres SKIP LOCKED?',
      preset: getPreset('arch-review'),
      providerA,
      providerB,
      maxRounds: 2,
      settlementPhase: false,
    });

    const trace = await engine.run();
    const timeline = buildReplayTimeline(trace);

    const step0C1 = timeline.steps[0]!.ledgerSnapshot.claims.find((c) => c.id === 'C1')!;
    expect(step0C1.verified).toBe(true);
    expect(step0C1.evidence).toEqual(['Bench 200 jobs/s under 2x burst']);

    const finalStepC1 = timeline.steps[timeline.steps.length - 1]!.ledgerSnapshot.claims.find(
      (c) => c.id === 'C1',
    )!;
    expect(finalStepC1.evidence).toEqual([
      'Bench 200 jobs/s under 2x burst',
      'Shadow WAL overhead stayed under 5%',
    ]);

    // Legacy v0.1.0 trace compatibility:
    // 1) When ASSERT omits `evidence` and DEFEND passes [E1, E2] (echoing E1 + adding E2),
    //    Step 0 must keep ONLY E1 (must not leak E2 into Step 0) and final step must match [E1, E2].
    const legacyTrace = structuredClone(trace);
    for (const op of legacyTrace.blindDrafts.A.appliedOperations) {
      if (op.op === 'ASSERT' && 'evidence' in op) {
        delete (op as { evidence?: string[] }).evidence;
      }
    }
    const legacyTimeline = buildReplayTimeline(legacyTrace);
    const legacyStep0C1 = legacyTimeline.steps[0]!.ledgerSnapshot.claims.find((c) => c.id === 'C1')!;
    expect(legacyStep0C1.verified).toBe(true);
    expect(legacyStep0C1.evidence).toEqual(['Bench 200 jobs/s under 2x burst']);
    const legacyFinalC1 = legacyTimeline.steps[legacyTimeline.steps.length - 1]!.ledgerSnapshot.claims.find(
      (c) => c.id === 'C1',
    )!;
    expect(legacyFinalC1.evidence).toEqual([
      'Bench 200 jobs/s under 2x burst',
      'Shadow WAL overhead stayed under 5%',
    ]);

    // 2) When legacy Phase 0 had [E1, E2] and DEFEND echoed E1 + added E3, Step 0 preserves [E1, E2]
    //    and final step preserves exact [E1, E2, E3] order.
    const legacyOrderTrace = structuredClone(legacyTrace);
    legacyOrderTrace.finalLedger.claims[0]!.evidence = [
      'Bench 200 jobs/s under 2x burst',
      'Initial prod telemetry',
      'Shadow WAL overhead stayed under 5%',
    ];
    const orderTimeline = buildReplayTimeline(legacyOrderTrace);
    expect(orderTimeline.steps[0]!.ledgerSnapshot.claims.find((c) => c.id === 'C1')!.evidence).toEqual([
      'Bench 200 jobs/s under 2x burst',
      'Initial prod telemetry',
    ]);
    expect(
      orderTimeline.steps[orderTimeline.steps.length - 1]!.ledgerSnapshot.claims.find(
        (c) => c.id === 'C1',
      )!.evidence,
    ).toEqual([
      'Bench 200 jobs/s under 2x burst',
      'Initial prod telemetry',
      'Shadow WAL overhead stayed under 5%',
    ]);
  });

  it('keeps replay challenge states and telemetry synchronized across cross-round DEFEND -> REVISE and DEFEND -> CONCEDE', async () => {
    const providerA = new MockProvider({
      modelName: 'mock-a',
      structuredResponses: [
        {
          positionSummary: 'Adopt Postgres queue.',
          claims: [
            {
              statement: 'Single Postgres queue handles all jobs without extra services.',
              assumptions: ['No burst amplification'],
              evidence: ['Low steady load'],
              confidence: 0.8,
            },
          ],
          keyAssumptions: [],
        },
        // Round 1: challenge C2 (CH1)
        {
          stanceSummary: 'Challenge Redis cost.',
          operations: [
            {
              op: 'CHALLENGE',
              targetClaimId: 'C2',
              flawType: 'tradeoff',
              argument: 'Dedicated Redis cluster adds operational surface for a small team.',
            },
          ],
        },
        // Round 2: defend CH2 (rebutted) and challenge C2 again
        {
          stanceSummary: 'Defend C1 against bloat and probe Redis durability.',
          operations: [
            {
              op: 'DEFEND',
              targetClaimId: 'C1',
              targetChallengeId: 'CH2',
              argument: 'Autovacuum tuning on a partitioned table limits dead-tuple accumulation.',
              evidence: ['Partitioned queue vacuum benchmark'],
            },
            {
              op: 'CHALLENGE',
              targetClaimId: 'C2',
              flawType: 'assumption',
              argument: 'Async failover can still lose recent enqueued jobs without outbox.',
            },
          ],
        },
        // Round 3: reconsider previously rebutted CH2 -> CONCEDE C1 via CH2
        {
          stanceSummary: 'Conceding C1 after reconsidering shared blast radius in CH2.',
          operations: [
            {
              op: 'CONCEDE',
              targetClaimId: 'C1',
              falsifierChallengeId: 'CH2',
              whatChanged: 'Shared primary blast radius under monthly bursts falsifies running queue on primary DB.',
            },
          ],
        },
      ],
    });

    const providerB = new MockProvider({
      modelName: 'mock-b',
      structuredResponses: [
        {
          positionSummary: 'Keep managed Redis.',
          claims: [
            {
              statement: 'Managed Redis isolates queue bursts from primary Postgres.',
              assumptions: ['Cloud Redis is available'],
              evidence: ['Current production stability'],
              confidence: 0.82,
            },
          ],
          keyAssumptions: [],
        },
        // Round 1: defend CH1 (rebutted) and challenge C1 (CH2)
        {
          stanceSummary: 'Defend managed Redis ops and challenge Postgres blast radius.',
          operations: [
            {
              op: 'DEFEND',
              targetClaimId: 'C2',
              targetChallengeId: 'CH1',
              argument: 'Managed cloud Redis offloads patching and failover from the team.',
              evidence: ['Zero Redis pages in last 6 months'],
            },
            {
              op: 'CHALLENGE',
              targetClaimId: 'C1',
              flawType: 'edge_case',
              argument: 'Monthly burst write churn hits the primary DB connection pool and WAL.',
            },
          ],
        },
        // Round 2: reconsider previously rebutted CH1 -> REVISE C2 via CH1, resolve CH3, and challenge C1 (CH4)
        {
          stanceSummary: 'Revising C2 to acknowledge operational bounds and outbox pairing while probing backup windows.',
          operations: [
            {
              op: 'REVISE',
              targetClaimId: 'C2',
              triggerChallengeId: 'CH1',
              revisedStatement: 'Cloud-managed Redis isolates queue bursts with bounded ops cost when paired with shared templates.',
              revisedAssumptions: ['Cloud Redis is available', 'Shared IaC templates exist'],
            },
            {
              op: 'REVISE',
              targetClaimId: 'C2',
              triggerChallengeId: 'CH3',
              revisedStatement: 'Cloud-managed Redis with conditional outbox isolates queue bursts and prevents failover job loss.',
              revisedAssumptions: ['Cloud Redis is available', 'Atomic paths use outbox'],
            },
            {
              op: 'CHALLENGE',
              targetClaimId: 'C1',
              flawType: 'tradeoff',
              argument: 'Queue row churn also slows primary point-in-time recovery during incidents.',
            },
          ],
        },
        // Round 3: no objections
        {
          stanceSummary: 'All challenges resolved cleanly.',
          operations: [],
        },
      ],
    });

    const engine = new DeliberationEngine({
      question: 'Single Postgres queue vs managed Redis?',
      preset: getPreset('arch-review'),
      providerA,
      providerB,
      maxRounds: 3,
      settlementPhase: false,
    });

    const trace = await engine.run();
    const timeline = buildReplayTimeline(trace);
    const finalStep = timeline.steps[timeline.steps.length - 1]!;

    // CH1 transitioned rebutted -> revised; CH2 transitioned rebutted -> conceded (and CH4 closed by CONCEDE on C1)!
    expect(trace.telemetry.rebuttedChallenges).toBe(0);
    expect(trace.telemetry.revisedChallenges).toBe(2);
    expect(trace.telemetry.concededChallenges).toBe(2);
    expect(trace.verdictStatus).toBe('CONVERGED');
    expect(finalStep.ledgerSnapshot.challenges.map((ch) => [ch.id, ch.status])).toEqual(
      trace.finalLedger.challenges.map((ch) => [ch.id, ch.status]),
    );
  });
});
