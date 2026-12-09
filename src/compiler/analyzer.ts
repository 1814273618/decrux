import { determineVerdictStatus } from '../protocol/convergence.js';
import type { Challenge, Claim, DeliberationTrace, FlawType } from '../protocol/schema.js';
import type { CompiledDecision, CruxEntry, KilledClaimEntry } from './types.js';

type ExperimentLanguage = 'en' | 'zh';

function selectExperimentLanguage(question: string): ExperimentLanguage {
  // Deterministic, dependency-free heuristic: any Han character in the user
  // question makes the compiler emit Chinese checklist text, while embedded
  // English technical names (e.g. Postgres, SKIP LOCKED, RAG) are preserved.
  return /[\u3400-\u9fff]/u.test(question) ? 'zh' : 'en';
}

function suggestExperiment(
  flawType: FlawType | 'unverified_assumption',
  claim: Claim,
  challenge?: Challenge,
  language: ExperimentLanguage = 'en',
): string {
  const englishAssumptionHint = claim.assumptions.length > 0
    ? ` Validate assumption: "${claim.assumptions[0]}".`
    : '';
  const chineseAssumptionHint = claim.assumptions.length > 0
    ? `验证假设：“${claim.assumptions[0]}”。`
    : '';

  if (language === 'zh') {
    switch (flawType) {
      case 'factual':
        return `运行可复现基准测试，或检查一手来源/遥测数据，验证 ${claim.id} 背后的事实主张。${chineseAssumptionHint}`;
      case 'edge_case':
        return `编写定向故障注入/边界测试，复现 ${challenge?.id ?? claim.id} 中的场景并测量失败行为。${chineseAssumptionHint}`;
      case 'assumption':
        return `收集生产/工作负载的实证数据，确认或证伪 ${claim.id} 的核心前提。${chineseAssumptionHint}`;
      case 'tradeoff':
        return `量化 SLA、成本和团队交付速度阈值，判断 ${claim.id} 相对替代方案何时成立或失效。${chineseAssumptionHint}`;
      case 'logical':
        return `追踪 ${claim.id} 与 ${challenge?.id ?? '反方主张'} 的端到端因果/状态机不变量，解决逻辑矛盾。${chineseAssumptionHint}`;
      case 'unverified_assumption':
        return `收集具体证据或运行限时 spike，替换 ${claim.id} 的 [UNVERIFIED] 状态。${chineseAssumptionHint}`;
    }
  }

  switch (flawType) {
    case 'factual':
      return `Run a reproducible benchmark or inspect primary source/telemetry to verify the factual claim behind ${claim.id}.${englishAssumptionHint}`;
    case 'edge_case':
      return `Write a targeted fault-injection / boundary test reproducing the scenario in ${challenge?.id ?? claim.id} and measure failure behavior.${englishAssumptionHint}`;
    case 'assumption':
      return `Collect empirical production/workload data to confirm or falsify the core premise of ${claim.id}.${englishAssumptionHint}`;
    case 'tradeoff':
      return `Quantify the explicit SLA, cost, and team-velocity thresholds where ${claim.id} wins vs loses against the alternative.${englishAssumptionHint}`;
    case 'logical':
      return `Trace the end-to-end causal/state-machine invariant for ${claim.id} against ${challenge?.id ?? 'the counter-claim'} to resolve the logical contradiction.`;
    case 'unverified_assumption':
      return `Gather concrete evidence or run a time-boxed spike to replace [UNVERIFIED] status on ${claim.id}.${englishAssumptionHint}`;
  }
}

