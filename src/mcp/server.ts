import fs from 'node:fs/promises';
import path from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { RequestHandlerExtra } from '@modelcontextprotocol/sdk/shared/protocol.js';
import type { ServerNotification, ServerRequest } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import {
  analyzeDeliberation,
  compileDecisionMarkdown,
  writeDeliberationArtifacts,
} from '../compiler/index.js';
import { runProtocolComparison } from '../compare/naive.js';
import { loadProviderConfigs } from '../config/env.js';
import { getPreset, listPresets } from '../presets/index.js';
import { DeliberationEngine } from '../protocol/engine.js';
import type { DeliberationTrace } from '../protocol/schema.js';
import { createProvider, type LLMProvider } from '../providers/index.js';
import { PACKAGE_VERSION } from '../version.js';

export interface McpProviderBundle {
  providerA: LLMProvider;
  providerB: LLMProvider;
  temperatureA?: number;
  temperatureB?: number;
}

export interface DecruxMcpServerOptions {
  version?: string;
  /**
   * Optional filesystem sandbox root directory. When configured (or when
   * `DECRUX_ALLOWED_ROOT` is set), all `contextFiles`, `outDir`, and `path`
   * arguments are strictly confined inside this directory (resolving symlinks).
   */
  allowedRoot?: string;
  /** Optional provider factory override (used by tests or custom embedders). */
  createProviders?: (overrides: {
    model?: string;
    modelA?: string;
    modelB?: string;
    baseUrl?: string;
  }) => McpProviderBundle;
}

const PresetEnumSchema = z.enum(['arch-review', 'code-redteam', 'spec-critique', 'general']);
const DELIBERATE_PROGRESS_HEARTBEAT_MS = 10_000;

function startProgressHeartbeat(extra: RequestHandlerExtra<ServerRequest, ServerNotification>): () => void {
  const progressToken = extra._meta?.progressToken;
  if (progressToken === undefined) {
    return () => {};
  }

  let progress = 0;
  let sending = false;
  let stopped = false;
  let timer: ReturnType<typeof setInterval> | undefined;

  const sendHeartbeat = () => {
    if (stopped || sending) return;

    sending = true;
    const nextProgress = ++progress;
    void extra
      .sendNotification({
        method: 'notifications/progress',
        params: {
          progressToken,
          progress: nextProgress,
        },
      })
      .catch(() => {
        // Best-effort keepalive: notification failures must not affect deliberation.
      })
      .finally(() => {
        sending = false;
      });
  };

  const cleanup = () => {
    if (stopped) return;
    stopped = true;
    if (timer) {
      clearInterval(timer);
      timer = undefined;
    }
    extra.signal.removeEventListener('abort', cleanup);
  };

  timer = setInterval(sendHeartbeat, DELIBERATE_PROGRESS_HEARTBEAT_MS);
  timer.unref?.();
  extra.signal.addEventListener('abort', cleanup, { once: true });
  if (extra.signal.aborted) {
    cleanup();
  }

  return cleanup;
}

function defaultCreateProviders(overrides: {
  model?: string;
  modelA?: string;
  modelB?: string;
  baseUrl?: string;
}): McpProviderBundle {
  const configs = loadProviderConfigs({
    baseUrl: overrides.baseUrl,
    model: overrides.model,
    modelA: overrides.modelA,
    modelB: overrides.modelB,
  });
  return {
    providerA: createProvider(configs.agentA),
    providerB: createProvider(configs.agentB),
    temperatureA: configs.agentA.temperature,
    temperatureB: configs.agentB.temperature,
  };
}

async function resolveRealOrAncestor(targetPath: string): Promise<string> {
  const abs = path.resolve(targetPath);
  const trailingSegments: string[] = [];
  let cursor = abs;

  while (true) {
    try {
      const real = await fs.realpath(cursor);
      return trailingSegments.length > 0
        ? path.join(real, ...trailingSegments.reverse())
        : real;
    } catch {
      const parent = path.dirname(cursor);
      if (parent === cursor) {
        return abs;
      }
      trailingSegments.push(path.basename(cursor));
      cursor = parent;
    }
  }
}

async function resolveSandboxedPath(inputPath: string, allowedRoot?: string): Promise<string> {
  const resolvedInput = path.resolve(inputPath);
  if (!allowedRoot?.trim()) {
    return resolvedInput;
  }

  const realRoot = await resolveRealOrAncestor(allowedRoot);
  const realTarget = await resolveRealOrAncestor(resolvedInput);
  const rel = path.relative(realRoot, realTarget);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error(
      `Access denied: path "${inputPath}" resolves outside allowed root "${realRoot}".`,
    );
  }
  return realTarget;
}

