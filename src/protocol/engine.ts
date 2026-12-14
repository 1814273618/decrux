import crypto from 'node:crypto';
import type { DeliberationPreset } from '../presets/types.js';
import type { ChatMessage, LLMProvider } from '../providers/types.js';
import { checkConvergence, determineVerdictStatus } from './convergence.js';
import { evaluateAntiSycophancyGate, formatGateFeedback } from './gate.js';
import { ClaimLedger } from './ledger.js';
import {
  BLIND_DRAFT_SCHEMA_HINT,
  buildBlindDraftMessages,
  buildCrossExamMessages,
  ROUND_TURN_SCHEMA_HINT,
} from './prompts.js';
import {
  type AgentId,
  type AppliedOperationRecord,
  BlindDraftOutputSchema,
  type BlindDraftTrace,
  type ConvergenceReason,
  type DeliberationEvent,
  type DeliberationTelemetry,
  type DeliberationTrace,
  type RoundTrace,
  RoundTurnOutputSchema,
  type TokenUsage,
  type TurnAttemptTrace,
  type TurnTrace,
} from './schema.js';

export interface DeliberationEngineOptions {
  question: string;
  preset: DeliberationPreset;
  providerA: LLMProvider;
  providerB: LLMProvider;
  temperatureA?: number;
  temperatureB?: number;
  maxRounds?: number;
  maxGateRetries?: number;
  maxFormatRetries?: number;
  maxTokens?: number;
  /** Optional closing settlement round (CONCEDE/REVISE/DEFEND only) when open challenges remain at maxRounds. */
  settlementPhase?: boolean;
  /** Compact killed claims and resolved challenges in prompt views from Round 2+ to control token growth. */
  compactLedger?: boolean;
  /** Optional explicit steelman thesis assigned to Agent A. */
  positionA?: string;
  /** Optional explicit steelman thesis assigned to Agent B. */
  positionB?: string;
  sharedContext?: string;
  privateContextA?: string;
  privateContextB?: string;
  /** Optional AbortSignal to cancel in-flight provider requests and stop further rounds immediately. */
  signal?: AbortSignal;
  onEvent?: (event: DeliberationEvent) => void;
}

function emptyUsage(): TokenUsage {
  return {
    promptTokens: 0,
    completionTokens: 0,
    totalTokens: 0,
    reasoningTokens: 0,
  };
}

function addUsage(target: TokenUsage, delta: TokenUsage): void {
  target.promptTokens += delta.promptTokens;
  target.completionTokens += delta.completionTokens;
  target.totalTokens += delta.totalTokens;
  if (delta.reasoningTokens !== undefined) {
    target.reasoningTokens = (target.reasoningTokens ?? 0) + delta.reasoningTokens;
  }
}

function appendFeedbackToLastUserMessage(
  messages: ChatMessage[],
  feedback: string | undefined,
): ChatMessage[] {
  if (!feedback) return messages.map((m) => ({ ...m }));

  const next = messages.map((m) => ({ ...m }));
  for (let i = next.length - 1; i >= 0; i--) {
    const message = next[i]!;
    if (message.role === 'user') {
      next[i] = {
        ...message,
        content: `${message.content}\n\n${feedback}`,
      };
      return next;
    }
  }

  return [...next, { role: 'user', content: feedback }];
}

function resolveBoundedInt(
  value: number | undefined,
  fallback: number,
  min: number,
  label: string,
): number {
  if (value === undefined) return fallback;
  if (!Number.isFinite(value)) {
    throw new RangeError(`${label} must be a finite number, received ${String(value)}.`);
  }
  return Math.max(min, Math.trunc(value));
}

export class DeliberationEngine {
  private readonly options: DeliberationEngineOptions;

  constructor(options: DeliberationEngineOptions) {
    this.options = options;
  }

  private emit(event: DeliberationEvent): void {
    this.options.onEvent?.(event);
  }

