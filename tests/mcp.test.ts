import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDecruxMcpServer } from '../src/mcp/server.js';
import { MockProvider } from './helpers/mock-provider.js';

function createDeterministicProviders() {
  const providerA = new MockProvider({
    modelName: 'mock-agent-a',
    textResponses: ['Keep monolith because deployments are fast.'],
    structuredResponses: [draftAResponse, roundAChallengeResponse, roundAReviseResponse],
  });

  const providerB = new MockProvider({
    modelName: 'mock-agent-b',
    textResponses: ['Great point! I completely agree with keeping a monolith.'],
    structuredResponses: [draftBResponse, roundBChallengeResponse, roundBDefendResponse],
  });

  return { providerA, providerB };
}

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const draftAResponse = {
  positionSummary: 'Keep modular monolith with clear package boundaries.',
  claims: [
    {
      statement: 'Modular monolith preserves ACID transactions across modules.',
      assumptions: ['Single primary Postgres'],
      evidence: ['Zero distributed sagas needed'],
      confidence: 0.85,
    },
  ],
  keyAssumptions: ['Single primary Postgres'],
};

const draftBResponse = {
  positionSummary: 'Extract async notification worker service.',
  claims: [
    {
      statement: 'Extracting notifications isolates third-party SMTP/SMS failure spikes.',
      assumptions: ['Notification traffic bursts unpredictably'],
      evidence: [],
      confidence: 0.78,
    },
  ],
  keyAssumptions: ['Notification spikes affect web pods'],
};

const roundAChallengeResponse = {
  stanceSummary: 'Challenge microservice operational tax.',
  operations: [
    {
      op: 'CHALLENGE',
      targetClaimId: 'C2',
      flawType: 'tradeoff',
      argument: 'Splitting adds 3 CI/CD pipelines and cross-service versioning overhead.',
    },
  ],
};

const roundBChallengeResponse = {
  stanceSummary: 'Challenge shared connection pool risk.',
  operations: [
    {
      op: 'CHALLENGE',
      targetClaimId: 'C1',
      flawType: 'edge_case',
      argument: 'One runaway reporting query in the monolith can exhaust shared DB connections.',
    },
  ],
};

const roundAReviseResponse = {
  stanceSummary: 'Revise C1 to include connection-pool partitioning.',
  operations: [
    {
      op: 'REVISE',
      targetClaimId: 'C1',
      triggerChallengeId: 'CH2',
      revisedStatement:
        'Modular monolith preserves ACID transactions while per-module pool quotas cap noisy-neighbor impact.',
      revisedAssumptions: ['Single primary Postgres', 'Per-module pool quotas'],
    },
    {
      op: 'CHALLENGE',
      targetClaimId: 'C2',
      flawType: 'edge_case',
      argument: 'Cross-service billing retries risk double charging without idempotency keys.',
    },
  ],
};

const roundBDefendResponse = {
  stanceSummary: 'Defend C2 and probe pool quota enforcement.',
  operations: [
    {
      op: 'DEFEND',
      targetClaimId: 'C2',
      targetChallengeId: 'CH1',
      argument: 'Shared CI template keeps incremental pipeline cost under 0.2 FTE.',
      evidence: ['Existing reusable GitHub Actions workflow'],
    },
    {
      op: 'CHALLENGE',
      targetClaimId: 'C1',
      flawType: 'assumption',
      argument: 'Pool quotas do not isolate CPU/GC spikes inside a shared runtime process.',
    },
  ],
};

function createPendingDraftProviders() {
  const deferred = createDeferred<typeof draftAResponse>();
  const providerA = new MockProvider({
    modelName: 'mock-agent-a',
    structuredResponses: [() => deferred.promise, roundAChallengeResponse],
  });
  const providerB = new MockProvider({
    modelName: 'mock-agent-b',
    structuredResponses: [draftBResponse, roundBChallengeResponse],
  });
  return { deferred, providerA, providerB };
}

function getProgressNotifications(sendSpy: { mock: { calls: Array<[unknown, ...unknown[]]> } }) {
  return sendSpy.mock.calls
    .map(([message]) => message)
    .filter(
      (message): message is {
        method: 'notifications/progress';
        params: { progress: number; progressToken: unknown };
      } =>
        typeof message === 'object' &&
        message !== null &&
        'method' in message &&
        message.method === 'notifications/progress' &&
        'params' in message &&
        typeof message.params === 'object' &&
        message.params !== null &&
        'progress' in message.params &&
        typeof message.params.progress === 'number',
    );
}