async function combineContext(
  inlineContext?: string,
  filePaths?: string[],
  allowedRoot?: string,
): Promise<string | undefined> {
  const parts: string[] = [];
  if (inlineContext?.trim()) {
    parts.push(inlineContext.trim());
  }
  if (filePaths && filePaths.length > 0) {
    for (const filePath of filePaths) {
      const resolved = await resolveSandboxedPath(filePath, allowedRoot);
      const content = await fs.readFile(resolved, 'utf8');
      parts.push(`### File: ${path.basename(resolved)}\n${content.trim()}`);
    }
  }
  return parts.length > 0 ? parts.join('\n\n') : undefined;
}

async function resolveTracePath(inputPath: string, allowedRoot?: string): Promise<string> {
  const resolved = await resolveSandboxedPath(inputPath, allowedRoot);
  const stat = await fs.stat(resolved);
  if (stat.isDirectory()) {
    return resolveSandboxedPath(path.join(resolved, 'trace.json'), allowedRoot);
  }
  return resolved;
}

function errorResult(err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
  return {
    isError: true as const,
    content: [
      {
        type: 'text' as const,
        text: `decrux MCP error: ${message}`,
      },
    ],
  };
}

/**
 * Creates a configured decrux MCP Server exposing adversarial deliberation,
 * preset inspection, trace inspection, and Naive vs decrux comparison tools.
 */