  async run(): Promise<DeliberationTrace> {
    const startTime = Date.now();
    const runId = crypto.randomUUID();
    const timestamp = new Date().toISOString();

    const maxRounds = resolveBoundedInt(this.options.maxRounds, 4, 1, 'maxRounds');
    const maxGateRetries = resolveBoundedInt(this.options.maxGateRetries, 2, 0, 'maxGateRetries');
    const maxFormatRetries = resolveBoundedInt(
      this.options.maxFormatRetries,
      2,
      0,
      'maxFormatRetries',
    );
    const settlementPhase = this.options.settlementPhase ?? false;
    const compactLedger = this.options.compactLedger ?? true;
    const signal = this.options.signal;
    const tempA = this.options.temperatureA ?? this.options.preset.agentA.defaultTemperature;
    const tempB = this.options.temperatureB ?? this.options.preset.agentB.defaultTemperature;

    signal?.throwIfAborted();

    const ledger = new ClaimLedger();
    const usageA = emptyUsage();
    const usageB = emptyUsage();
    let totalFormatRetries = 0;
    let totalGateRejections = 0;
    let totalBlockedConcessions = 0;
    let gateExhaustedTurns = 0;

    // -------------------------------------------------------------------------
    // Phase 0 — Parallel Isolated Blind Draft
    // -------------------------------------------------------------------------
    this.emit({
      type: 'phase_start',
      phase: 0,
      label: 'Blind Draft (Agent A & Agent B in parallel isolation)',
    });

    const messagesDraftA = buildBlindDraftMessages('A', this.options.preset, {
      question: this.options.question,
      sharedContext: this.options.sharedContext,
      privateContext: this.options.privateContextA,
      assignedPosition: this.options.positionA,
      opponentPosition: this.options.positionB,
    });
    const messagesDraftB = buildBlindDraftMessages('B', this.options.preset, {
      question: this.options.question,
      sharedContext: this.options.sharedContext,
      privateContext: this.options.privateContextB,
      assignedPosition: this.options.positionB,
      opponentPosition: this.options.positionA,
    });

    const [rawDraftA, rawDraftB] = await Promise.all([
      this.options.providerA.generateStructured({
        messages: messagesDraftA,
        schema: BlindDraftOutputSchema,
        schemaName: 'BlindDraftOutput',
        schemaHint: BLIND_DRAFT_SCHEMA_HINT,
        temperature: tempA,
        maxTokens: this.options.maxTokens,
        maxFormatRetries,
        signal,
      }),
      this.options.providerB.generateStructured({
        messages: messagesDraftB,
        schema: BlindDraftOutputSchema,
        schemaName: 'BlindDraftOutput',
        schemaHint: BLIND_DRAFT_SCHEMA_HINT,
        temperature: tempB,
        maxTokens: this.options.maxTokens,
        maxFormatRetries,
        signal,
      }),
    ]);

    signal?.throwIfAborted();

    // Commit drafts in deterministic A -> B order after both isolated calls return.
    addUsage(usageA, rawDraftA.usage);
    addUsage(usageB, rawDraftB.usage);
    totalFormatRetries += rawDraftA.formatRetries + rawDraftB.formatRetries;

    const appliedDraftA: AppliedOperationRecord[] = rawDraftA.data.claims.map((c) =>
      ledger.addAssert('A', 0, c),
    );
    const appliedDraftB: AppliedOperationRecord[] = rawDraftB.data.claims.map((c) =>
      ledger.addAssert('B', 0, c),
    );

    const blindDraftA: BlindDraftTrace = {
      agent: 'A',
      positionSummary: rawDraftA.data.positionSummary,
      keyAssumptions: rawDraftA.data.keyAssumptions,
      appliedOperations: appliedDraftA,
      usage: rawDraftA.usage,
      latencyMs: rawDraftA.latencyMs,
      formatRetries: rawDraftA.formatRetries,
      reasoningChars: rawDraftA.reasoningContent?.length,
    };
    const blindDraftB: BlindDraftTrace = {
      agent: 'B',
      positionSummary: rawDraftB.data.positionSummary,
      keyAssumptions: rawDraftB.data.keyAssumptions,
      appliedOperations: appliedDraftB,
      usage: rawDraftB.usage,
      latencyMs: rawDraftB.latencyMs,
      formatRetries: rawDraftB.formatRetries,
      reasoningChars: rawDraftB.reasoningContent?.length,
    };

    this.emit({
      type: 'blind_draft_done',
      agent: 'A',
      positionSummary: blindDraftA.positionSummary,
      operations: appliedDraftA,
      usage: rawDraftA.usage,
      latencyMs: rawDraftA.latencyMs,
    });
    this.emit({
      type: 'blind_draft_done',
      agent: 'B',
      positionSummary: blindDraftB.positionSummary,
      operations: appliedDraftB,
      usage: rawDraftB.usage,
      latencyMs: rawDraftB.latencyMs,
    });

    // -------------------------------------------------------------------------
    // Phase 1 — Cross-Examination Loop with Anti-Sycophancy Gate & Breaker
    // -------------------------------------------------------------------------
    this.emit({
      type: 'phase_start',
      phase: 1,
      label: `Cross-Examination Loop (max ${maxRounds} rounds)`,
    });

    const rounds: RoundTrace[] = [];
    let consecutiveStagnantRounds = 0;
    let convergenceReason: ConvergenceReason = 'MAX_ROUNDS_REACHED';
    let convergenceSummary = `Reached configured round cap (${maxRounds} rounds).`;
    let stoppedAtRound = 0;

    const runAgentTurn = async (
      round: number,
      agent: AgentId,
      settlementMode: boolean,
    ): Promise<TurnTrace> => {
      signal?.throwIfAborted();
      this.emit({ type: 'turn_start', round, maxRounds, agent, isSettlement: settlementMode || undefined });

      const provider = agent === 'A' ? this.options.providerA : this.options.providerB;
      const temperature = agent === 'A' ? tempA : tempB;
      const privateContext =
        agent === 'A' ? this.options.privateContextA : this.options.privateContextB;
      const assignedPosition = agent === 'A' ? this.options.positionA : this.options.positionB;
      const opponentPosition = agent === 'A' ? this.options.positionB : this.options.positionA;
      const usageBucket = agent === 'A' ? usageA : usageB;

      const useCompact = compactLedger && (round >= 2 || settlementMode);
      const baseMessages: ChatMessage[] = buildCrossExamMessages(
        agent,
        round,
        maxRounds,
        this.options.preset,
        {
          question: this.options.question,
          sharedContext: this.options.sharedContext,
          privateContext,
          assignedPosition,
          opponentPosition,
        },
        ledger,
        { settlementMode, compactLedger: useCompact },
      );

      const attempts: TurnAttemptTrace[] = [];
      const appliedOperations: AppliedOperationRecord[] = [];
      let gateExhausted = false;
      let finalStanceSummary = '';
      const turnUsage = emptyUsage();
      let turnLatencyMs = 0;
      let latestGateFeedback: string | undefined;

      const maxAttempts = 1 + maxGateRetries;

      for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        signal?.throwIfAborted();
        const attemptMessages = appendFeedbackToLastUserMessage(baseMessages, latestGateFeedback);
        const result = await provider.generateStructured({
          messages: attemptMessages,
          schema: RoundTurnOutputSchema,
          schemaName: 'RoundTurnOutput',
          schemaHint: ROUND_TURN_SCHEMA_HINT,
          temperature,
          maxTokens: this.options.maxTokens,
          maxFormatRetries,
          signal,
        });

        signal?.throwIfAborted();
        addUsage(usageBucket, result.usage);
        addUsage(turnUsage, result.usage);
        turnLatencyMs += result.latencyMs;
        totalFormatRetries += result.formatRetries;

        const gate = evaluateAntiSycophancyGate(result.data, {
          round,
          agent,
          ledger,
          settlementMode,
        });

        attempts.push({
          attempt,
          stanceSummary: result.data.stanceSummary,
          operations: result.data.operations,
          gate,
          usage: result.usage,
          latencyMs: result.latencyMs,
          formatRetries: result.formatRetries,
          reasoningChars: result.reasoningContent?.length,
          ...(result.data.unaddressedCruxNote
            ? { unaddressedCruxNote: result.data.unaddressedCruxNote }
            : {}),
        });

        finalStanceSummary = result.data.stanceSummary;

        if (gate.passed) {
          for (const op of result.data.operations) {
            const applied = ledger.applyOperation(agent, round, op);
            appliedOperations.push(applied);
          }
          break;
        }

        totalGateRejections++;
        totalBlockedConcessions += gate.blockedConcessions;

        this.emit({
          type: 'gate_rejected',
          round,
          agent,
          attempt,
          maxAttempts,
          evaluation: gate,
        });

        if (attempt < maxAttempts) {
          latestGateFeedback = formatGateFeedback(gate);
        } else {
          // Exhausted retries: strictly commit only individually valid operations
          // so ClaimLedger invariants are never corrupted, and block CONCEDE operations
          // when PREMATURE_AGREEMENT fired so an agent cannot capitulate by exhausting retries.
          gateExhausted = true;
          gateExhaustedTurns++;
          const hasPrematureAgreement = gate.violations.some(
            (v) => v.code === 'PREMATURE_AGREEMENT',
          );
          let droppedCount = gate.rejectedOperationIndices.length;
          for (const idx of gate.validOperationIndices) {
            const op = result.data.operations[idx];
            if (!op) continue;
            if (hasPrematureAgreement && op.op === 'CONCEDE') {
              droppedCount++;
              continue;
            }
            const applied = ledger.applyOperation(agent, round, op);
            appliedOperations.push(applied);
          }
          this.emit({
            type: 'gate_exhausted',
            round,
            agent,
            keptOperations: appliedOperations.length,
            droppedOperations: droppedCount,
          });
        }
      }

      this.emit({
        type: 'turn_committed',
        round,
        agent,
        stanceSummary: finalStanceSummary,
        operations: appliedOperations,
        usage: turnUsage,
        latencyMs: turnLatencyMs,
      });

      return {
        round,
        agent,
        attempts,
        appliedOperations,
        gateExhausted,
      };
    };

