import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  analyzeDeliberation,
  compileDecisionMarkdown,
  writeDeliberationArtifacts,
} from '../src/compiler/index.js';
import { PACKAGE_VERSION } from '../src/index.js';
import { loadProviderConfigs } from '../src/config/env.js';
import type { DeliberationTrace } from '../src/protocol/schema.js';

// Config resolution below supplies its own environment, not the developer's .env.
vi.mock('dotenv', () => ({ default: { config: () => ({ parsed: {} }) } }));

function makeSampleTrace(mode: 'converged' | 'split'): DeliberationTrace {
  const isConverged = mode === 'converged';
  return {
    schemaVersion: '0.1.0',
    runId: 'test-run-001',
    timestamp: '2026-12-09T04:00:00.000Z',
    question: 'Should we migrate job queues from Redis BullMQ to Postgres?',
    preset: 'arch-review',
    models: {
      agentA: 'deepseek-chat',
      agentB: 'deepseek-reasoner',
    },
    config: {
      maxRounds: 4,
      maxGateRetries: 2,
      hasSharedContext: true,
      hasPrivateContextA: false,
      hasPrivateContextB: false,
    },
    blindDrafts: {
      A: {
        agent: 'A',
        positionSummary: 'Migrate to Postgres SKIP LOCKED to remove Redis operational burden.',
        keyAssumptions: ['Throughput < 500 jobs/s'],
        appliedOperations: [],
        usage: { promptTokens: 200, completionTokens: 150, totalTokens: 350 },
        latencyMs: 800,
        formatRetries: 0,
      },
      B: {
        agent: 'B',
        positionSummary: 'Keep Redis BullMQ to protect Postgres from vacuum bloat.',
        keyAssumptions: ['High job churn'],
        appliedOperations: [],
        usage: { promptTokens: 210, completionTokens: 170, totalTokens: 380 },
        latencyMs: 950,
        formatRetries: 0,
      },
    },
    rounds: [],
    convergence: {
      reason: isConverged ? 'ALL_CHALLENGES_RESOLVED' : 'STAGNATION',
      stoppedAtRound: isConverged ? 3 : 4,
      summary: isConverged
        ? 'All challenges explicitly addressed with 0 new disputes in Round 3.'
        : 'Information entropy exhausted after 2 stagnant rounds.',
    },
    verdictStatus: isConverged ? 'CONVERGED' : 'UNRESOLVED_SPLIT',
    finalLedger: {
      claims: [
        {
          id: 'C1',
          author: 'A',
          roundCreated: 0,
          statement:
            'Postgres SKIP LOCKED handles <500 jobs/s cleanly when dequeue transactions are kept short.',
          assumptions: ['Throughput < 500 jobs/s', 'Dequeue tx < 50ms'],
          evidence: ['Production metrics show 120 jobs/s peak'],
          confidence: 0.85,
          verified: true,
          tags: [],
          status: 'revised',
          revisions: [
            {
              round: 2,
              triggerChallengeId: 'CH1',
              previousStatement: 'Postgres SKIP LOCKED handles all queues easily.',
              previousAssumptions: ['Throughput < 500 jobs/s'],
              revisedStatement:
                'Postgres SKIP LOCKED handles <500 jobs/s cleanly when dequeue transactions are kept short.',
              revisedAssumptions: ['Throughput < 500 jobs/s', 'Dequeue tx < 50ms'],
            },
          ],
        },
        {
          id: 'C2',
          author: 'B',
          roundCreated: 0,
          statement: 'Sub-10ms dispatch latency requires in-memory Redis BullMQ.',
          assumptions: ['Workloads need <10ms dispatch'],
          evidence: [],
          confidence: 0.8,
          verified: false,
          tags: ['UNVERIFIED'],
          status: isConverged ? 'conceded' : 'active',
          revisions: [],
          ...(isConverged
            ? {
                concession: {
                  round: 2,
                  falsifierChallengeId: 'CH2',
                  whatChanged:
                    'Email and webhook jobs have a 2-second SLA, falsifying the <10ms dispatch assumption.',
                },
              }
            : {}),
        },
      ],
      challenges: [
        {
          id: 'CH1',
          author: 'B',
          roundCreated: 1,
          targetClaimId: 'C1',
          flawType: 'edge_case',
          argument: 'Long-running transactions hold locks and block autovacuum.',
          status: isConverged ? 'revised' : 'rebutted',
          resolution: {
            round: 2,
            byAgent: 'A',
            action: isConverged ? 'REVISE' : 'DEFEND',
            detail: isConverged
              ? 'Narrowed claim to require dequeue tx < 50ms.'
              : 'Workers commit dequeue immediately before execution.',
          },
        },
        {
          id: 'CH2',
          author: 'A',
          roundCreated: 1,
          targetClaimId: 'C2',
          flawType: 'assumption',
          argument: 'Actual SLA is 2 seconds, not 10ms.',
          status: isConverged ? 'conceded' : 'open',
          ...(isConverged
            ? {
                resolution: {
                  round: 2,
                  byAgent: 'B',
                  action: 'CONCEDE',
                  detail: 'Email and webhook jobs have a 2-second SLA.',
                },
              }
            : {}),
        },
      ],
    },
    telemetry: {
      roundsExecuted: isConverged ? 3 : 4,
      maxRounds: 4,
      totalClaims: 2,
      activeClaims: isConverged ? 0 : 1,
      revisedClaims: 1,
      concededClaims: isConverged ? 1 : 0,
      unverifiedClaims: isConverged ? 0 : 1,
      totalChallenges: 2,
      openChallenges: isConverged ? 0 : 1,
      concededChallenges: isConverged ? 1 : 0,
      revisedChallenges: isConverged ? 1 : 0,
      rebuttedChallenges: isConverged ? 0 : 1,
      gateRejections: 2,
      blockedConcessions: 1,
      gateExhaustedTurns: 0,
      formatRetries: 1,
      durationMs: 4250,
      tokenUsage: {
        agentA: { promptTokens: 1000, completionTokens: 500, totalTokens: 1500 },
        agentB: { promptTokens: 1100, completionTokens: 600, totalTokens: 1700 },
        total: { promptTokens: 2100, completionTokens: 1100, totalTokens: 3200 },
      },
    },
  };
}

