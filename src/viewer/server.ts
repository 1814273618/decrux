import fs from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { analyzeDeliberation, compileDecisionMarkdown } from '../compiler/index.js';
import { PACKAGE_VERSION } from '../version.js';
import { discoverRuns, loadTraceFile, type DiscoveredRun } from './discovery.js';
import { renderViewerHtml } from './html.js';
import { buildReplayTimeline } from './replay.js';

export interface ViewerServerOptions {
  /** Path to a single trace.json, a run directory, or a parent directory of runs (e.g. `./out`). */
  targetPath: string;
  host?: string;
  port?: number;
}

export interface RunningViewerServer {
  server: http.Server;
  url: string;
  host: string;
  port: number;
  close: () => Promise<void>;
}

function sendJson(res: http.ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function sendHtml(res: http.ServerResponse, html: string): void {
  res.writeHead(200, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(html);
}

async function readOptionalFile(filePath?: string): Promise<string | null> {
  if (!filePath) return null;
  try {
    return await fs.readFile(filePath, 'utf8');
  } catch {
    return null;
  }
}

export function createViewerServer(options: ViewerServerOptions): http.Server {
  const targetPath = options.targetPath;
  const sseClients = new Set<http.ServerResponse>();
  let lastRunsSignature = '';
  let ssePollTimer: ReturnType<typeof setInterval> | undefined;

  const computeSignature = async (): Promise<string> => {
    const runs = await discoverRuns(targetPath);
    return runs
      .map((r) => `${r.id}:${r.timestamp}:${r.telemetry.totalClaims}:${r.telemetry.totalChallenges}`)
      .join('|');
  };

  const ensureSsePolling = () => {
    if (ssePollTimer) return;
    ssePollTimer = setInterval(async () => {
      if (sseClients.size === 0) return;
      try {
        const sig = await computeSignature();
        if (lastRunsSignature && sig !== lastRunsSignature) {
          for (const client of sseClients) {
            client.write(`event: runs_updated\ndata: ${JSON.stringify({ timestamp: Date.now() })}\n\n`);
          }
        }
        lastRunsSignature = sig;
      } catch {
        // Best-effort live reload polling.
      }
    }, 2_000);
    ssePollTimer.unref?.();
  };

  const findRun = async (id: string): Promise<DiscoveredRun | undefined> => {
    const runs = await discoverRuns(targetPath);
    return runs.find((r) => r.id === id);
  };

  const server = http.createServer(async (req, res) => {
    try {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        sendJson(res, 405, { error: 'Method not allowed' });
        return;
      }

      const urlObj = new URL(req.url ?? '/', 'http://localhost');
      const pathname = decodeURIComponent(urlObj.pathname);

      // Serve SPA shell
      if (pathname === '/' || pathname === '/index.html') {
        sendHtml(res, renderViewerHtml());
        return;
      }

      if (pathname === '/api/health') {
        sendJson(res, 200, { status: 'ok', version: PACKAGE_VERSION });
        return;
      }

      if (pathname === '/api/events') {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
        });
        res.write('event: connected\ndata: {"status":"ok"}\n\n');
        sseClients.add(res);
        if (!lastRunsSignature) {
          lastRunsSignature = await computeSignature();
        }
        ensureSsePolling();
        req.on('close', () => {
          sseClients.delete(res);
          if (sseClients.size === 0 && ssePollTimer) {
            clearInterval(ssePollTimer);
            ssePollTimer = undefined;
          }
        });
        return;
      }

      // List all discovered runs
      if (pathname === '/api/runs') {
        const runs = await discoverRuns(targetPath);
        const sanitized = runs.map((r) => ({
          id: r.id,
          label: r.label,
          runId: r.runId,
          timestamp: r.timestamp,
          question: r.question,
          preset: r.preset,
          models: r.models,
          verdictStatus: r.verdictStatus,
          stopReason: r.stopReason,
          hasComparison: Boolean(r.comparisonPath),
          telemetry: r.telemetry,
        }));
        sendJson(res, 200, { targetPath, runs: sanitized });
        return;
      }

      // Single run routes: /api/runs/:id/(trace|bundle|decision|steps)
      const match = /^\/api\/runs\/([^/]+)\/(trace|bundle|decision|steps)$/.exec(pathname);
      if (match) {
        const runId = match[1]!;
        const resource = match[2]!;
        const run = await findRun(runId);
        if (!run) {
          sendJson(res, 404, { error: `Run "${runId}" not found` });
          return;
        }

        const trace = await loadTraceFile(run.tracePath);

        if (resource === 'trace') {
          sendJson(res, 200, trace);
          return;
        }

        if (resource === 'steps') {
          sendJson(res, 200, buildReplayTimeline(trace));
          return;
        }

        if (resource === 'decision') {
          const onDisk = await readOptionalFile(run.decisionPath);
          const { markdown, compiled } = compileDecisionMarkdown(trace);
          sendJson(res, 200, {
            markdown: onDisk ?? markdown,
            compiled,
          });
          return;
        }

        if (resource === 'bundle') {
          const [decisionDisk, comparisonMd, naiveMd] = await Promise.all([
            readOptionalFile(run.decisionPath),
            readOptionalFile(run.comparisonPath),
            readOptionalFile(run.naiveTranscriptPath),
          ]);
          const compiled = analyzeDeliberation(trace);
          const rendered = compileDecisionMarkdown(trace, compiled);
          const timeline = buildReplayTimeline(trace);
          sendJson(res, 200, {
            meta: {
              id: run.id,
              label: run.label,
              tracePath: run.tracePath,
              decisionPath: run.decisionPath,
              hasComparison: Boolean(comparisonMd),
            },
            trace,
            compiled,
            decisionMarkdown: decisionDisk ?? rendered.markdown,
            comparisonMarkdown: comparisonMd,
            naiveTranscriptMarkdown: naiveMd,
            timeline,
          });
          return;
        }
      }

      sendJson(res, 404, { error: `Route not found: ${pathname}` });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      sendJson(res, 500, { error: message });
    }
  });

  server.on('close', () => {
    if (ssePollTimer) {
      clearInterval(ssePollTimer);
      ssePollTimer = undefined;
    }
    for (const client of sseClients) {
      client.end();
    }
    sseClients.clear();
  });

  return server;
}

export async function startViewerServer(
  options: ViewerServerOptions,
): Promise<RunningViewerServer> {
  const host = options.host ?? '127.0.0.1';
  const port = options.port ?? 4173;
  const server = createViewerServer(options);

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.off('error', reject);
      resolve();
    });
  });

  const addr = server.address() as AddressInfo;
  const actualPort = addr.port;
  const url = `http://${host}:${actualPort}`;

  const close = (): Promise<void> =>
    new Promise((resolve, reject) => {
      server.close((err) => {
        if (err) reject(err);
        else resolve();
      });
    });

  return { server, url, host, port: actualPort, close };
}