    for (let round = 1; round <= maxRounds; round++) {
      signal?.throwIfAborted();
      stoppedAtRound = round;
      this.emit({ type: 'round_start', round, maxRounds });

      const turns: TurnTrace[] = [];
      let newAssertsInRound = 0;
      let newChallengesInRound = 0;
      let resolvedOpsInRound = 0;

      for (const agent of ['A', 'B'] as const satisfies readonly AgentId[]) {
        const turn = await runAgentTurn(round, agent, false);
        for (const op of turn.appliedOperations) {
          if (op.op === 'ASSERT') newAssertsInRound++;
          if (op.op === 'CHALLENGE') newChallengesInRound++;
          if (op.op === 'CONCEDE' || op.op === 'REVISE' || op.op === 'DEFEND') {
            resolvedOpsInRound++;
          }
        }
        turns.push(turn);
      }

      const convergence = checkConvergence({
        round,
        maxRounds,
        newAssertsInRound,
        newChallengesInRound,
        resolvedOpsInRound,
        consecutiveStagnantRounds,
        ledger,
      });
      consecutiveStagnantRounds = convergence.nextConsecutiveStagnantRounds;

      rounds.push({
        round,
        turns,
        newAsserts: newAssertsInRound,
        newChallenges: newChallengesInRound,
        openChallengesAtEnd: ledger.getOpenChallenges().length,
        consecutiveStagnantRounds,
      });

      if (convergence.shouldStop && convergence.reason && convergence.summary) {
        convergenceReason = convergence.reason;
        convergenceSummary = convergence.summary;
        const willRunSettlement =
          settlementPhase &&
          convergenceReason === 'MAX_ROUNDS_REACHED' &&
          ledger.getOpenChallenges().length > 0;
        if (!willRunSettlement) {
          this.emit({
            type: 'convergence_triggered',
            round,
            reason: convergenceReason,
            summary: convergenceSummary,
          });
        }
        break;
      }
    }

