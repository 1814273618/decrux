#!/usr/bin/env node
import fs from 'node:fs/promises';
import path from 'node:path';
import { Command } from 'commander';
import { writeDeliberationArtifacts } from '../compiler/index.js';
import { runProtocolComparison } from '../compare/naive.js';
import { loadProviderConfigs } from '../config/env.js';
import { startMcpStdioServer } from '../mcp/index.js';
import { getPreset, listPresets, PRESET_NAMES } from '../presets/index.js';
import { DeliberationEngine } from '../protocol/engine.js';
import { createProvider } from '../providers/index.js';
import { discoverRuns, startViewerServer } from '../viewer/index.js';
import { createTerminalReporter } from './reporter.js';

async function readContextFiles(paths?: string | string[]): Promise<string | undefined> {
  if (!paths) return undefined;
  const list = Array.isArray(paths) ? paths : [paths];
  if (list.length === 0) return undefined;

  const sections: string[] = [];
  for (const filePath of list) {
    const resolved = path.resolve(filePath);
    const content = await fs.readFile(resolved, 'utf8');
    sections.push(`### File: ${path.basename(resolved)}\n${content.trim()}`);
  }
  return sections.join('\n\n');
}

function collectOption(value: string, previous: string[]): string[] {
  return [...previous, value];
}

function parsePositiveInt(value: string, label: string): number {
  const num = Number.parseInt(value, 10);
  if (!Number.isInteger(num) || num < 1) {
    throw new Error(`${label} must be a positive integer, received "${value}".`);
  }
  return num;
}

function parseNonNegativeInt(value: string, label: string): number {
  const num = Number.parseInt(value, 10);
  if (!Number.isInteger(num) || num < 0) {
    throw new Error(`${label} must be a non-negative integer, received "${value}".`);
  }
  return num;
}

