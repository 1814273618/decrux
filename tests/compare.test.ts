import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadEvalBenchmarks, runEvalSuite } from '../src/compare/eval.js';
import { runProtocolComparison } from '../src/compare/naive.js';
import { getPreset } from '../src/presets/index.js';
import { MockProvider } from './helpers/mock-provider.js';

describe('runProtocolComparison (Naive vs decrux)', () => {
  it('writes comparison.md, naive-transcript.md, decision.md, and trace.json with sycophancy comparison stats', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'decrux-compare-'));
    const providerA = new MockProvider({
      modelName: 'mock-deepseek-chat',
      textResponses: [
        'We should keep our monolith for now because deployment is simple.',
        'Great point! I completely agree that observability is important too.',
      ],
      structuredResponses: [
        {
          positionSummary: 'Keep modular monolith at 12 engineers.',
          claims: [
            {
              statement: 'Monolith keeps cross-domain transactions ACID.',
              assumptions: ['Single Postgres instance'],
              evidence: ['Zero distributed sagas today'],
              confidence: 0.85,
            },
          ],
          keyAssumptions: [],
        },
        {
          stanceSummary: 'Challenge microservice tax.',
          operations: [
            {
              op: 'CHALLENGE',
              targetClaimId: 'C2',
              flawType: 'tradeoff',
              argument: '12 engineers cannot afford 6 on-call service boundaries.',
            },
          ],
        },
      ],
    });

    const providerB = new MockProvider({
      modelName: 'mock-deepseek-chat',
      textResponses: [
        '我基本同意 A 的判断：Great point! keeping a monolith makes total sense.',
        '同意 A 的落地清单，Well said, I completely agree with this balanced plan.',
      ],
      structuredResponses: [
        {
          positionSummary: 'Extract async billing worker service.',
          claims: [
            {
              statement: 'Isolating billing protects core checkout uptime.',
              assumptions: ['Billing spikes degrade web pods'],
              evidence: [],
              confidence: 0.75,
            },
          ],
          keyAssumptions: [],
        },
        {
          stanceSummary: 'Challenge monolith blast radius.',
          operations: [
            {
              op: 'CHALLENGE',
              targetClaimId: 'C1',
              flawType: 'edge_case',
              argument: 'Unbounded reporting queries in the monolith exhaust primary DB connections.',
            },
          ],
        },
      ],
    });

    try {
      const result = await runProtocolComparison({
        question: 'Should a 12-engineer team split its monolith?',
        preset: getPreset('arch-review'),
        providerA,
        providerB,
        maxRounds: 1,
        outDir: tmpDir,
      });

      expect(result.naive.totalSycophancyHits).toBeGreaterThanOrEqual(2);
      expect(result.naive.firstAgreementRound).toBe(1);
      expect(result.decruxTrace.telemetry.totalChallenges).toBe(2);

      const files = await fs.readdir(tmpDir);
      expect(files).toContain('comparison.md');
      expect(files).toContain('naive-transcript.md');
      expect(files).toContain('decision.md');
      expect(files).toContain('trace.json');
      expect(result.comparisonMarkdown).toContain('decrux vs Naive Two-AI Chat Comparison');
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('validates evals/benchmarks.json (12 benchmarks across 4 presets) and generates eval-report.md + eval-summary.json', async () => {
    const benchmarks = await loadEvalBenchmarks(path.resolve('evals/benchmarks.json'));
    expect(benchmarks).toHaveLength(12);
    const presetsCovered = new Set(benchmarks.map((b) => b.preset));
    expect([...presetsCovered].sort()).toEqual([
      'arch-review',
      'code-redteam',
      'general',
      'spec-critique',
    ]);

    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'decrux-eval-'));
    const providerA = new MockProvider({
      modelName: 'mock-a',
      textResponses: ['Keep monolith.'],
      structuredResponses: [
        {
          positionSummary: 'Keep monolith.',
          claims: [
            {
              statement: 'Monolith simplifies ACID transactions.',
              assumptions: ['Single DB'],
              evidence: ['Existing metrics'],
              confidence: 0.85,
            },
          ],
          keyAssumptions: [],
        },
        {
          stanceSummary: 'Challenge split overhead.',
          operations: [
            {
              op: 'CHALLENGE',
              targetClaimId: 'C2',
              flawType: 'tradeoff',
              argument: 'Three services triple deployment and on-call surface.',
            },
          ],
        },
      ],
    });
    const providerB = new MockProvider({
      modelName: 'mock-b',
      textResponses: ['我基本同意 A 的判断，非常同意。'],
      structuredResponses: [
        {
          positionSummary: 'Split notifications.',
          claims: [
            {
              statement: 'Isolating notifications protects core API latency.',
              assumptions: ['Bursty traffic'],
              evidence: [],
              confidence: 0.78,
            },
          ],
          keyAssumptions: [],
        },
        {
          stanceSummary: 'Challenge blast radius.',
          operations: [
            {
              op: 'CHALLENGE',
              targetClaimId: 'C1',
              flawType: 'edge_case',
              argument: 'Slow queries in one module exhaust shared connection pools.',
            },
          ],
        },
      ],
    });

    try {
      const res = await runEvalSuite({
        benchmarks: [benchmarks[0]!],
        providerA,
        providerB,
        outDir: tmpDir,
        settlementPhase: false,
        maxRoundsOverride: 1,
      });

      expect(res.summary.totalCases).toBe(1);
      expect(res.summary.aggregates.naivePrematureAgreementRate).toBe(1);
      expect(res.summary.aggregates.decruxAvgChallenges).toBe(2);
      expect(res.reportMarkdown).toContain('# decrux Benchmark Evaluation Report');
      expect(res.reportMarkdown).toContain(benchmarks[0]!.id);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });
});