    // -------------------------------------------------------------------------
    // Phase 1B — Optional Closing Settlement Round (eliminates last-word ambush)
    // -------------------------------------------------------------------------
    if (
      settlementPhase &&
      convergenceReason === 'MAX_ROUNDS_REACHED' &&
      ledger.getOpenChallenges().length > 0
    ) {
      signal?.throwIfAborted();
      const settlementRound = rounds.length + 1;
      stoppedAtRound = settlementRound;
      this.emit({
        type: 'round_start',
        round: settlementRound,
        maxRounds,
        isSettlement: true,
      });

      const settlementTurns: TurnTrace[] = [];
      for (const agent of ['A', 'B'] as const satisfies readonly AgentId[]) {
        if (ledger.getOpenChallengesTargeting(agent).length === 0) continue;
        const turn = await runAgentTurn(settlementRound, agent, true);
        settlementTurns.push(turn);
      }

      const openAtEnd = ledger.getOpenChallenges().length;
      rounds.push({
        round: settlementRound,
        isSettlement: true,
        turns: settlementTurns,
        newAsserts: 0,
        newChallenges: 0,
        openChallengesAtEnd: openAtEnd,
        consecutiveStagnantRounds,
      });

      convergenceReason = 'SETTLEMENT_COMPLETED';
      convergenceSummary =
        openAtEnd === 0
          ? `Closing Settlement Round (${settlementRound}) resolved all remaining open challenges with 0 new attacks.`
          : `Closing Settlement Round (${settlementRound}) completed with ${openAtEnd} open challenge(s) still unaddressed.`;
      this.emit({
        type: 'convergence_triggered',
        round: settlementRound,
        reason: convergenceReason,
        summary: convergenceSummary,
      });
    }

