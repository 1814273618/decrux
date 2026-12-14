#!/usr/bin/env node
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Command } from 'commander';
import { writeDeliberationArtifacts } from '../compiler/index.js';
import { runProtocolComparison } from '../compare/naive.js';
import { loadProviderConfigs } from '../config/env.js';
import { startMcpStdioServer } from '../mcp/index.js';
import { getPreset, listPresets, PRESET_NAMES } from '../presets/index.js';
import { DeliberationEngine } from '../protocol/engine.js';
import { createProvider } from '../providers/index.js';
import { PACKAGE_VERSION } from '../version.js';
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
  const trimmed = value.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new Error(`${label} must be a positive integer, received "${value}".`);
  }
  const num = Number.parseInt(trimmed, 10);
  if (!Number.isSafeInteger(num) || num < 1) {
    throw new Error(`${label} must be a positive integer, received "${value}".`);
  }
  return num;
}

function parseNonNegativeInt(value: string, label: string): number {
  const trimmed = value.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new Error(`${label} must be a non-negative integer, received "${value}".`);
  }
  const num = Number.parseInt(trimmed, 10);
  if (!Number.isSafeInteger(num) || num < 0) {
    throw new Error(`${label} must be a non-negative integer, received "${value}".`);
  }
  return num;
}

export interface ResolvedRunFlags {
  maxRounds: number;
  maxGateRetries: number;
  settlementPhase: boolean;
  compactLedger: boolean;
}

export function resolveRunOptions(
  opts: {
    fast?: boolean;
    maxRounds: string;
    maxGateRetries: string;
    settlement?: boolean;
    compact?: boolean;
  },
  command: Pick<Command, 'getOptionValueSource'>,
): ResolvedRunFlags {
  const fast = Boolean(opts.fast);
  const maxRoundsExplicit = command.getOptionValueSource('maxRounds') === 'cli';
  const settlementExplicit = command.getOptionValueSource('settlement') === 'cli';
  const compactExplicit = command.getOptionValueSource('compact') === 'cli';

  const maxRounds =
    fast && !maxRoundsExplicit ? 2 : parsePositiveInt(opts.maxRounds, '--max-rounds');
  const maxGateRetries = parseNonNegativeInt(opts.maxGateRetries, '--max-gate-retries');
  const settlementPhase = fast && !settlementExplicit ? true : Boolean(opts.settlement);
  const compactLedger = fast && !compactExplicit ? true : Boolean(opts.compact);

  return {
    maxRounds,
    maxGateRetries,
    settlementPhase,
    compactLedger,
  };
}

function moduleUrlToPath(moduleUrl: string, platform: NodeJS.Platform): string {
  const isWin = platform === 'win32';
  // On Node >= 20.16, fileURLToPath supports `{ windows }` for cross-platform conversion.
  try {
    return fileURLToPath(moduleUrl, { windows: isWin });
  } catch {
    const parsed = new URL(moduleUrl);
    const decoded = decodeURIComponent(parsed.pathname);
    if (isWin) {
      if (parsed.hostname) {
        return `\\\\${parsed.hostname}${decoded.replace(/\//g, '\\')}`;
      }
      return decoded.replace(/^\/([a-zA-Z]:\/)/, '$1').replace(/\//g, '\\');
    }
    return decoded;
  }
}

function normalizeCliPath(filePath: string, platform: NodeJS.Platform): string {
  if (platform === 'win32') {
    let cleaned = filePath.replace(/^\/([a-zA-Z]:[\\/])/, '$1');
    if (/^\\\\\?\\unc\\/i.test(cleaned)) {
      cleaned = `\\\\${cleaned.slice(8)}`;
    } else if (cleaned.startsWith('\\\\?\\')) {
      cleaned = cleaned.slice(4);
    }
    return path.win32.normalize(cleaned).toLowerCase();
  }
  return path.posix.normalize(filePath);
}

export function isDirectCliExecution(
  argvEntry: string | undefined,
  moduleUrl: string = import.meta.url,
  resolveRealPath: (p: string) => string = (p) => fsSync.realpathSync(p),
  platform: NodeJS.Platform = process.platform,
): boolean {
  if (!argvEntry) return false;
  const pathOps = platform === 'win32' ? path.win32 : path.posix;
  const safeRealPath = (target: string): string => {
    try {
      return resolveRealPath(target);
    } catch {
      return pathOps.isAbsolute(target) ? target : path.resolve(target);
    }
  };
  const modulePath = safeRealPath(moduleUrlToPath(moduleUrl, platform));
  const entryPath = safeRealPath(argvEntry);
  return normalizeCliPath(entryPath, platform) === normalizeCliPath(modulePath, platform);
}

export function buildCli(): Command {
  const program = new Command();

  program
    .name('decrux')
    .description(
      'Adversarial AI Deliberation Engine — protocol-level anti-sycophancy, MCP Server & Trace Viewer',
    )
    .version(PACKAGE_VERSION);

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
    .action(async (question: string, opts, command: Command) => {
      const preset = getPreset(opts.preset);
      const { maxRounds, maxGateRetries, settlementPhase, compactLedger } = resolveRunOptions(
        opts,
        command,
      );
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
          `decrux v${PACKAGE_VERSION} | preset=${preset.name} | maxRounds=${maxRounds} | flags=[${flags}] | A=${configs.agentA.model} vs B=${configs.agentB.model}\n`,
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
        `decrux Web Viewer v${PACKAGE_VERSION} listening at ${running.url}\n` +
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

if (isDirectCliExecution(process.argv[1])) {
  buildCli()
    .parseAsync(process.argv)
    .catch((err: unknown) => {
      const message = err instanceof Error ? err.message : String(err);
      process.stderr.write(`decrux error: ${message}\n`);
      process.exitCode = 1;
    });
}
