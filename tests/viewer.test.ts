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
});