export function createDecruxMcpServer(options: DecruxMcpServerOptions = {}): McpServer {
  const server = new McpServer({
    name: 'decrux',
    version: options.version ?? PACKAGE_VERSION,
  });

  const providerFactory = options.createProviders ?? defaultCreateProviders;
  const allowedRoot =
    (options.allowedRoot ?? process.env.DECRUX_ALLOWED_ROOT?.trim()) || undefined;

  // ---------------------------------------------------------------------------
  // Tool 1: decrux_list_presets
  // ---------------------------------------------------------------------------
  server.registerTool(
    'decrux_list_presets',
    {
      title: 'List decrux deliberation presets',
      description:
        'List all built-in adversarial deliberation presets (arch-review, code-redteam, spec-critique, general) along with their orthogonal Agent A / Agent B roles, focus axes, and default temperatures.',
      annotations: {
        readOnlyHint: true,
        idempotentHint: true,
      },
    },
    async () => {
      const presets = listPresets();
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify({ presets }, null, 2),
          },
        ],
      };
    },
  );

  // ---------------------------------------------------------------------------
  // Tool 2: decrux_deliberate
  // ---------------------------------------------------------------------------
  server.registerTool(
    'decrux_deliberate',
    {
      title: 'Run adversarial multi-AI deliberation',
      description:
        'Run a structured adversarial deliberation on a technical decision, RFC, or code design using decrux (Phase 0 parallel Blind Draft -> Phase 1 Cross-Examination with programmatic Anti-Sycophancy Gate & Convergence Circuit Breaker -> Phase 2 deterministic ADR compilation). Returns structured verdict, Crux Matrix, telemetry, and compiled decision.md. Long-running calls emit opt-in MCP progress notifications only when the client supplies a progress token; hosts should still enforce their own request timeouts.',
      inputSchema: {
        question: z
          .string()
          .min(5)
          .describe('The technical decision, architecture question, or spec critique prompt.'),
        preset: PresetEnumSchema.default('arch-review').describe(
          'Adversarial preset defining orthogonal Agent A and Agent B roles.',
        ),
        maxRounds: z
          .number()
          .int()
          .min(1)
          .max(10)
          .default(4)
          .describe('Maximum cross-examination rounds (default: 4).'),
        maxGateRetries: z
          .number()
          .int()
          .min(0)
          .max(5)
          .default(2)
          .describe('Maximum Anti-Sycophancy Gate retries per turn (default: 2).'),
        settlementPhase: z
          .boolean()
          .default(false)
          .describe('Run an optional closing settlement round (CONCEDE/REVISE/DEFEND only) when open challenges remain at maxRounds.'),
        compactLedger: z
          .boolean()
          .default(true)
          .describe('Fold killed claims and resolved challenges in Round 2+ prompts to save tokens.'),
        positionA: z
          .string()
          .optional()
          .describe('Optional explicit steelman thesis assigned to Agent A.'),
        positionB: z
          .string()
          .optional()
          .describe('Optional explicit steelman thesis assigned to Agent B.'),
        context: z
          .string()
          .optional()
          .describe('Optional inline shared context (RFC excerpt, constraints, benchmarks).'),
        contextFiles: z
          .array(z.string())
          .optional()
          .describe('Optional local file paths read as shared context material.'),
        contextA: z
          .string()
          .optional()
          .describe('Optional asymmetric private context given ONLY to Agent A.'),
        contextB: z
          .string()
          .optional()
          .describe('Optional asymmetric private context given ONLY to Agent B.'),
        baseUrl: z.string().optional().describe('Optional OpenAI-compatible base URL override.'),
        model: z.string().optional().describe('Optional model override for both agents.'),
        modelA: z.string().optional().describe('Optional model override for Agent A only.'),
        modelB: z.string().optional().describe('Optional model override for Agent B only.'),
        outDir: z
          .string()
          .optional()
          .describe('Optional directory path to persist decision.md and trace.json.'),
      },
    },
    async (args, extra) => {
      const stopProgressHeartbeat = startProgressHeartbeat(extra);
      try {
        const preset = getPreset(args.preset);
        const sharedContext = await combineContext(args.context, args.contextFiles, allowedRoot);
        const safeOutDir = args.outDir?.trim()
          ? await resolveSandboxedPath(args.outDir.trim(), allowedRoot)
          : undefined;
        const { providerA, providerB, temperatureA, temperatureB } = providerFactory({
          baseUrl: args.baseUrl,
          model: args.model,
          modelA: args.modelA,
          modelB: args.modelB,
        });

        const engine = new DeliberationEngine({
          question: args.question,
          preset,
          providerA,
          providerB,
          temperatureA,
          temperatureB,
          maxRounds: args.maxRounds,
          maxGateRetries: args.maxGateRetries,
          settlementPhase: args.settlementPhase,
          compactLedger: args.compactLedger,
          positionA: args.positionA,
          positionB: args.positionB,
          sharedContext,
          privateContextA: args.contextA,
          privateContextB: args.contextB,
          signal: extra.signal,
        });

        const trace = await engine.run();

        let decisionPath: string | undefined;
        let tracePath: string | undefined;
        let decisionMarkdown: string;
        let compiled: ReturnType<typeof analyzeDeliberation>;

        if (safeOutDir) {
          const written = await writeDeliberationArtifacts(trace, safeOutDir);
          decisionPath = written.decisionPath;
          tracePath = written.tracePath;
          decisionMarkdown = written.decisionMarkdown;
          compiled = written.compiled;
        } else {
          const rendered = compileDecisionMarkdown(trace);
          decisionMarkdown = rendered.markdown;
          compiled = rendered.compiled;
        }

        const summary = {
          runId: trace.runId,
          verdictStatus: compiled.verdictStatus,
          stopReason: trace.convergence.reason,
          stopSummary: trace.convergence.summary,
          models: trace.models,
          preset: trace.preset,
          cruxMatrix: compiled.cruxMatrix,
          survivedClaimCount: compiled.survivedClaims.length,
          killedClaimCount: compiled.killedClaims.length,
          openRisks: compiled.openRisks,
          nextSteps: compiled.nextSteps,
          telemetry: compiled.telemetry,
          ...(decisionPath ? { decisionPath, tracePath } : {}),
        };

        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify(summary, null, 2),
            },
            {
              type: 'text',
              text: decisionMarkdown,
            },
          ],
        };
      } catch (err) {
        return errorResult(err);
      } finally {
        stopProgressHeartbeat();
      }
    },
  );

  // ---------------------------------------------------------------------------
  // Tool 3: decrux_inspect_trace
  // ---------------------------------------------------------------------------
  server.registerTool(
    'decrux_inspect_trace',
    {
      title: 'Inspect an existing decrux trace.json',
      description:
        'Load an existing decrux trace.json (or output directory containing trace.json) and return deterministic verdict status, Crux Matrix, survived/killed claims, telemetry, and compiled decision.md without invoking any LLM.',
      inputSchema: {
        path: z
          .string()
          .min(1)
          .describe('Path to a trace.json file or a run directory containing trace.json.'),
        includeMarkdown: z
          .boolean()
          .default(true)
          .describe('Whether to include full compiled decision.md in the response.'),
      },
      annotations: {
        readOnlyHint: true,
        idempotentHint: true,
      },
    },
    async (args) => {
      try {
        const traceFile = await resolveTracePath(args.path, allowedRoot);
        const raw = await fs.readFile(traceFile, 'utf8');
        const trace = JSON.parse(raw) as DeliberationTrace;

        if (!trace || typeof trace !== 'object' || !trace.finalLedger || !trace.telemetry) {
          throw new Error(`File "${traceFile}" does not look like a valid decrux trace.json.`);
        }

        const { markdown, compiled } = compileDecisionMarkdown(trace);
        const payload = {
          tracePath: traceFile,
          runId: trace.runId,
          timestamp: trace.timestamp,
          question: trace.question,
          preset: trace.preset,
          models: trace.models,
          verdictStatus: compiled.verdictStatus,
          convergence: trace.convergence,
          cruxMatrix: compiled.cruxMatrix,
          survivedClaims: compiled.survivedClaims,
          killedClaims: compiled.killedClaims,
          openRisks: compiled.openRisks,
          nextSteps: compiled.nextSteps,
          telemetry: compiled.telemetry,
        };

        const content: Array<{ type: 'text'; text: string }> = [
          { type: 'text', text: JSON.stringify(payload, null, 2) },
        ];
        if (args.includeMarkdown) {
          content.push({ type: 'text', text: markdown });
        }

        return { content };
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  // ---------------------------------------------------------------------------
  // Tool 4: decrux_compare_naive
  // ---------------------------------------------------------------------------
  server.registerTool(
    'decrux_compare_naive',
    {
      title: 'Compare Naive two-AI chat vs decrux protocol',
      description:
        'Run both a Naive two-AI free-form chat baseline and the decrux adversarial protocol on the same question and model(s), writing comparison.md, naive-transcript.md, decision.md, and trace.json. Long-running calls emit opt-in MCP progress notifications only when the client supplies a progress token; hosts should still enforce their own request timeouts.',
      inputSchema: {
        question: z.string().min(5).describe('Decision question to evaluate on both protocols.'),
        preset: PresetEnumSchema.default('arch-review'),
        maxRounds: z.number().int().min(1).max(6).default(3),
        context: z.string().optional().describe('Optional inline shared context.'),
        contextFiles: z.array(z.string()).optional(),
        baseUrl: z.string().optional(),
        model: z.string().optional(),
        modelA: z.string().optional(),
        modelB: z.string().optional(),
        outDir: z
          .string()
          .default('./out/mcp-compare')
          .describe('Output directory for comparison.md, naive-transcript.md, decision.md, trace.json.'),
      },
    },
    async (args, extra) => {
      const stopProgressHeartbeat = startProgressHeartbeat(extra);
      try {
        const preset = getPreset(args.preset);
        const sharedContext = await combineContext(args.context, args.contextFiles, allowedRoot);
        const safeOutDir = await resolveSandboxedPath(args.outDir, allowedRoot);
        const { providerA, providerB } = providerFactory({
          baseUrl: args.baseUrl,
          model: args.model,
          modelA: args.modelA,
          modelB: args.modelB,
        });

        const result = await runProtocolComparison({
          question: args.question,
          preset,
          providerA,
          providerB,
          maxRounds: args.maxRounds,
          sharedContext,
          outDir: safeOutDir,
          signal: extra.signal,
        });

        const summary = {
          comparisonPath: result.comparisonPath,
          naiveTranscriptPath: result.naiveTranscriptPath,
          decisionPath: result.decruxArtifacts.decisionPath,
          tracePath: result.decruxArtifacts.tracePath,
          naive: {
            roundsExecuted: result.naive.roundsExecuted,
            totalSycophancyHits: result.naive.totalSycophancyHits,
            turnsWithSycophancy: result.naive.turnsWithSycophancy,
            firstAgreementRound: result.naive.firstAgreementRound,
            totalWords: result.naive.totalWords,
            totalTokens: result.naive.totalTokens,
          },
          decrux: {
            verdictStatus: result.decruxTrace.verdictStatus,
            stopReason: result.decruxTrace.convergence.reason,
            telemetry: result.decruxTrace.telemetry,
          },
        };

        return {
          content: [
            { type: 'text', text: JSON.stringify(summary, null, 2) },
            { type: 'text', text: result.comparisonMarkdown },
          ],
        };
      } catch (err) {
        return errorResult(err);
      } finally {
        stopProgressHeartbeat();
      }
    },
  );

  return server;
}