function cloneTrace(trace: DeliberationTrace): DeliberationTrace {
  return JSON.parse(JSON.stringify(trace)) as DeliberationTrace;
}

describe('Artifact Compiler', () => {
  it('compiles a CONVERGED decision.md with all 6 required sections and writes artifacts to disk', async () => {
    const trace = makeSampleTrace('converged');
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'decrux-test-'));

    try {
      const written = await writeDeliberationArtifacts(trace, tmpDir);
      expect(written.compiled.verdictStatus).toBe('CONVERGED');
      expect(written.compiled.killedClaims).toHaveLength(1);
      expect(written.compiled.survivedClaims).toHaveLength(1);

      const md = await fs.readFile(written.decisionPath, 'utf8');
      expect(md).toContain(`> Generated by **decrux** v${PACKAGE_VERSION} (trace schema v0.1.0)`);
      expect(md).toContain('## 1. Verdict & Status');
      expect(md).toContain('`CONVERGED`');
      expect(md).toContain('## 2. Crux Matrix');
      expect(md).toContain('## 3. Survived Claims');
      expect(md).toContain('## 4. Killed Ideas & Why');
      expect(md).toContain('falsifying the <10ms dispatch assumption');
      expect(md).toContain('## 5. Open Risks & Next Steps');
      expect(md).toContain('## 6. Deliberation Telemetry');
      expect(md).toContain('Blocked Premature / Unsubstantiated Concessions');
      expect(md).toContain('| **1** |');

      const traceOnDisk = JSON.parse(await fs.readFile(written.tracePath, 'utf8')) as DeliberationTrace;
      expect(traceOnDisk.runId).toBe('test-run-001');
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('compiles UNRESOLVED_SPLIT explicitly with disputed Crux Matrix entries and [UNVERIFIED] risk warnings', () => {
    const trace = makeSampleTrace('split');
    const analysis = analyzeDeliberation(trace);
    const { markdown } = compileDecisionMarkdown(trace, analysis);

    expect(analysis.verdictStatus).toBe('UNRESOLVED_SPLIT');
    expect(analysis.cruxMatrix.length).toBeGreaterThanOrEqual(2);
    expect(markdown).toContain('`UNRESOLVED_SPLIT`');
    expect(markdown).toContain('CRUX-1');
    expect(markdown).toContain('UNVERIFIED');
    expect(markdown).toContain('Do not treat this as consensus');
  });

  it('keeps English decisive experiment text unchanged for existing compiler output', () => {
    const analysis = analyzeDeliberation(makeSampleTrace('split'));

    expect(analysis.cruxMatrix[0]?.decisiveExperiment).toBe(
      'Collect empirical production/workload data to confirm or falsify the core premise of C2. Validate assumption: "Workloads need <10ms dispatch".',
    );
    expect(analysis.cruxMatrix[1]?.decisiveExperiment).toBe(
      'Write a targeted fault-injection / boundary test reproducing the scenario in CH1 and measure failure behavior. Validate assumption: "Throughput < 500 jobs/s".',
    );
  });

  it('selects Chinese decisive experiments for Chinese questions with English technical terms and preserves evidence/IDs', () => {
    const trace = cloneTrace(makeSampleTrace('split'));
    trace.question = '是否应该用 Postgres SKIP LOCKED 替换 Redis BullMQ？';

    const analysis = analyzeDeliberation(trace);

    expect(analysis.cruxMatrix[0]).toMatchObject({
      cruxId: 'CRUX-1',
      claimId: 'C2',
      flawType: 'assumption',
      status: 'open_dispute',
      relatedChallengeIds: ['CH2'],
    });
    expect(analysis.cruxMatrix[0]?.decisiveExperiment).toBe(
      '收集生产/工作负载的实证数据，确认或证伪 C2 的核心前提。验证假设：“Workloads need <10ms dispatch”。',
    );
    expect(analysis.cruxMatrix[1]).toMatchObject({
      cruxId: 'CRUX-2',
      claimId: 'C1',
      flawType: 'edge_case',
      status: 'rebutted_dispute',
      relatedChallengeIds: ['CH1'],
    });
    expect(analysis.cruxMatrix[1]?.decisiveExperiment).toBe(
      '编写定向故障注入/边界测试，复现 CH1 中的场景并测量失败行为。验证假设：“Throughput < 500 jobs/s”。',
    );
    expect(analysis.survivedClaims[0]?.statement).toBe(
      'Postgres SKIP LOCKED handles <500 jobs/s cleanly when dequeue transactions are kept short.',
    );
    expect(analysis.openRisks.join('\n')).toContain(
      'Actual SLA is 2 seconds, not 10ms.',
    );
    expect(analysis.verdictSummary).toContain('UNRESOLVED_SPLIT');
    expect(analysis.verdictSummary).toContain('请勿视为共识');
    expect(analysis.openRisks.join('\n')).toContain('未回应质疑 CH2');
    expect(analysis.openRisks.join('\n')).toContain('仍标记为 [UNVERIFIED]');
    expect(analysis.nextSteps.join('\n')).toContain('通过 `--context` 传入并跑一轮定向 decrux 复议');
  });

  it('uses the same Chinese Crux checklist wording in nextSteps for fallback unverified assumptions', () => {
    const trace = cloneTrace(makeSampleTrace('converged'));
    trace.question = '是否迁移到 Postgres SKIP LOCKED 队列？';
    trace.finalLedger.claims[0]!.verified = false;
    trace.finalLedger.claims[0]!.tags = ['UNVERIFIED'];
    trace.finalLedger.challenges = [];

    const analysis = analyzeDeliberation(trace);

    expect(analysis.cruxMatrix[0]).toMatchObject({
      cruxId: 'CRUX-1',
      claimId: 'C1',
      flawType: 'unverified_assumption',
      status: 'key_assumption',
      relatedChallengeIds: [],
    });
    expect(analysis.cruxMatrix[0]?.decisiveExperiment).toBe(
      '收集具体证据或运行限时 spike，替换 C1 的 [UNVERIFIED] 状态。验证假设：“Throughput < 500 jobs/s”。',
    );
    expect(analysis.nextSteps[0]).toBe(
      `[CRUX-1 / C1] ${analysis.cruxMatrix[0]?.decisiveExperiment}`,
    );
    const { markdown } = compileDecisionMarkdown(trace, analysis);
    expect(markdown.match(/^## \d+\. .+$/gm)).toEqual([
      '## 1. Verdict & Status',
      '## 2. Crux Matrix',
      '## 3. Survived Claims',
      '## 4. Killed Ideas & Why',
      '## 5. Open Risks & Next Steps',
      '## 6. Deliberation Telemetry',
    ]);
  });

  it('renders Chinese flawType experiment prompts without changing flaw labels', () => {
    const trace = cloneTrace(makeSampleTrace('split'));
    trace.question = '我们是否要上线 TypeScript RAG 方案？';
    trace.finalLedger.claims = [
      {
        id: 'C3',
        author: 'A',
        roundCreated: 0,
        statement: 'RAG reranking can improve answer quality without adding too much latency.',
        assumptions: ['p95 latency budget is 800ms'],
        evidence: [],
        confidence: 0.7,
        verified: false,
        tags: ['UNVERIFIED'],
        status: 'active',
        revisions: [],
      },
      {
        id: 'C4',
        author: 'B',
        roundCreated: 0,
        statement: 'Keeping the existing FAQ bot avoids product and support tradeoffs.',
        assumptions: ['Support load stays flat'],
        evidence: [],
        confidence: 0.65,
        verified: true,
        tags: [],
        status: 'active',
        revisions: [],
      },
      {
        id: 'C5',
        author: 'A',
        roundCreated: 0,
        statement: 'Switching to a managed vector database reduces operational toil.',
        assumptions: ['Monthly query volume stays predictable'],
        evidence: [],
        confidence: 0.6,
        verified: true,
        tags: [],
        status: 'active',
        revisions: [],
      },
    ];
    trace.finalLedger.challenges = [
      { id: 'CH3', author: 'B', roundCreated: 1, targetClaimId: 'C3', flawType: 'factual', argument: 'Offline eval may not match real user tickets.', status: 'open' },
      { id: 'CH4', author: 'A', roundCreated: 1, targetClaimId: 'C4', flawType: 'logical', argument: 'Flat load does not imply users get correct answers.', status: 'open' },
      { id: 'CH5', author: 'B', roundCreated: 1, targetClaimId: 'C5', flawType: 'tradeoff', argument: 'Lower toil may increase vendor lock-in and query cost.', status: 'open' },
    ];

    const analysis = analyzeDeliberation(trace);
    const rendered = analysis.cruxMatrix.map((crux) => [crux.flawType, crux.decisiveExperiment]);

    expect(rendered).toEqual([
      ['factual', '运行可复现基准测试，或检查一手来源/遥测数据，验证 C3 背后的事实主张。验证假设：“p95 latency budget is 800ms”。'],
      ['logical', '追踪 C4 与 CH4 的端到端因果/状态机不变量，解决逻辑矛盾。验证假设：“Support load stays flat”。'],
      ['tradeoff', '量化 SLA、成本和团队交付速度阈值，判断 C5 相对替代方案何时成立或失效。验证假设：“Monthly query volume stays predictable”。'],
    ]);
  });

  it('resolves independent per-agent provider configs with role overrides', () => {
    const configs = loadProviderConfigs(
      {},
      {
        DECRUX_BASE_URL: 'https://base.example/v1',
        DECRUX_API_KEY: 'default-key',
        DECRUX_MODEL: 'deepseek-chat',
        DECRUX_AGENT_B_MODEL: 'deepseek-reasoner',
        DECRUX_AGENT_B_BASE_URL: 'https://reasoner.example/v1',
        DECRUX_AGENT_B_TEMPERATURE: '0.7',
        DECRUX_SUMMARIZER_MODEL: 'claude-3-7-sonnet',
      },
    );

    expect(configs.agentA.baseUrl).toBe('https://base.example/v1');
    expect(configs.agentA.model).toBe('deepseek-chat');
    expect(configs.agentB.baseUrl).toBe('https://reasoner.example/v1');
    expect(configs.agentB.model).toBe('deepseek-reasoner');
    expect(configs.agentB.temperature).toBe(0.7);
    expect(configs.summarizer.model).toBe('claude-3-7-sonnet');
  });
});
