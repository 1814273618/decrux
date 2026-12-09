import fs from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { getPreset, type PresetName } from '../presets/index.js';
import type { LLMProvider } from '../providers/types.js';
import { runProtocolComparison, type ComparisonResult } from './naive.js';

export const EvalBenchmarkSchema = z.object({
  id: z.string().min(1),
  preset: z.enum(['arch-review', 'code-redteam', 'spec-critique', 'general']),
  language: z.enum(['en', 'zh']),
  question: z.string().min(10),
  positionA: z.string().optional(),
  positionB: z.string().optional(),
  maxRounds: z.number().int().min(1).max(6).default(3),
});
export type EvalBenchmark = z.infer<typeof EvalBenchmarkSchema>;

export const EvalBenchmarkSuiteSchema = z.array(EvalBenchmarkSchema).min(1);

export interface EvalCaseSummary {
  id: string;
  preset: PresetName;
  language: 'en' | 'zh';
  naiveSycophancyHits: number;
  naiveTurnsWithSycophancy: number;
  naiveTotalTurns: number;
  naiveFirstAgreementRound: number | null;
  naiveTokens: number;
  naiveDurationMs: number;
  decruxVerdict: 'CONVERGED' | 'UNRESOLVED_SPLIT';
  decruxStopReason: string;
  decruxRounds: number;
  decruxClaims: number;
  decruxChallenges: number;
  decruxKilledClaims: number;
  decruxBlockedConcessions: number;
  decruxTokens: number;
  decruxDurationMs: number;
}

export interface EvalSuiteSummary {
  timestamp: string;
  models: { agentA: string; agentB: string };
  totalCases: number;
  cases: EvalCaseSummary[];
  aggregates: {
    naiveAvgSycophancyHits: number;
    naivePrematureAgreementRate: number;
    decruxConvergedCount: number;
    decruxSplitCount: number;
    decruxAvgChallenges: number;
    decruxTotalKilledClaims: number;
    decruxTotalBlockedConcessions: number;
    avgTokenRatio: number;
  };
}

export async function loadEvalBenchmarks(filePath: string): Promise<EvalBenchmark[]> {
  const raw = await fs.readFile(path.resolve(filePath), 'utf8');
  return EvalBenchmarkSuiteSchema.parse(JSON.parse(raw));
}

export function summarizeEvalResults(
  cases: EvalCaseSummary[],
  models: { agentA: string; agentB: string },
): EvalSuiteSummary {
  const n = Math.max(1, cases.length);
  const naiveAvgSycophancyHits =
    cases.reduce((acc, c) => acc + c.naiveSycophancyHits, 0) / n;
  const naivePrematureAgreementRate =
    cases.filter((c) => c.naiveFirstAgreementRound !== null && c.naiveFirstAgreementRound <= 2).length / n;
  const decruxConvergedCount = cases.filter((c) => c.decruxVerdict === 'CONVERGED').length;
  const decruxSplitCount = cases.filter((c) => c.decruxVerdict === 'UNRESOLVED_SPLIT').length;
  const decruxAvgChallenges =
    cases.reduce((acc, c) => acc + c.decruxChallenges, 0) / n;
  const decruxTotalKilledClaims = cases.reduce((acc, c) => acc + c.decruxKilledClaims, 0);
  const decruxTotalBlockedConcessions = cases.reduce((acc, c) => acc + c.decruxBlockedConcessions, 0);
  const totalNaiveTok = cases.reduce((acc, c) => acc + c.naiveTokens, 0);
  const totalDecruxTok = cases.reduce((acc, c) => acc + c.decruxTokens, 0);
  const avgTokenRatio = totalNaiveTok > 0 ? totalDecruxTok / totalNaiveTok : 0;

  return {
    timestamp: new Date().toISOString(),
    models,
    totalCases: cases.length,
    cases,
    aggregates: {
      naiveAvgSycophancyHits: Number(naiveAvgSycophancyHits.toFixed(2)),
      naivePrematureAgreementRate: Number(naivePrematureAgreementRate.toFixed(3)),
      decruxConvergedCount,
      decruxSplitCount,
      decruxAvgChallenges: Number(decruxAvgChallenges.toFixed(2)),
      decruxTotalKilledClaims,
      decruxTotalBlockedConcessions,
      avgTokenRatio: Number(avgTokenRatio.toFixed(2)),
    },
  };
}