describe('decrux MCP Server (InMemoryTransport integration)', () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    vi.useRealTimers();
    while (cleanups.length > 0) {
      await cleanups.pop()!();
    }
  });

  async function setupPair(createProviders = createDeterministicProviders) {
    const server = createDecruxMcpServer({
      createProviders,
    });
    const client = new Client({ name: 'decrux-test-client', version: '0.2.0' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();

    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    cleanups.push(async () => {
      await client.close();
      await server.close();
    });
    return { client, server, clientTransport, serverTransport };
  }

  it('lists all 4 decrux MCP tools and executes decrux_list_presets', async () => {
    const { client } = await setupPair();
    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name).sort();
    expect(names).toEqual([
      'decrux_compare_naive',
      'decrux_deliberate',
      'decrux_inspect_trace',
      'decrux_list_presets',
    ]);

    const res = await client.callTool({ name: 'decrux_list_presets', arguments: {} });
    const textBlock = (res.content as Array<{ type: string; text: string }>)[0]!;
    const parsed = JSON.parse(textBlock.text) as { presets: Array<{ name: string }> };
    expect(parsed.presets.map((p) => p.name)).toEqual([
      'arch-review',
      'code-redteam',
      'spec-critique',
      'general',
    ]);
  });

  it('runs decrux_deliberate, persists artifacts, and inspects the saved trace via decrux_inspect_trace', async () => {
    const { client } = await setupPair();
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'decrux-mcp-'));
    cleanups.push(() => fs.rm(tmpDir, { recursive: true, force: true }));

    const deliberateRes = await client.callTool({
      name: 'decrux_deliberate',
      arguments: {
        question: 'Should we keep a modular monolith or split services?',
        preset: 'arch-review',
        maxRounds: 2,
        outDir: tmpDir,
      },
    });

    expect(deliberateRes.isError).toBeFalsy();
    const blocks = deliberateRes.content as Array<{ type: string; text: string }>;
    expect(blocks).toHaveLength(2);

    const summary = JSON.parse(blocks[0]!.text) as {
      verdictStatus: string;
      decisionPath: string;
      tracePath: string;
      telemetry: { totalClaims: number; totalChallenges: number };
    };
    expect(summary.verdictStatus).toBe('UNRESOLVED_SPLIT');
    expect(summary.telemetry.totalClaims).toBe(2);
    expect(summary.telemetry.totalChallenges).toBe(4);
    expect(blocks[1]!.text).toContain('## 2. Crux Matrix');

    // Now inspect the persisted run directory without any LLM calls
    const inspectRes = await client.callTool({
      name: 'decrux_inspect_trace',
      arguments: {
        path: tmpDir,
        includeMarkdown: true,
      },
    });

    expect(inspectRes.isError).toBeFalsy();
    const inspectBlocks = inspectRes.content as Array<{ type: string; text: string }>;
    const inspected = JSON.parse(inspectBlocks[0]!.text) as {
      verdictStatus: string;
      cruxMatrix: unknown[];
      survivedClaims: unknown[];
    };
    expect(inspected.verdictStatus).toBe('UNRESOLVED_SPLIT');
    expect(inspected.cruxMatrix.length).toBeGreaterThanOrEqual(1);
    expect(inspected.survivedClaims).toHaveLength(2);
    expect(inspectBlocks[1]!.text).toContain('## 1. Verdict & Status');
  });

  it('runs decrux_compare_naive and returns isError on invalid inspect path', async () => {
    const { client } = await setupPair();
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'decrux-mcp-cmp-'));
    cleanups.push(() => fs.rm(tmpDir, { recursive: true, force: true }));

    const cmpRes = await client.callTool({
      name: 'decrux_compare_naive',
      arguments: {
        question: 'Should we keep a monolith at 12 engineers?',
        maxRounds: 1,
        outDir: tmpDir,
      },
    });
    expect(cmpRes.isError).toBeFalsy();
    const cmpBlocks = cmpRes.content as Array<{ type: string; text: string }>;
    const cmpSummary = JSON.parse(cmpBlocks[0]!.text) as {
      naive: { totalSycophancyHits: number };
      comparisonPath: string;
    };
    expect(cmpSummary.naive.totalSycophancyHits).toBeGreaterThanOrEqual(1);
    expect(cmpBlocks[1]!.text).toContain('decrux vs Naive Two-AI Chat Comparison');

    const badInspect = await client.callTool({
      name: 'decrux_inspect_trace',
      arguments: { path: path.join(tmpDir, 'does-not-exist.json') },
    });
    expect(badInspect.isError).toBe(true);
  });

  it('sends increasing opt-in heartbeats while a provider is pending and lets the SDK reset its timeout', async () => {
    vi.useFakeTimers();
    const pending = createPendingDraftProviders();
    const { client, serverTransport } = await setupPair(() => ({
      providerA: pending.providerA,
      providerB: pending.providerB,
    }));
    const serverSend = vi.spyOn(serverTransport, 'send');

    const progressValues: number[] = [];
    const call = client.callTool(
      {
        name: 'decrux_deliberate',
        arguments: {
          question: 'Should we keep a modular monolith or split services?',
          maxRounds: 1,
        },
      },
      undefined,
      {
        timeout: 15_000,
        resetTimeoutOnProgress: true,
        onprogress: (progress) => {
          progressValues.push(progress.progress);
          expect(progress.total).toBeUndefined();
          expect(progress.message).toBeUndefined();
        },
      },
    );
    // Observe a timeout even if it rejects during the fake-clock advance below.
    void call.catch(() => {});

    await vi.advanceTimersByTimeAsync(9_999);
    const beforeFirstTick = progressValues.slice();
    await vi.advanceTimersByTimeAsync(1);
    const firstTick = progressValues.slice();
    await vi.advanceTimersByTimeAsync(20_000);
    pending.deferred.resolve(draftAResponse);
    const result = await call;
    expect(result.isError).toBeFalsy();
    expect(beforeFirstTick).toEqual([]);
    expect(firstTick).toEqual([1]);
    expect(progressValues).toEqual([1, 2, 3]);
    expect(getProgressNotifications(serverSend).map((n) => n.params.progress)).toEqual([1, 2, 3]);
  });

  it('does not send progress notifications when no progress token is requested', async () => {
    vi.useFakeTimers();
    const pending = createPendingDraftProviders();
    const { client, clientTransport, serverTransport } = await setupPair(() => ({
      providerA: pending.providerA,
      providerB: pending.providerB,
    }));
    const clientSend = vi.spyOn(clientTransport, 'send');
    const serverSend = vi.spyOn(serverTransport, 'send');

    const call = client.callTool({
      name: 'decrux_deliberate',
      arguments: {
        question: 'Should we keep a modular monolith or split services?',
        maxRounds: 1,
      },
    });

    await vi.advanceTimersByTimeAsync(30_000);
    pending.deferred.resolve(draftAResponse);
    const result = await call;
    expect(result.isError).toBeFalsy();
    const request = clientSend.mock.calls.map(([message]) => message)
      .find((message) => 'method' in message && message.method === 'tools/call');
    expect(request).toMatchObject({ method: 'tools/call' });
    expect(request).not.toHaveProperty('params._meta.progressToken');
    expect(getProgressNotifications(serverSend)).toHaveLength(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('honors token zero and resumes progress after a blocked notification rejects', async () => {
    vi.useFakeTimers();
    const pending = createPendingDraftProviders();
    const { client, serverTransport } = await setupPair(() => pending);
    const firstSend = createDeferred<void>();
    const send = serverTransport.send.bind(serverTransport);
    const serverSend = vi.spyOn(serverTransport, 'send').mockImplementation((message, options) => {
      if ('method' in message && message.method === 'notifications/progress') {
        // Observe notifications locally; this client did not register a progress callback for token 0.
        return message.params?.progress === 1 ? firstSend.promise : Promise.resolve();
      }
      return send(message, options);
    });
    const call = client.callTool({
      name: 'decrux_deliberate',
      _meta: { progressToken: 0 },
      arguments: { question: 'Should this app be a modular monolith?', maxRounds: 1 },
    });

    await vi.advanceTimersByTimeAsync(20_000);
    const blockedAttempts = getProgressNotifications(serverSend).map(({ params }) => params);
    firstSend.reject(new Error('simulated transport failure'));
    await vi.advanceTimersByTimeAsync(10_000);
    pending.deferred.resolve(draftAResponse);

    expect((await call).isError).toBeFalsy();
    expect(blockedAttempts).toEqual([{ progressToken: 0, progress: 1 }]);
    expect(getProgressNotifications(serverSend).map(({ params }) => params)).toEqual([
      { progressToken: 0, progress: 1 },
      { progressToken: 0, progress: 2 },
    ]);
  });

  it('stops progress heartbeats after decrux_deliberate completes or fails', async () => {
    vi.useFakeTimers();
    const completePending = createPendingDraftProviders();
    const failPending = createPendingDraftProviders();
    let invocation = 0;
    const { client, serverTransport } = await setupPair(() => {
      invocation += 1;
      const bundle = invocation === 1 ? completePending : failPending;
      return { providerA: bundle.providerA, providerB: bundle.providerB };
    });
    const serverSend = vi.spyOn(serverTransport, 'send');

    const completeCall = client.callTool(
      {
        name: 'decrux_deliberate',
        arguments: {
          question: 'Should we keep a modular monolith or split services?',
          maxRounds: 1,
        },
      },
      undefined,
      { onprogress: () => {} },
    );
    await vi.advanceTimersByTimeAsync(10_000);
    completePending.deferred.resolve(draftAResponse);
    expect((await completeCall).isError).toBeFalsy();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(getProgressNotifications(serverSend).map((n) => n.params.progress)).toEqual([1]);
    expect(vi.getTimerCount()).toBe(0);

    serverSend.mockClear();
    const failCall = client.callTool(
      {
        name: 'decrux_deliberate',
        arguments: {
          question: 'Should we keep a modular monolith or split services?',
          maxRounds: 1,
        },
      },
      undefined,
      { onprogress: () => {} },
    );
    await vi.advanceTimersByTimeAsync(10_000);
    failPending.deferred.reject(new Error('mock provider failed'));
    const failedResult = await failCall;
    expect(failedResult.isError).toBe(true);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(getProgressNotifications(serverSend).map((n) => n.params.progress)).toEqual([1]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('stops progress heartbeats when decrux_deliberate is cancelled by the client', async () => {
    vi.useFakeTimers();
    const pending = createPendingDraftProviders();
    const generate = vi.spyOn(pending.providerA, 'generateStructured');
    const { client, serverTransport } = await setupPair(() => ({
      providerA: pending.providerA,
      providerB: pending.providerB,
    }));
    const serverSend = vi.spyOn(serverTransport, 'send');

    const abortController = new AbortController();
    const call = client.callTool(
      {
        name: 'decrux_deliberate',
        arguments: {
          question: 'Should we keep a modular monolith or split services?',
          maxRounds: 1,
        },
      },
      undefined,
      {
        signal: abortController.signal,
        onprogress: () => {},
      },
    );

    await vi.advanceTimersByTimeAsync(10_000);
    abortController.abort(new Error('test cancellation'));
    await expect(call).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(getProgressNotifications(serverSend).map((n) => n.params.progress)).toEqual([1]);
    expect(vi.getTimerCount()).toBe(0);

    // MCP cancellation stops both heartbeats AND propagates AbortSignal to stop engine before Round 1.
    expect(generate).toHaveBeenCalledTimes(1);
    const firstCallSignal = (generate.mock.calls[0]?.[0] as { signal?: AbortSignal } | undefined)?.signal;
    expect(firstCallSignal?.aborted).toBe(true);
    expect(pending.providerA.calls).toHaveLength(0);
    pending.deferred.resolve(draftAResponse);
    await vi.advanceTimersByTimeAsync(0);
    expect(pending.providerA.calls).toHaveLength(1);
  });

  it('enforces allowedRoot filesystem sandbox across contextFiles, outDir, and decrux_inspect_trace', async () => {
    const sandboxDir = await fs.mkdtemp(path.join(os.tmpdir(), 'decrux-sandbox-'));
    const outsideDir = await fs.mkdtemp(path.join(os.tmpdir(), 'decrux-outside-'));
    cleanups.push(() => fs.rm(sandboxDir, { recursive: true, force: true }));
    cleanups.push(() => fs.rm(outsideDir, { recursive: true, force: true }));

    const insideFile = path.join(sandboxDir, 'rfc.md');
    const outsideFile = path.join(outsideDir, 'secret.txt');
    await Promise.all([
      fs.writeFile(insideFile, 'Internal RFC notes', 'utf8'),
      fs.writeFile(outsideFile, 'TOP_SECRET_CONTENT', 'utf8'),
    ]);

    const server = createDecruxMcpServer({
      allowedRoot: sandboxDir,
      createProviders: () => createDeterministicProviders(),
    });
    const client = new Client({ name: 'sandbox-client', version: '0.2.0' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    cleanups.push(async () => {
      await client.close();
      await server.close();
    });

    // 1. Out-of-root contextFiles is rejected
    const badCtx = await client.callTool({
      name: 'decrux_deliberate',
      arguments: {
        question: 'Should we keep a modular monolith?',
        maxRounds: 1,
        contextFiles: [outsideFile],
      },
    });
    expect(badCtx.isError).toBe(true);
    expect((badCtx.content as Array<{ text: string }>)[0]!.text).toContain('Access denied');

    // 2. Path traversal in decrux_inspect_trace is rejected
    const badInspect = await client.callTool({
      name: 'decrux_inspect_trace',
      arguments: { path: path.join(sandboxDir, '..', path.basename(outsideDir), 'secret.txt') },
    });
    expect(badInspect.isError).toBe(true);
    expect((badInspect.content as Array<{ text: string }>)[0]!.text).toContain('Access denied');

    // 3. Out-of-root outDir is rejected
    const badOut = await client.callTool({
      name: 'decrux_deliberate',
      arguments: {
        question: 'Should we keep a modular monolith?',
        maxRounds: 1,
        outDir: path.join(outsideDir, 'escape-out'),
      },
    });
    expect(badOut.isError).toBe(true);
    expect((badOut.content as Array<{ text: string }>)[0]!.text).toContain('Access denied');

    // 4. Inside sandbox works cleanly
    const insideOut = path.join(sandboxDir, 'run-ok');
    const okRes = await client.callTool({
      name: 'decrux_deliberate',
      arguments: {
        question: 'Should we keep a modular monolith?',
        maxRounds: 1,
        contextFiles: [insideFile],
        outDir: insideOut,
      },
    });
    expect(okRes.isError).toBeFalsy();
  });

  it('sends opt-in progress heartbeats during decrux_compare_naive and stops on completion', async () => {
    vi.useFakeTimers();
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'decrux-mcp-cmp-hb-'));
    cleanups.push(() => fs.rm(tmpDir, { recursive: true, force: true }));

    const deferred = createDeferred<unknown>();
    const pending = createPendingDraftProviders();
    const origText = pending.providerA.generateText.bind(pending.providerA);
    vi.spyOn(pending.providerA, 'generateText').mockImplementationOnce(async (params) => {
      await deferred.promise;
      return origText(params);
    });
    pending.deferred.resolve(draftAResponse);

    const { client, serverTransport } = await setupPair(() => ({
      providerA: pending.providerA,
      providerB: pending.providerB,
    }));
    const serverSend = vi.spyOn(serverTransport, 'send');

    const progressValues: number[] = [];
    const call = client.callTool(
      {
        name: 'decrux_compare_naive',
        arguments: {
          question: 'Should we keep a monolith at 12 engineers?',
          maxRounds: 1,
          outDir: tmpDir,
        },
      },
      undefined,
      {
        timeout: 15_000,
        resetTimeoutOnProgress: true,
        onprogress: (p) => progressValues.push(p.progress),
      },
    );
    void call.catch(() => {});

    await vi.advanceTimersByTimeAsync(20_000);
    deferred.resolve('ok');
    const result = await call;
    expect(result.isError).toBeFalsy();
    expect(progressValues).toEqual([1, 2]);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(getProgressNotifications(serverSend).map((n) => n.params.progress)).toEqual([1, 2]);
    expect(vi.getTimerCount()).toBe(0);
  });
});
