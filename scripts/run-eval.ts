#!/usr/bin/env tsx
/**
 * Multi-preset Eval Benchmark Runner: Naive two-AI chat vs decrux protocol.
 *
 * Usage:
 *   npx tsx scripts/run-eval.ts --limit 2 --out ./out/eval
 *   npx tsx scripts/run-eval.ts --preset arch-review --out ./out/eval-arch
 *   npx tsx scripts/run-eval.ts --ids arch-pg-queue,redteam-jwt-revocation
 */
import path from 'node:path';
import { Command } from 'commander';
import { loadEvalBenchmarks, runEvalSuite } from '../src/compare/eval.js';
import { loadProviderConfigs } from '../src/config/env.js';
import { createProvider } from '../src/providers/index.js';

const program = new Command();

program
  .name('run-eval')
  .description('Run decrux vs Naive evaluation benchmarks from evals/benchmarks.json')
  .option('-f, --file <path>', 'Path to benchmarks JSON file', 'evals/benchmarks.json')
  .option('-p, --preset <name>', 'Filter benchmarks by preset name')
  .option('--ids <list>', 'Comma-separated benchmark IDs to run')
  .option('-l, --limit <n>', 'Limit number of benchmarks executed')
  .option('-r, --max-rounds <n>', 'Override maxRounds for all benchmarks')
  .option('--no-settlement', 'Disable closing settlement round')
  .option('-o, --out <dir>', 'Output directory for eval-report.md and per-case runs', './out/eval')
  .option('--model <model>', 'Override DECRUX_MODEL')
  .option('--model-a <model>', 'Override model for Agent A')
  .option('--model-b <model>', 'Override model for Agent B')
  .action(async (opts) => {
    let benchmarks = await loadEvalBenchmarks(path.resolve(opts.file));

    if (opts.preset) {
      benchmarks = benchmarks.filter((b) => b.preset === opts.preset);
    }
    if (opts.ids) {
      const wanted = new Set(
        String(opts.ids)
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
      );
      benchmarks = benchmarks.filter((b) => wanted.has(b.id));
    }
    if (opts.limit) {
      const limit = Number.parseInt(opts.limit, 10);
      if (Number.isInteger(limit) && limit > 0) {
        benchmarks = benchmarks.slice(0, limit);
      }
    }
    if (benchmarks.length === 0) {
      throw new Error('No benchmarks matched the provided filter criteria.');
    }

    const configs = loadProviderConfigs({
      model: opts.model,
      modelA: opts.modelA,
      modelB: opts.modelB,
    });
    const providerA = createProvider(configs.agentA);
    const providerB = createProvider(configs.agentB);

    process.stdout.write(
      `[EVAL] Running ${benchmarks.length} benchmark(s) | A=${configs.agentA.model} vs B=${configs.agentB.model} | settlement=${opts.settlement}\n`,
    );

    const result = await runEvalSuite({
      benchmarks,
      providerA,
      providerB,
      outDir: opts.out,
      settlementPhase: Boolean(opts.settlement),
      compactLedger: true,
      maxRoundsOverride: opts.maxRounds ? Number.parseInt(opts.maxRounds, 10) : undefined,
      onCaseDone: (item) => {
        process.stdout.write(
          `  ✓ ${item.id} | Naive sycophancy=${item.naiveSycophancyHits} | decrux=${item.decruxVerdict} (${item.decruxStopReason}) | C=${item.decruxClaims} CH=${item.decruxChallenges} killed=${item.decruxKilledClaims} blocked=${item.decruxBlockedConcessions}\n`,
        );
      },
    });

    process.stdout.write('\n' + result.reportMarkdown + '\n');
    process.stdout.write(`Eval report  : ${result.reportPath}\n`);
    process.stdout.write(`Eval summary : ${result.summaryPath}\n`);
  });

program.parseAsync(process.argv).catch((err: unknown) => {
  const message = err instanceof Error ? err.message : String(err);
  process.stderr.write(`run-eval error: ${message}\n`);
  process.exitCode = 1;
});
