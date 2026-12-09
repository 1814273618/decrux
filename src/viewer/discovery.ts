import fs from 'node:fs/promises';
import path from 'node:path';
import type {
  ConvergenceReason,
  DeliberationTelemetry,
  DeliberationTrace,
  VerdictStatus,
} from '../protocol/schema.js';

export interface DiscoveredRun {
  id: string;
  label: string;
  tracePath: string;
  dirPath: string;
  decisionPath?: string;
  comparisonPath?: string;
  naiveTranscriptPath?: string;
  runId: string;
  timestamp: string;
  question: string;
  preset: string;
  models: {
    agentA: string;
    agentB: string;
  };
  verdictStatus: VerdictStatus;
  stopReason: ConvergenceReason;
  telemetry: DeliberationTelemetry;
}

async function fileExists(filePath: string): Promise<boolean> {
  try {
    const st = await fs.stat(filePath);
    return st.isFile();
  } catch {
    return false;
  }
}

function slugifyId(raw: string): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return cleaned || 'run';
}

async function collectTraceFiles(targetPath: string, maxDepth = 3): Promise<string[]> {
  const resolved = path.resolve(targetPath);
  const stat = await fs.stat(resolved);
  if (stat.isFile()) {
    return [resolved];
  }

  const results: string[] = [];
  const walk = async (dir: string, depth: number): Promise<void> => {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
      const full = path.join(dir, entry.name);
      if (entry.isFile() && entry.name === 'trace.json') {
        results.push(full);
      } else if (entry.isDirectory() && depth < maxDepth) {
        await walk(full, depth + 1);
      }
    }
  };

  await walk(resolved, 0);
  return results;
}

export async function loadTraceFile(tracePath: string): Promise<DeliberationTrace> {
  const raw = await fs.readFile(tracePath, 'utf8');
  const parsed = JSON.parse(raw) as DeliberationTrace;
  if (!parsed || typeof parsed !== 'object' || !parsed.finalLedger || !parsed.telemetry) {
    throw new Error(`Invalid decrux trace file: ${tracePath}`);
  }
  return parsed;
}

/**
 * Discovers all decrux runs under a file or directory target (e.g., `./out` or `./out/demo-arch/trace.json`).
 * Returns runs sorted newest-first with unique URL-safe IDs.
 */
export async function discoverRuns(targetPath: string): Promise<DiscoveredRun[]> {
  const resolvedRoot = path.resolve(targetPath);
  let traceFiles: string[];
  try {
    traceFiles = await collectTraceFiles(resolvedRoot);
  } catch {
    return [];
  }

  const usedIds = new Set<string>();
  const runs: DiscoveredRun[] = [];

  for (const tracePath of traceFiles) {
    try {
      const trace = await loadTraceFile(tracePath);
      const dirPath = path.dirname(tracePath);
      const rel = path.relative(resolvedRoot, dirPath);
      const baseLabel = rel && rel !== '' ? rel : path.basename(dirPath);

      let id = slugifyId(baseLabel || trace.runId.slice(0, 8));
      if (usedIds.has(id)) {
        id = `${id}-${trace.runId.slice(0, 6)}`;
      }
      usedIds.add(id);

      const decisionCandidate = path.join(dirPath, 'decision.md');
      const comparisonCandidate = path.join(dirPath, 'comparison.md');
      const naiveCandidate = path.join(dirPath, 'naive-transcript.md');

      const [hasDecision, hasComparison, hasNaive] = await Promise.all([
        fileExists(decisionCandidate),
        fileExists(comparisonCandidate),
        fileExists(naiveCandidate),
      ]);

      runs.push({
        id,
        label: baseLabel || path.basename(tracePath),
        tracePath,
        dirPath,
        decisionPath: hasDecision ? decisionCandidate : undefined,
        comparisonPath: hasComparison ? comparisonCandidate : undefined,
        naiveTranscriptPath: hasNaive ? naiveCandidate : undefined,
        runId: trace.runId,
        timestamp: trace.timestamp,
        question: trace.question,
        preset: trace.preset,
        models: trace.models,
        verdictStatus: trace.verdictStatus,
        stopReason: trace.convergence.reason,
        telemetry: trace.telemetry,
      });
    } catch {
      // Skip malformed or unrelated trace.json files gracefully.
    }
  }

  runs.sort((a, b) => b.timestamp.localeCompare(a.timestamp));
  return runs;
}