function buildCruxMatrix(
  claims: Claim[],
  challenges: Challenge[],
  language: ExperimentLanguage,
  maxCruxes = 3,
): CruxEntry[] {
  const claimMap = new Map(claims.map((c) => [c.id, c]));
  const liveClaims = claims.filter((c) => c.status !== 'conceded');
  const cruxes: CruxEntry[] = [];
  const usedClaimIds = new Set<string>();

  // Priority 1 & 2: Unresolved disputes on live claims (open first, then rebutted).
  const unresolvedChallenges = challenges
    .filter((ch) => {
      const target = claimMap.get(ch.targetClaimId);
      return target !== undefined && target.status !== 'conceded' && (ch.status === 'open' || ch.status === 'rebutted');
    })
    .sort((a, b) => {
      // Open disputes outrank rebutted disputes; higher-confidence target claims outrank lower.
      const statusWeight = (s: Challenge['status']) => (s === 'open' ? 2 : 1);
      const diff = statusWeight(b.status) - statusWeight(a.status);
      if (diff !== 0) return diff;
      const confA = claimMap.get(a.targetClaimId)?.confidence ?? 0;
      const confB = claimMap.get(b.targetClaimId)?.confidence ?? 0;
      return confB - confA;
    });

  for (const ch of unresolvedChallenges) {
    if (cruxes.length >= maxCruxes) break;
    if (usedClaimIds.has(ch.targetClaimId)) continue;
    const target = claimMap.get(ch.targetClaimId);
    if (!target) continue;

    usedClaimIds.add(target.id);
    const sameClaimChallenges = unresolvedChallenges.filter(
      (other) => other.targetClaimId === target.id,
    );

    const rebuttalSuffix =
      language === 'zh'
        ? `（反驳：${ch.resolution?.detail ?? ''}）`
        : ` (Rebuttal: ${ch.resolution?.detail ?? ''})`;
    const claimSideSummary =
      ch.status === 'rebutted' && ch.resolution?.detail
        ? `${target.id}: ${target.statement}${rebuttalSuffix}`
        : `${target.id}: ${target.statement}`;
    const challengeSideSummary = `${ch.id} (${ch.flawType}): ${ch.argument}`;

    const agentAPosition =
      target.author === 'A' ? claimSideSummary : challengeSideSummary;
    const agentBPosition =
      target.author === 'B' ? claimSideSummary : challengeSideSummary;

    cruxes.push({
      cruxId: `CRUX-${cruxes.length + 1}`,
      claimId: target.id,
      claimAuthor: target.author,
      claimStatement: target.statement,
      flawType: ch.flawType,
      status: ch.status === 'open' ? 'open_dispute' : 'rebutted_dispute',
      agentAPosition,
      agentBPosition,
      decisiveExperiment: suggestExperiment(ch.flawType, target, ch, language),
      relatedChallengeIds: sameClaimChallenges.map((c) => c.id),
    });
  }

  // Priority 3: If converged (or fewer than 3 unresolved disputes), surface the pivotal
  // unverified or revised surviving claims whose assumptions govern the decision.
  if (cruxes.length === 0) {
    const candidateLive = [...liveClaims]
      .filter((c) => !usedClaimIds.has(c.id))
      .sort((a, b) => {
        const score = (c: Claim) =>
          (c.verified ? 0 : 3) + (c.status === 'revised' ? 2 : 0) + c.confidence;
        return score(b) - score(a);
      });

    for (const claim of candidateLive) {
      if (cruxes.length >= maxCruxes) break;
      usedClaimIds.add(claim.id);
      const related = challenges.filter((ch) => ch.targetClaimId === claim.id);
      const lastRevisedCh = related.find((ch) => ch.status === 'revised');
      const flawType: CruxEntry['flawType'] =
        lastRevisedCh?.flawType ?? (!claim.verified ? 'unverified_assumption' : 'assumption');

      const ownerSummary = `${claim.id}${claim.verified ? '' : ' [UNVERIFIED]'}: ${claim.statement}`;
      const peerSummary =
        language === 'zh'
          ? lastRevisedCh
            ? `曾通过 ${lastRevisedCh.id}（${lastRevisedCh.flawType}）提出质疑；修订后已收敛。`
            : '无剩余正式质疑；该假设仍决定最终结论是否成立。'
          : lastRevisedCh
            ? `Challenged via ${lastRevisedCh.id} (${lastRevisedCh.flawType}); settled after revision.`
            : 'No remaining formal challenge; assumption still governs final validity.';

      cruxes.push({
        cruxId: `CRUX-${cruxes.length + 1}`,
        claimId: claim.id,
        claimAuthor: claim.author,
        claimStatement: claim.statement,
        flawType,
        status: 'key_assumption',
        agentAPosition: claim.author === 'A' ? ownerSummary : peerSummary,
        agentBPosition: claim.author === 'B' ? ownerSummary : peerSummary,
        decisiveExperiment: suggestExperiment(flawType, claim, lastRevisedCh, language),
        relatedChallengeIds: related.map((r) => r.id),
      });
    }
  }

  return cruxes;
}

/**
 * Deterministically compiles a DeliberationTrace into structured decision data
 * without any additional LLM hallucination risk.
 */