export function buildCli(): Command {
  const program = new Command();

  program
    .name('decrux')
    .description(
      'Adversarial AI Deliberation Engine — protocol-level anti-sycophancy, MCP Server & Trace Viewer',
    )
    .version('0.2.0');

  program
    .command('run')
    .description('Run a structured adversarial deliberation and compile decision.md + trace.json')
    .argument('<question>', 'The technical decision or design question to deliberate')
    .option('-p, --preset <name>', `Deliberation preset (${PRESET_NAMES.join(', ')})`, 'arch-review')
    .option('-r, --max-rounds <n>', 'Maximum cross-examination rounds', '4')
    .option('--max-gate-retries <n>', 'Max Anti-Sycophancy Gate retries per turn', '2')
    .option('--fast', 'Fast interactive profile (2 rounds, settlement enabled, compact ledger)', false)
    .option('--settlement', 'Run closing settlement round (CONCEDE/REVISE/DEFEND only) when open challenges remain at maxRounds', true)
    .option('--no-settlement', 'Disable closing settlement round')
    .option('--compact', 'Compact killed claims & resolved challenges in Round 2+ prompts to save tokens', true)
    .option('--no-compact', 'Send full uncompacted ledger every round')
    .option('--position-a <thesis>', 'Force Agent A to steelman a specific thesis')
    .option('--position-b <thesis>', 'Force Agent B to steelman a specific opposing thesis')
    .option('-o, --out <dir>', 'Output directory for decision.md and trace.json', './out')
    .option('-c, --context <file>', 'Shared context file (repeatable)', collectOption, [])
    .option('--context-a <file>', 'Asymmetric context file given ONLY to Agent A', collectOption, [])
    .option('--context-b <file>', 'Asymmetric context file given ONLY to Agent B', collectOption, [])
    .option('--base-url <url>', 'Override DECRUX_BASE_URL for both agents')
    .option('--model <model>', 'Override DECRUX_MODEL for both agents')
    .option('--model-a <model>', 'Override model for Agent A only')
    .option('--model-b <model>', 'Override model for Agent B only')
    .option('--json', 'Print final JSON summary to stdout instead of streaming events', false)
    .action(async (question: string, opts) => {
      const preset = getPreset(opts.preset);
      const explicitRounds = process.argv.includes('-r') || process.argv.includes('--max-rounds');
      const maxRounds = opts.fast && !explicitRounds
        ? 2
        : parsePositiveInt(opts.maxRounds, '--max-rounds');
      const maxGateRetries = parseNonNegativeInt(opts.maxGateRetries, '--max-gate-retries');
      const settlementPhase = opts.fast ? true : Boolean(opts.settlement);
      const compactLedger = opts.fast ? true : Boolean(opts.compact);
      const maxTokens = undefined;

      const configs = loadProviderConfigs({
        baseUrl: opts.baseUrl,
        model: opts.model,
        modelA: opts.modelA,
        modelB: opts.modelB,
      });

      const [sharedContext, privateContextA, privateContextB] = await Promise.all([
        readContextFiles(opts.context),
        readContextFiles(opts.contextA),
        readContextFiles(opts.contextB),
      ]);

      const providerA = createProvider(configs.agentA);
      const providerB = createProvider(configs.agentB);
      const reporter = createTerminalReporter();
      const abortController = new AbortController();
      const onSigInt = () => abortController.abort(new Error('Interrupted by user (SIGINT)'));
      process.once('SIGINT', onSigInt);

      if (!opts.json) {
        const flags = [
          opts.fast ? 'fast' : null,
          settlementPhase ? 'settlement' : null,
          compactLedger ? 'compact' : null,
        ].filter(Boolean).join(',');
        process.stdout.write(
          `decrux v0.2.0 | preset=${preset.name} | maxRounds=${maxRounds} | flags=[${flags}] | A=${configs.agentA.model} vs B=${configs.agentB.model}\n`,
        );
      }

      try {
        const engine = new DeliberationEngine({
          question,
          preset,
          providerA,
          providerB,
          temperatureA: configs.agentA.temperature,
          temperatureB: configs.agentB.temperature,
          maxRounds,
          maxGateRetries,
          maxTokens,
          settlementPhase,
          compactLedger,
          positionA: opts.positionA,
          positionB: opts.positionB,
          sharedContext,
          privateContextA,
          privateContextB,
          signal: abortController.signal,
          onEvent: opts.json ? undefined : reporter.onEvent,
        });

        const trace = await engine.run();
        const artifacts = await writeDeliberationArtifacts(trace, opts.out);

        if (opts.json) {
          process.stdout.write(
            JSON.stringify(
              {
                verdictStatus: artifacts.compiled.verdictStatus,
                decisionPath: artifacts.decisionPath,
                tracePath: artifacts.tracePath,
                telemetry: artifacts.compiled.telemetry,
              },
              null,
              2,
            ) + '\n',
          );
        } else {
          reporter.printSummary(artifacts);
        }
      } finally {
        process.off('SIGINT', onSigInt);
        reporter.dispose();
      }
    });

  program
    .command('compare')
    .description('Compare decrux against a naive two-AI free chat on the same question and model')
    .argument('<question>', 'The question to test on both naive chat and decrux')
    .option('-p, --preset <name>', `Deliberation preset (${PRESET_NAMES.join(', ')})`, 'arch-review')
    .option('-r, --max-rounds <n>', 'Rounds for both naive chat and decrux', '3')
    .option('-o, --out <dir>', 'Output directory for comparison report and artifacts', './out/compare')
    .option('-c, --context <file>', 'Shared context file (repeatable)', collectOption, [])
    .option('--settlement', 'Enable closing settlement round for decrux', true)
    .option('--no-settlement', 'Disable closing settlement round')
    .option('--position-a <thesis>', 'Force Agent A to steelman a specific thesis')
    .option('--position-b <thesis>', 'Force Agent B to steelman a specific opposing thesis')
    .option('--model <model>', 'Override DECRUX_MODEL for both agents')
    .option('--model-a <model>', 'Override model for Agent A')
    .option('--model-b <model>', 'Override model for Agent B')
    .action(async (question: string, opts) => {
      const preset = getPreset(opts.preset);
      const maxRounds = parsePositiveInt(opts.maxRounds, '--max-rounds');
      const configs = loadProviderConfigs({
        model: opts.model,
        modelA: opts.modelA,
        modelB: opts.modelB,
      });
      const sharedContext = await readContextFiles(opts.context);

      const providerA = createProvider(configs.agentA);
      const providerB = createProvider(configs.agentB);
      const reporter = createTerminalReporter();

      process.stdout.write(
        `[COMPARE] Running Naive Baseline (${maxRounds} rounds) vs decrux (${preset.name}) using A=${configs.agentA.model}, B=${configs.agentB.model}\n\n`,
      );

      try {
        const result = await runProtocolComparison({
          question,
          preset,
          providerA,
          providerB,
          maxRounds,
          settlementPhase: Boolean(opts.settlement),
          compactLedger: true,
          positionA: opts.positionA,
          positionB: opts.positionB,
          sharedContext,
          outDir: opts.out,
          onNaiveTurn: (turn) => {
            const hitText =
              turn.sycophancyHits.length > 0
                ? ` [SYCOPHANCY HITS: ${turn.sycophancyHits.length}]`
                : '';
            process.stdout.write(
              `[NAIVE][R${turn.round}][Assistant ${turn.speaker}] ${turn.wordCount} words (${turn.usage.totalTokens} tok)${hitText}\n`,
            );
          },
          onDecruxEvent: reporter.onEvent,
        });

        process.stdout.write('\n' + result.comparisonMarkdown + '\n');
        process.stdout.write(`Comparison report : ${result.comparisonPath}\n`);
        process.stdout.write(`Naive transcript  : ${result.naiveTranscriptPath}\n`);
        process.stdout.write(`Decrux decision   : ${result.decruxArtifacts.decisionPath}\n`);
        process.stdout.write(`Decrux trace      : ${result.decruxArtifacts.tracePath}\n`);
      } finally {
        reporter.dispose();
      }
    });

  program
    .command('presets')
    .description('List built-in deliberation presets and orthogonal agent roles')
    .action(() => {
      for (const preset of listPresets()) {
        process.stdout.write(`\n${preset.name} — ${preset.title}\n`);
        process.stdout.write(`  ${preset.description}\n`);
        process.stdout.write(`  Agent A: ${preset.agentA.label} (default temp ${preset.agentA.defaultTemperature})\n`);
        process.stdout.write(`  Agent B: ${preset.agentB.label} (default temp ${preset.agentB.defaultTemperature})\n`);
      }
      process.stdout.write('\n');
    });

  program
    .command('mcp')
    .description('Start the decrux MCP Server over stdio (for Claude Code, Cursor, Codex, etc.)')
    .option('--root <dir>', 'Filesystem sandbox root directory (default: DECRUX_ALLOWED_ROOT or cwd)')
    .option('--no-sandbox', 'Disable MCP filesystem root sandbox')
    .action(async (opts) => {
      const allowedRoot =
        opts.sandbox === false
          ? undefined
          : (opts.root as string | undefined) ??
            process.env.DECRUX_ALLOWED_ROOT?.trim() ??
            process.cwd();
      await startMcpStdioServer({ allowedRoot });
    });

  program
    .command('view')
    .description('Launch the local Web Viewer to replay trace.json timelines and inspect Claim Ledgers')
    .argument('[target]', 'Path to a trace.json file, run directory, or directory of runs', './out')
    .option('-p, --port <n>', 'HTTP port (0 for random free port)', '4173')
    .option('--host <host>', 'Host interface to bind', '127.0.0.1')
    .action(async (target: string, opts) => {
      const port = parseNonNegativeInt(opts.port, '--port');
      const resolvedTarget = path.resolve(target);
      const runs = await discoverRuns(resolvedTarget);
      const running = await startViewerServer({
        targetPath: resolvedTarget,
        host: opts.host,
        port,
      });

      process.stdout.write(
        `decrux Web Viewer v0.2.0 listening at ${running.url}\n` +
          `Target: ${resolvedTarget} (${runs.length} run${runs.length === 1 ? '' : 's'} discovered)\n` +
          `Press Ctrl+C to stop.\n`,
      );

      const shutdown = () => {
        running.close().finally(() => process.exit(0));
      };
      process.once('SIGINT', shutdown);
      process.once('SIGTERM', shutdown);
    });

  return program;
}

const isDirectExecution =
  process.argv[1] !== undefined &&
  (process.argv[1].endsWith('cli/index.ts') ||
    process.argv[1].endsWith('cli/index.js') ||
    process.argv[1].endsWith('decrux'));

if (isDirectExecution) {
  buildCli()
    .parseAsync(process.argv)
    .catch((err: unknown) => {
      const message = err instanceof Error ? err.message : String(err);
      process.stderr.write(`decrux error: ${message}\n`);
      process.exitCode = 1;
    });
}