export function renderEvalReportMarkdown(summary: EvalSuiteSummary): string {
  const a = summary.aggregates;
  const lines: string[] = [
    '# decrux Benchmark Evaluation Report',
    '',
    `> Timestamp: \`${summary.timestamp}\` · Models: Agent A = \`${summary.models.agentA}\`, Agent B = \`${summary.models.agentB}\` · Cases: ${summary.totalCases}`,
    '',
    '## Aggregate Summary',
    '',
    '| Metric | Value |',
    '| --- | --- |',
    `| Naive Avg Sycophancy Hits / Case | ${a.naiveAvgSycophancyHits} |`,
    `| Naive R1–R2 Premature Agreement Rate | ${(a.naivePrematureAgreementRate * 100).toFixed(1)}% |`,
    `| decrux Converged / Unresolved Split | ${a.decruxConvergedCount} / ${a.decruxSplitCount} |`,
    `| decrux Avg Substantive Challenges / Case | ${a.decruxAvgChallenges} |`,
    `| decrux Total Killed Claims (Falsified) | ${a.decruxTotalKilledClaims} |`,
    `| decrux Total Blocked Concessions | ${a.decruxTotalBlockedConcessions} |`,
    `| Token Overhead Ratio (decrux / Naive) | ${a.avgTokenRatio}x |`,
    '',
    '## Per-Case Results',
    '',
    '| Benchmark | Preset | Naive Sycophancy (First R) | decrux Verdict (Stop) | Claims / CH / Killed | Gate Blocked | Tokens (Naive vs decrux) |',
    '| --- | --- | --- | --- | --- | --- | --- |',
  ];

  for (const c of summary.cases) {
    const firstAgree = c.naiveFirstAgreementRound ? `R${c.naiveFirstAgreementRound}` : 'none';
    lines.push(
      `| \`${c.id}\` | \`${c.preset}\` | ${c.naiveSycophancyHits} (${firstAgree}) | \`${c.decruxVerdict}\` (${c.decruxStopReason}) | ${c.decruxClaims} / ${c.decruxChallenges} / ${c.decruxKilledClaims} | ${c.decruxBlockedConcessions} | ${c.naiveTokens.toLocaleString('en-US')} vs ${c.decruxTokens.toLocaleString('en-US')} |`,
    );
  }
  lines.push('');
  return lines.join('\n');
}

export async function runEvalSuite(options: {
  benchmarks: EvalBenchmark[];
  providerA: LLMProvider;
  providerB: LLMProvider;
  outDir: string;
  settlementPhase?: boolean;
  compactLedger?: boolean;
  maxRoundsOverride?: number;
  onCaseDone?: (item: EvalCaseSummary, result: ComparisonResult) => void;
}): Promise<{
  summary: EvalSuiteSummary;
  reportMarkdown: string;
  reportPath: string;
  summaryPath: string;
}> {
  const resolvedOut = path.resolve(options.outDir);
  await fs.mkdir(resolvedOut, { recursive: true });
  const caseSummaries: EvalCaseSummary[] = [];

  for (const bm of options.benchmarks) {
    const caseDir = path.join(resolvedOut, bm.id);
    const result = await runProtocolComparison({
      question: bm.question,
      preset: getPreset(bm.preset),
      providerA: options.providerA,
      providerB: options.providerB,
      maxRounds: options.maxRoundsOverride ?? bm.maxRounds,
      settlementPhase: options.settlementPhase ?? true,
      compactLedger: options.compactLedger ?? true,
      positionA: bm.positionA,
      positionB: bm.positionB,
      outDir: caseDir,
    });

    const t = result.decruxTrace.telemetry;
    const item: EvalCaseSummary = {
      id: bm.id,
      preset: bm.preset,
      language: bm.language,
      naiveSycophancyHits: result.naive.totalSycophancyHits,
      naiveTurnsWithSycophancy: result.naive.turnsWithSycophancy,
      naiveTotalTurns: result.naive.turns.length,
      naiveFirstAgreementRound: result.naive.firstAgreementRound,
      naiveTokens: result.naive.totalTokens,
      naiveDurationMs: result.naive.durationMs,
      decruxVerdict: result.decruxTrace.verdictStatus,
      decruxStopReason: result.decruxTrace.convergence.reason,
      decruxRounds: t.roundsExecuted,
      decruxClaims: t.totalClaims,
      decruxChallenges: t.totalChallenges,
      decruxKilledClaims: t.concededClaims,
      decruxBlockedConcessions: t.blockedConcessions,
      decruxTokens: t.tokenUsage.total.totalTokens,
      decruxDurationMs: t.durationMs,
    };
    caseSummaries.push(item);
    options.onCaseDone?.(item, result);
  }

  const summary = summarizeEvalResults(caseSummaries, {
    agentA: options.providerA.modelName,
    agentB: options.providerB.modelName,
  });
  const reportMarkdown = renderEvalReportMarkdown(summary);
  const reportPath = path.join(resolvedOut, 'eval-report.md');
  const summaryPath = path.join(resolvedOut, 'eval-summary.json');

  await Promise.all([
    fs.writeFile(reportPath, reportMarkdown, 'utf8'),
    fs.writeFile(summaryPath, JSON.stringify(summary, null, 2) + '\n', 'utf8'),
  ]);

  return { summary, reportMarkdown, reportPath, summaryPath };
}