export function analyzeDeliberation(trace: DeliberationTrace): CompiledDecision {
  const { claims, challenges } = trace.finalLedger;
  const experimentLanguage = selectExperimentLanguage(trace.question);
  const challengeMap = new Map(challenges.map((ch) => [ch.id, ch]));
  const verdictStatus = determineVerdictStatus(trace.finalLedger);

  const survivedClaims = claims.filter((c) => c.status !== 'conceded');
  const killedClaims: KilledClaimEntry[] = claims
    .filter((c) => c.status === 'conceded')
    .map((claim) => ({
      claim,
      falsifierChallenge: claim.concession
        ? challengeMap.get(claim.concession.falsifierChallengeId)
        : undefined,
      whatChanged: claim.concession?.whatChanged ?? '(no reason recorded)',
      roundConceded: claim.concession?.round ?? 0,
    }));

  const cruxMatrix = buildCruxMatrix(claims, challenges, experimentLanguage, 3);

  const openChallenges = challenges.filter((ch) => ch.status === 'open');
  const rebuttedChallenges = challenges.filter((ch) => {
    const target = claims.find((c) => c.id === ch.targetClaimId);
    return ch.status === 'rebutted' && target !== undefined && target.status !== 'conceded';
  });
  const unverifiedLive = survivedClaims.filter((c) => !c.verified);

  const isZh = experimentLanguage === 'zh';

  const verdictSummary = isZh
    ? verdictStatus === 'CONVERGED'
      ? `审议在 ${trace.telemetry.roundsExecuted} 轮内达成 **CONVERGED**（${trace.convergence.reason}）：${survivedClaims.length} 条论点经受住交叉质询（其中 ${trace.telemetry.revisedClaims} 条经修订），${killedClaims.length} 条论点被正式证伪并撤回，无未决分歧。`
      : `审议在 ${trace.telemetry.roundsExecuted} 轮后结束于 **UNRESOLVED_SPLIT**（${trace.convergence.reason}）：在 ${survivedClaims.length} 条幸存论点上仍存在 ${openChallenges.length} 条未回应质疑与 ${rebuttedChallenges.length} 条已反驳但未收敛分歧。请勿视为共识——拍板前请先验证下方 Crux Matrix 中的关键分歧。`
    : verdictStatus === 'CONVERGED'
      ? `Deliberation reached **CONVERGED** status in ${trace.telemetry.roundsExecuted} round(s) (${trace.convergence.reason}). ${survivedClaims.length} claim(s) survived cross-examination (${trace.telemetry.revisedClaims} revised) and ${killedClaims.length} claim(s) were formally falsified and conceded, with zero unresolved disputes remaining.`
      : `Deliberation ended in **UNRESOLVED_SPLIT** after ${trace.telemetry.roundsExecuted} round(s) (${trace.convergence.reason}). ${openChallenges.length} open challenge(s) and ${rebuttedChallenges.length} defended-but-contested dispute(s) remain across ${survivedClaims.length} surviving claim(s). Do not treat this as consensus — resolve the Crux Matrix items below before committing.`;

  const openRisks: string[] = [];
  for (const ch of openChallenges) {
    openRisks.push(
      isZh
        ? `未回应质疑 ${ch.id}（${ch.flawType}），由 Agent ${ch.author} 针对 ${ch.targetClaimId} 提出：${ch.argument}`
        : `Unaddressed challenge ${ch.id} (${ch.flawType}) by Agent ${ch.author} against ${ch.targetClaimId}: ${ch.argument}`,
    );
  }
  for (const ch of rebuttedChallenges) {
    openRisks.push(
      isZh
        ? `${ch.targetClaimId} 上经由 ${ch.id}（${ch.flawType}）的分歧尚未收敛：Agent ${ch.author} 发起质疑，论点提出方已反驳但双方未达成一致。`
        : `Unresolved clash on ${ch.targetClaimId} via ${ch.id} (${ch.flawType}): Agent ${ch.author} challenged and owner rebutted without mutual convergence.`,
    );
  }
  for (const claim of unverifiedLive) {
    openRisks.push(
      isZh
        ? `幸存论点 ${claim.id}（Agent ${claim.author}，conf=${claim.confidence.toFixed(2)}）仍标记为 [UNVERIFIED]——未提供实证或一手证据。`
        : `Surviving claim ${claim.id} (Agent ${claim.author}, conf=${claim.confidence.toFixed(2)}) is tagged [UNVERIFIED] — no supporting evidence was supplied.`,
    );
  }
  if (trace.telemetry.gateExhaustedTurns > 0) {
    openRisks.push(
      isZh
        ? `共有 ${trace.telemetry.gateExhaustedTurns} 个回合耗尽了反互吹门控重试次数；为保护账本一致性，不合规操作已被丢弃。`
        : `${trace.telemetry.gateExhaustedTurns} turn(s) exhausted Anti-Sycophancy Gate retries; non-compliant operations were dropped to protect ledger integrity.`,
    );
  }

  const nextSteps: string[] = [];
  for (const crux of cruxMatrix) {
    nextSteps.push(`[${crux.cruxId} / ${crux.claimId}] ${crux.decisiveExperiment}`);
  }
  if (unverifiedLive.length > 0) {
    nextSteps.push(
      isZh
        ? `为 [UNVERIFIED] 论点补充一手证据或基准数据：${unverifiedLive.map((c) => c.id).join(', ')}。`
        : `Attach primary evidence or benchmarks for [UNVERIFIED] claim(s): ${unverifiedLive.map((c) => c.id).join(', ')}.`,
    );
  }
  if (verdictStatus === 'UNRESOLVED_SPLIT') {
    nextSteps.push(
      isZh
        ? '收集上述实证/压测数据后，通过 `--context` 传入并跑一轮定向 decrux 复议以消解核心分歧。'
        : 'Run a targeted follow-up decrux session with empirical spike/benchmark results passed via `--context` to settle the split.',
    );
  } else {
    nextSteps.push(
      isZh
        ? '将本决策文档随 PR / RFC 一并提交入库，并写明会触发重新评审的证伪条件。'
        : 'Commit this decision record alongside the PR/RFC and record any falsification trigger that would reopen the decision.',
    );
  }

  return {
    verdictStatus,
    verdictSummary,
    cruxMatrix,
    survivedClaims,
    killedClaims,
    openRisks,
    nextSteps,
    telemetry: trace.telemetry,
  };
}