    // -------------------------------------------------------------------------
    // Phase 2 — Deterministic Telemetry & Verdict Finalization
    // -------------------------------------------------------------------------
    this.emit({
      type: 'phase_start',
      phase: 2,
      label: 'Artifact Compilation (Deterministic Ledger Analysis)',
    });

    const finalLedger = ledger.snapshot();
    const verdictStatus = determineVerdictStatus(finalLedger);
    const totalUsage = emptyUsage();
    addUsage(totalUsage, usageA);
    addUsage(totalUsage, usageB);

    const claims = finalLedger.claims;
    const challenges = finalLedger.challenges;

    const telemetry: DeliberationTelemetry = {
      roundsExecuted: rounds.length,
      maxRounds,
      totalClaims: claims.length,
      activeClaims: claims.filter((c) => c.status === 'active').length,
      revisedClaims: claims.filter((c) => c.status === 'revised').length,
      concededClaims: claims.filter((c) => c.status === 'conceded').length,
      unverifiedClaims: claims.filter((c) => !c.verified && c.status !== 'conceded').length,
      totalChallenges: challenges.length,
      openChallenges: challenges.filter((ch) => ch.status === 'open').length,
      concededChallenges: challenges.filter((ch) => ch.status === 'conceded').length,
      revisedChallenges: challenges.filter((ch) => ch.status === 'revised').length,
      rebuttedChallenges: challenges.filter((ch) => ch.status === 'rebutted').length,
      gateRejections: totalGateRejections,
      blockedConcessions: totalBlockedConcessions,
      gateExhaustedTurns,
      formatRetries: totalFormatRetries,
      durationMs: Date.now() - startTime,
      tokenUsage: {
        agentA: usageA,
        agentB: usageB,
        total: totalUsage,
      },
    };

    this.emit({
      type: 'complete',
      verdictStatus,
      telemetry,
    });

    const trimmedPositionA = this.options.positionA?.trim();
    const trimmedPositionB = this.options.positionB?.trim();

    return {
      schemaVersion: '0.1.0',
      runId,
      timestamp,
      question: this.options.question,
      preset: this.options.preset.name,
      models: {
        agentA: this.options.providerA.modelName,
        agentB: this.options.providerB.modelName,
      },
      config: {
        maxRounds,
        maxGateRetries,
        settlementPhase,
        compactLedger,
        ...(trimmedPositionA || trimmedPositionB
          ? {
              positions: {
                ...(trimmedPositionA ? { A: trimmedPositionA } : {}),
                ...(trimmedPositionB ? { B: trimmedPositionB } : {}),
              },
            }
          : {}),
        hasSharedContext: Boolean(this.options.sharedContext?.trim()),
        hasPrivateContextA: Boolean(this.options.privateContextA?.trim()),
        hasPrivateContextB: Boolean(this.options.privateContextB?.trim()),
      },
      blindDrafts: {
        A: blindDraftA,
        B: blindDraftB,
      },
      rounds,
      convergence: {
        reason: convergenceReason,
        stoppedAtRound,
        summary: convergenceSummary,
      },
      verdictStatus,
      finalLedger,
      telemetry,
    };
  }
}
