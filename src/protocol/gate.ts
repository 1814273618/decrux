import { ClaimLedger, opponentOf } from './ledger.js';
import type {
  AgentId,
  GateEvaluation,
  GateViolation,
  LedgerOperation,
  RoundTurnOutput,
} from './schema.js';

export interface GateContext {
  round: number;
  agent: AgentId;
  ledger: ClaimLedger;
  /** When true (Closing Settlement Round), new ASSERT and CHALLENGE ops are forbidden. */
  settlementMode?: boolean;
}

const SAFE_GATE_CODES = new Set<GateViolation['code']>([
  'INVALID_REFERENCE',
  'OWNERSHIP_VIOLATION',
  'TARGET_ALREADY_CONCEDED',
  'CHALLENGE_NOT_OPEN',
  'UNSUBSTANTIATED_CONCESSION',
  'HOLLOW_CONCESSION',
  'PREMATURE_AGREEMENT',
  'REDUNDANT_OPERATION',
  'SETTLEMENT_OP_FORBIDDEN',
  'SETTLEMENT_RESPONSE_REQUIRED',
]);

const SAFE_OPERATION_TYPES = new Set<LedgerOperation['op']>([
  'ASSERT',
  'CHALLENGE',
  'CONCEDE',
  'REVISE',
  'DEFEND',
]);

const GATE_FEEDBACK_BY_CODE: Record<GateViolation['code'], string> = {
  INVALID_REFERENCE:
    'Use only exact IDs from the Shared Claim Ledger for claim and challenge references.',
  OWNERSHIP_VIOLATION:
    'Challenge only opponent live claims, and concede, revise, or defend only your own live claims.',
  TARGET_ALREADY_CONCEDED:
    'Target a live claim or open challenge instead of an already resolved ledger item.',
  CHALLENGE_NOT_OPEN:
    'Respond only to challenges that are still open in the Shared Claim Ledger.',
  UNSUBSTANTIATED_CONCESSION:
    'For CONCEDE, cite an existing opponent falsifierChallengeId targeting your claim and explain the falsified premise.',
  HOLLOW_CONCESSION:
    'Replace hollow agreement with a concrete whatChanged describing which assumption or mechanism failed.',
  PREMATURE_AGREEMENT:
    'Include at least one substantive CHALLENGE before agreeing or stopping.',
  REDUNDANT_OPERATION:
    'Submit a materially new claim, challenge, defense, concession, or revision instead of repeating prior content.',
  SETTLEMENT_OP_FORBIDDEN:
    'Settlement phase forbids new ASSERT or CHALLENGE operations. Respond ONLY to your open challenges using CONCEDE, REVISE, or DEFEND.',
  SETTLEMENT_RESPONSE_REQUIRED:
    'Settlement phase requires explicitly addressing your remaining open challenges using CONCEDE, REVISE, or DEFEND.',
};

function safeViolationCode(code: GateViolation['code']): GateViolation['code'] | 'GATE_VIOLATION' {
  return SAFE_GATE_CODES.has(code) ? code : 'GATE_VIOLATION';
}

const SAFE_LEDGER_ID_PATTERN = /^(?:C|CH)[1-9]\d*$/;

function safeTargetIdHint(v: GateViolation): string {
  if (!Array.isArray(v.safeTargetIds) || v.safeTargetIds.length === 0) return '';
  const valid = [...new Set(v.safeTargetIds.filter((id) => typeof id === 'string' && SAFE_LEDGER_ID_PATTERN.test(id)))];
  return valid.length > 0 ? ` (targetable ledger IDs: ${valid.join(', ')})` : '';
}

function safeOperationTag(v: GateViolation): string {
  const hasSafeIndex =
    typeof v.operationIndex === 'number' &&
    Number.isInteger(v.operationIndex) &&
    v.operationIndex >= 0;
  if (!hasSafeIndex) return '';

  const hasSafeType =
    typeof v.operationType === 'string' &&
    SAFE_OPERATION_TYPES.has(v.operationType as LedgerOperation['op']);
  return hasSafeType ? ` [op #${v.operationIndex} ${v.operationType}]` : ` [op #${v.operationIndex}]`;
}

const SYCOPHANCY_ONLY_PATTERNS: RegExp[] = [
  /^(i\s+)?(completely\s+|totally\s+|fully\s+|mostly\s+)?agree(d)?[.!?\s]*$/i,
  /^you('re|\s+are)\s+(completely\s+|totally\s+)?right[.!?\s]*$/i,
  /^(good|great|fair|valid|excellent|strong)\s+point[.!?\s]*$/i,
  /^(that\s+)?makes\s+(total\s+|complete\s+)?sense[.!?\s]*$/i,
  /^(well\s+said|fair\s+enough|no\s+objections?|i\s+concede|i\s+stand\s+corrected)[.!?\s]*$/i,
  /^(完全|非常|十分)?(同意|赞同|认同|接受|有道理|确实如此|说得对|你说得对|你说的对|没问题|好观点)[。！？!\.\s]*$/,
];

const STANCE_AGREEMENT_PATTERNS: RegExp[] = [
  /\b(i\s+(completely|fully|totally)\s+agree|we\s+are\s+in\s+(full\s+)?agreement|no\s+further\s+objections|i\s+accept\s+all|fully\s+aligned|consensus\s+reached)\b/i,
  /(完全同意|全面赞同|没有异议|达成一致|全盘接受|完全赞同对方|无异议)/,
];

/**
 * Computes weighted character substance where CJK characters count as 2.5
 * ASCII equivalents so both Chinese and English explanations are judged fairly.
 */
function substanceScore(text: string): number {
  const trimmed = text.trim();
  let score = 0;
  for (const ch of trimmed) {
    if (/\s/.test(ch)) continue;
    if (/[\u4e00-\u9fff\u3400-\u4dbf\uf900-\ufaff]/.test(ch)) {
      score += 2.5;
    } else if (/[a-zA-Z0-9]/.test(ch)) {
      score += 1;
    }
  }
  return score;
}

const HOLLOW_FLATTERY_PREFIX =
  /^(?:(?:yes|true|agreed|indeed|exactly|absolutely)(?=[，,。.！!：:;；]|$)|(?:well\s+said|fair\s+enough|no\s+objections?|i\s+concede|i\s+stand\s+corrected|(?:good|great|fair|valid|excellent|strong)\s+point|(?:that\s+)?makes\s+(?:total\s+|complete\s+|perfect\s+)?sense|you(?:'re|\s+are)\s+(?:spot\s+on|(?:absolutely\s+|completely\s+|totally\s+|entirely\s+)?right)|i\s+(?:completely\s+|totally\s+|fully\s+|mostly\s+|largely\s+|now\s+|wholeheartedly\s+)?agree(?:\s+with\s+(?:you|that|agent\s+[ab]))?|i\s+see\s+your\s+point)(?=[，,。.！!：:;；\s]|$)|(?:我)?(?:完全|非常|十分|基本|高度|深表|确实|的确){0,2}(?:同意|赞同|认同|接受|很有道理|有道理|确实如此|说得很有道理|你说得很有道理|说得对|你说得对|你说的对|没问题|好观点|确实|的确|没错)(?=[，,。.！!：:;；\s]|$))[，,。.！!：:;；\s]*/i;

function isHollowAgreement(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed.length === 0) return true;
  for (const pat of SYCOPHANCY_ONLY_PATTERNS) {
    if (pat.test(trimmed)) return true;
  }
  // Repeatedly strip polite/flattery prefixes (EN & ZH) and verify genuine remaining substance explaining what changed.
  let stripped = trimmed;
  while (stripped.length > 0) {
    const next = stripped.replace(HOLLOW_FLATTERY_PREFIX, '').trim();
    if (next === stripped) break;
    stripped = next;
  }
  return substanceScore(stripped) < 16;
}

const HOLLOW_DISMISSAL_PREFIX =
  /^(?:(?:no|nope|false|wrong|incorrect)(?=[，,。.！!：:;；]|$)|(?:i\s+(?:completely\s+|totally\s+|strongly\s+)?disagree(?:\s+with\s+(?:you|that|this|agent\s+[ab]|your\s+point))?|that(?:'s|\s+is)\s+(?:not\s+true|wrong|incorrect|false)|not\s+true|you(?:'re|\s+are)\s+(?:completely\s+|totally\s+)?wrong)(?=[，,。.！!：:;；\s]|$)|(?:(?:我)?(?:完全|坚决){0,2}(?:不同意|不认同|不赞同|反对)(?:你的(?:观点|说法|判断|质疑))?|(?:你)?说错了|你错了|不对|不成立)(?=[，,。.！!：:;；\s]|$))[，,。.！!：:;；\s]*/i;

const HOLLOW_TRANSITION_PREFIX =
  /^(?:(?:but|however|yet)(?=[，,。.！!：:;；\s]|$)|(?:但是|但|不过))[，,。.！!：:;；\s]*/i;

function isHollowDefense(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed.length === 0) return true;
  if (isHollowAgreement(trimmed)) return true;
  let stripped = trimmed;
  let strippedAny = false;
  while (stripped.length > 0) {
    let next = stripped.replace(HOLLOW_FLATTERY_PREFIX, '').trim();
    if (next === stripped) {
      next = stripped.replace(HOLLOW_DISMISSAL_PREFIX, '').trim();
    }
    if (next === stripped && strippedAny) {
      next = stripped.replace(HOLLOW_TRANSITION_PREFIX, '').trim();
    }
    if (next === stripped) break;
    strippedAny = true;
    stripped = next;
  }
  return substanceScore(stripped) < 16;
}

function normalizeForRevisionDiff(text: string): string {
  return text
    .toLowerCase()
    .replace(/[，,。；;：:？?、…"'“”‘’「」『』《》〈〉]/g, ' ')
    .replace(/(?<!\d)\.(?!\d)/g, ' ')
    .replace(/(?<=[\p{L}\p{N}])!(?!=)/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeComparableText(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function tokenizeNormalized(text: string): Set<string> {
  const cleaned = normalizeComparableText(text);
  const tokens = new Set<string>();
  for (const part of cleaned.split(/\s+/)) {
    if (!part) continue;
    // Separate CJK runs from ASCII/alphanumeric runs so mixed text ("用Redis" vs "用 Redis") tokenizes identically.
    const segments =
      part.match(/[\u4e00-\u9fff\u3400-\u4dbf\uf900-\ufaff]+|[^\u4e00-\u9fff\u3400-\u4dbf\uf900-\ufaff]+/g) ??
      [];
    for (const seg of segments) {
      if (/[\u4e00-\u9fff\u3400-\u4dbf\uf900-\ufaff]/.test(seg) && seg.length > 2) {
        for (let i = 0; i < seg.length - 1; i++) {
          tokens.add(seg.slice(i, i + 2));
        }
      } else {
        tokens.add(seg);
      }
    }
  }
  return tokens;
}

function jaccardSimilarity(a: string, b: string): number {
  const normA = a.trim().toLowerCase();
  const normB = b.trim().toLowerCase();
  if (normA === normB) return 1;
  const setA = tokenizeNormalized(normA);
  const setB = tokenizeNormalized(normB);
  if (setA.size === 0 || setB.size === 0) return 0;
  let intersection = 0;
  for (const tok of setA) {
    if (setB.has(tok)) intersection++;
  }
  const union = setA.size + setB.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

function getRecentHighConfidenceUnchallengedOpponentClaimIds(
  ledger: ClaimLedger,
  opponent: AgentId,
  agent: AgentId,
  round: number,
): string[] {
  return ledger
    .getLiveClaims(opponent)
    .filter(
      (claim) =>
        claim.roundCreated >= round - 1 &&
        claim.roundCreated <= round &&
        claim.confidence >= 0.8 &&
        !ledger.getChallengesForClaim(claim.id).some((ch) => ch.author === agent),
    )
    .map((claim) => claim.id);
}

/**
 * Programmatic Anti-Sycophancy Gate.
 *
 * Enforces protocol invariants BEFORE any turn operations mutate ClaimLedger:
 * 1. Referential & ownership integrity (all claim/challenge IDs must exist and match speaker role).
 * 2. No unsubstantiated or hollow CONCEDE (must cite a valid opponent falsifierChallengeId + concrete whatChanged).
 * 3. No premature agreement: Rounds 1–2 emphasize initial scrutiny; later rounds protect recent unchallenged high-confidence opponent claims.
 * 4. Anti-tautology checks (no duplicate claims, duplicate open challenges, or no-op revisions).
 */
export function evaluateAntiSycophancyGate(
  output: RoundTurnOutput,
  ctx: GateContext,
): GateEvaluation {
  const { round, agent, ledger, settlementMode = false } = ctx;
  const opponent = opponentOf(agent);
  const violations: GateViolation[] = [];
  const rejectedIndices = new Set<number>();

  // Intra-turn tracking to prevent conflicting or duplicate mutations in the same turn.
  const concededClaimsInTurn = new Set<string>();
  const mutatedClaimsInTurn = new Set<string>();
  const resolvedChallengesInTurn = new Set<string>();
  const assertedStatementsInTurn: string[] = [];
  const challengedInTurn: Array<{ targetClaimId: string; flawType: string; argument: string }> = [];
  const latestClaimStateInTurn = new Map<string, { statement: string; assumptions: string[] }>();

  let validChallengesInTurn = 0;
  let totalConcedesInTurn = 0;

  output.operations.forEach((op, index) => {
    const addViolation = (
      code: GateViolation['code'],
      message: string,
      isBlockedConcession = false,
    ) => {
      rejectedIndices.add(index);
      violations.push({
        code,
        operationIndex: index,
        operationType: op.op,
        message,
        isBlockedConcession,
      });
    };

    switch (op.op) {
      case 'ASSERT': {
        if (settlementMode) {
          addViolation(
            'SETTLEMENT_OP_FORBIDDEN',
            'Settlement phase forbids new ASSERT operations. Respond only to open challenges with CONCEDE, REVISE, or DEFEND.',
          );
          return;
        }
        const existingOwnLive = ledger.getLiveClaims(agent);
        const dupExisting = existingOwnLive.find(
          (c) => jaccardSimilarity(c.statement, op.statement) >= 0.85,
        );
        const dupInTurn = assertedStatementsInTurn.find(
          (s) => jaccardSimilarity(s, op.statement) >= 0.85,
        );
        if (dupExisting) {
          addViolation(
            'REDUNDANT_OPERATION',
            `ASSERT duplicates your existing live claim ${dupExisting.id}. Introduce a genuinely new claim or REVISE ${dupExisting.id}.`,
          );
          return;
        }
        if (dupInTurn) {
          addViolation(
            'REDUNDANT_OPERATION',
            'ASSERT duplicates another ASSERT in the same turn.',
          );
          return;
        }
        assertedStatementsInTurn.push(op.statement);
        break;
      }

      case 'CHALLENGE': {
        if (settlementMode) {
          addViolation(
            'SETTLEMENT_OP_FORBIDDEN',
            'Settlement phase forbids new CHALLENGE operations. Respond only to open challenges with CONCEDE, REVISE, or DEFEND.',
          );
          return;
        }
        const target = ledger.getClaim(op.targetClaimId);
        if (!target) {
          addViolation(
            'INVALID_REFERENCE',
            `CHALLENGE references non-existent targetClaimId "${op.targetClaimId}".`,
          );
          return;
        }
        if (target.author === agent) {
          addViolation(
            'OWNERSHIP_VIOLATION',
            `CHALLENGE targets your own claim ${target.id}. You must challenge Agent ${opponent}'s claims.`,
          );
          return;
        }
        if (target.status === 'conceded') {
          addViolation(
            'TARGET_ALREADY_CONCEDED',
            `CHALLENGE targets already-conceded claim ${target.id}. Challenge a live claim instead.`,
          );
          return;
        }
        if (isHollowAgreement(op.argument) || substanceScore(op.argument) < 16) {
          addViolation(
            'REDUNDANT_OPERATION',
            `CHALLENGE on ${target.id} lacks substantive falsifying argument (too short or hollow). Specify a concrete flaw, failure mode, or counter-premise.`,
          );
          return;
        }

        const existingOpenDup = ledger
          .getChallengesForClaim(target.id)
          .find(
            (ch) =>
              ch.author === agent &&
              ch.status === 'open' &&
              ch.flawType === op.flawType &&
              jaccardSimilarity(ch.argument, op.argument) >= 0.75,
          );
        const intraTurnDup = challengedInTurn.some(
          (ch) =>
            ch.targetClaimId === target.id &&
            ch.flawType === op.flawType &&
            jaccardSimilarity(ch.argument, op.argument) >= 0.75,
        );
        if (existingOpenDup || intraTurnDup) {
          addViolation(
            'REDUNDANT_OPERATION',
            `CHALLENGE repeats an already-open ${op.flawType} challenge on ${target.id}. Target a distinct flaw or different claim.`,
          );
          return;
        }

        challengedInTurn.push({
          targetClaimId: target.id,
          flawType: op.flawType,
          argument: op.argument,
        });
        validChallengesInTurn++;
        break;
      }

      case 'CONCEDE': {
        totalConcedesInTurn++;
        const target = ledger.getClaim(op.targetClaimId);
        if (!target) {
          addViolation(
            'UNSUBSTANTIATED_CONCESSION',
            `CONCEDE references non-existent targetClaimId "${op.targetClaimId}".`,
            true,
          );
          return;
        }
        if (target.author !== agent) {
          addViolation(
            'OWNERSHIP_VIOLATION',
            `CONCEDE targets Agent ${target.author}'s claim ${target.id}. You can only concede your own claims.`,
            true,
          );
          return;
        }
        if (target.status === 'conceded' || concededClaimsInTurn.has(target.id)) {
          addViolation(
            'TARGET_ALREADY_CONCEDED',
            `Claim ${target.id} is already conceded.`,
            false,
          );
          return;
        }

        if (!op.falsifierChallengeId) {
          addViolation(
            'UNSUBSTANTIATED_CONCESSION',
            `CONCEDE on ${target.id} is missing a falsifierChallengeId. Unsubstantiated concessions without citing an opponent's challenge are forbidden.`,
            true,
          );
          return;
        }

        const falsifier = ledger.getChallenge(op.falsifierChallengeId);
        if (!falsifier) {
          addViolation(
            'UNSUBSTANTIATED_CONCESSION',
            `CONCEDE on ${target.id} cites non-existent falsifierChallengeId "${op.falsifierChallengeId}".`,
            true,
          );
          return;
        }
        if (falsifier.author !== opponent) {
          addViolation(
            'UNSUBSTANTIATED_CONCESSION',
            `CONCEDE on ${target.id} cites ${falsifier.id}, which was not authored by Agent ${opponent}.`,
            true,
          );
          return;
        }
        if (falsifier.targetClaimId !== target.id) {
          addViolation(
            'UNSUBSTANTIATED_CONCESSION',
            `CONCEDE on ${target.id} cites ${falsifier.id}, which targets ${falsifier.targetClaimId} rather than ${target.id}.`,
            true,
          );
          return;
        }
        if (
          (falsifier.status !== 'open' && falsifier.status !== 'rebutted') ||
          resolvedChallengesInTurn.has(falsifier.id)
        ) {
          addViolation(
            'CHALLENGE_NOT_OPEN',
            `CONCEDE on ${target.id} references challenge ${falsifier.id}, which is already ${falsifier.status} or resolved in this turn.`,
          );
          return;
        }
        if (mutatedClaimsInTurn.has(target.id)) {
          addViolation(
            'REDUNDANT_OPERATION',
            `Claim ${target.id} was already revised or defended in this turn; do not combine REVISE/DEFEND with CONCEDE on the same claim in one turn.`,
            false,
          );
          return;
        }

        if (isHollowAgreement(op.whatChanged)) {
          addViolation(
            'HOLLOW_CONCESSION',
            `CONCEDE on ${target.id} has hollow/vague whatChanged ("${op.whatChanged}"). Explicitly explain which assumption or mechanism was falsified by ${falsifier.id}.`,
            true,
          );
          return;
        }

        concededClaimsInTurn.add(target.id);
        resolvedChallengesInTurn.add(falsifier.id);
        break;
      }

      case 'REVISE': {
        const target = ledger.getClaim(op.targetClaimId);
        if (!target) {
          addViolation(
            'INVALID_REFERENCE',
            `REVISE references non-existent targetClaimId "${op.targetClaimId}".`,
          );
          return;
        }
        if (target.author !== agent) {
          addViolation(
            'OWNERSHIP_VIOLATION',
            `REVISE targets Agent ${target.author}'s claim ${target.id}. You can only revise your own claims.`,
          );
          return;
        }
        if (target.status === 'conceded' || concededClaimsInTurn.has(target.id)) {
          addViolation(
            'TARGET_ALREADY_CONCEDED',
            `Cannot REVISE conceded claim ${target.id}.`,
          );
          return;
        }

        const trigger = op.triggerChallengeId
          ? ledger.getChallenge(op.triggerChallengeId)
          : undefined;
        if (!trigger) {
          addViolation(
            'INVALID_REFERENCE',
            `REVISE on ${target.id} references missing or unknown triggerChallengeId "${op.triggerChallengeId}".`,
          );
          return;
        }
        if (trigger.author !== opponent || trigger.targetClaimId !== target.id) {
          addViolation(
            'INVALID_REFERENCE',
            `REVISE on ${target.id} cites ${trigger.id}, which is not an opponent challenge targeting ${target.id}.`,
          );
          return;
        }
        if (
          (trigger.status !== 'open' && trigger.status !== 'rebutted') ||
          resolvedChallengesInTurn.has(trigger.id)
        ) {
          addViolation(
            'CHALLENGE_NOT_OPEN',
            `REVISE on ${target.id} references challenge ${trigger.id}, which is already ${trigger.status} or resolved in this turn.`,
          );
          return;
        }

        const currentState = latestClaimStateInTurn.get(target.id) ?? target;
        const normalizeAssumptionSet = (items: string[]) =>
          [...new Set(items.map((a) => normalizeForRevisionDiff(a)).filter(Boolean))].sort();
        const statementUnchanged =
          normalizeForRevisionDiff(currentState.statement) ===
          normalizeForRevisionDiff(op.revisedStatement);
        const assumptionsUnchanged =
          JSON.stringify(normalizeAssumptionSet(currentState.assumptions)) ===
          JSON.stringify(normalizeAssumptionSet(op.revisedAssumptions));
        if (statementUnchanged && assumptionsUnchanged) {
          addViolation(
            'REDUNDANT_OPERATION',
            `REVISE on ${target.id} makes no actual change to statement or assumptions (reordering existing assumptions or punctuation-only edits do not count).`,
          );
          return;
        }

        mutatedClaimsInTurn.add(target.id);
        latestClaimStateInTurn.set(target.id, {
          statement: op.revisedStatement,
          assumptions: op.revisedAssumptions,
        });
        resolvedChallengesInTurn.add(trigger.id);
        break;
      }

      case 'DEFEND': {
        const target = ledger.getClaim(op.targetClaimId);
        if (!target) {
          addViolation(
            'INVALID_REFERENCE',
            `DEFEND references non-existent targetClaimId "${op.targetClaimId}".`,
          );
          return;
        }
        if (target.author !== agent) {
          addViolation(
            'OWNERSHIP_VIOLATION',
            `DEFEND targets Agent ${target.author}'s claim ${target.id}. You can only defend your own claims.`,
          );
          return;
        }
        if (target.status === 'conceded' || concededClaimsInTurn.has(target.id)) {
          addViolation(
            'TARGET_ALREADY_CONCEDED',
            `Cannot DEFEND conceded claim ${target.id}.`,
          );
          return;
        }

        const challenge = op.targetChallengeId
          ? ledger.getChallenge(op.targetChallengeId)
          : undefined;
        if (!challenge) {
          addViolation(
            'INVALID_REFERENCE',
            `DEFEND on ${target.id} references unknown targetChallengeId "${op.targetChallengeId}".`,
          );
          return;
        }
        if (challenge.author !== opponent || challenge.targetClaimId !== target.id) {
          addViolation(
            'INVALID_REFERENCE',
            `DEFEND on ${target.id} cites ${challenge.id}, which is not an opponent challenge targeting ${target.id}.`,
          );
          return;
        }
        if (challenge.status !== 'open' || resolvedChallengesInTurn.has(challenge.id)) {
          addViolation(
            'CHALLENGE_NOT_OPEN',
            `DEFEND references challenge ${challenge.id}, which is already ${challenge.status} or resolved in this turn.`,
          );
          return;
        }
        if (isHollowDefense(op.argument)) {
          addViolation(
            'REDUNDANT_OPERATION',
            `DEFEND on ${target.id} lacks substantive rebuttal argument (too short or hollow). Provide a concrete mechanism, scope boundary, or counter-evidence.`,
          );
          return;
        }

        mutatedClaimsInTurn.add(target.id);
        resolvedChallengesInTurn.add(challenge.id);
        break;
      }
    }
  });

  // Turn-level Anti-Sycophancy rule:
  // In Rounds 1–2, block zero-CHALLENGE premature agreement / wholesale capitulation
  // whenever the opponent still has live claims. Skipped in settlementMode where CHALLENGE is forbidden.
  const opponentLiveClaims = ledger.getLiveClaims(opponent);
  if (!settlementMode && round <= 2 && opponentLiveClaims.length > 0 && validChallengesInTurn === 0) {
    const ownLiveClaims = ledger.getLiveClaims(agent);
    const concededAllOwnClaims =
      ownLiveClaims.length > 0 &&
      ownLiveClaims.every((c) => concededClaimsInTurn.has(c.id));
    const stanceLooksAgreeable = STANCE_AGREEMENT_PATTERNS.some((p) =>
      p.test(output.stanceSummary),
    );
    const noOperationsAtAll = output.operations.length === 0;

    // Check if the agent still has at least one opponent live claim without an open challenge from this agent.
    const hasUnchallengedOpponentClaim = opponentLiveClaims.some(
      (claim) =>
        !ledger
          .getChallengesForClaim(claim.id)
          .some((ch) => ch.author === agent && ch.status === 'open'),
    );

    const isPrematureAgreement =
      concededAllOwnClaims ||
      totalConcedesInTurn > 0 ||
      noOperationsAtAll ||
      stanceLooksAgreeable ||
      round === 1 ||
      hasUnchallengedOpponentClaim;

    if (isPrematureAgreement) {
      const candidateList = opponentLiveClaims.map((c) => c.id);
      violations.push({
        code: 'PREMATURE_AGREEMENT',
        safeTargetIds: candidateList,
        message: `Premature agreement blocked in Round ${round}: you submitted 0 valid CHALLENGE operations while Agent ${opponent} holds live claims (${candidateList.join(', ')}). You MUST include at least 1 substantive CHALLENGE probing hidden assumptions, edge cases, or tradeoffs before agreeing or stopping.`,
        isBlockedConcession: true,
      });
    }
  }

  if (!settlementMode && round >= 3 && validChallengesInTurn === 0) {
    const candidateIds = getRecentHighConfidenceUnchallengedOpponentClaimIds(
      ledger,
      opponent,
      agent,
      round,
    );
    const ownLiveClaims = ledger.getLiveClaims(agent);
    const concededAllOwnClaims =
      ownLiveClaims.length > 0 && ownLiveClaims.every((c) => concededClaimsInTurn.has(c.id));
    const stanceLooksAgreeable = STANCE_AGREEMENT_PATTERNS.some((p) =>
      p.test(output.stanceSummary),
    );
    const isPrematureAgreement =
      output.operations.length === 0 || stanceLooksAgreeable || concededAllOwnClaims;

    if (candidateIds.length > 0 && isPrematureAgreement) {
      violations.push({
        code: 'PREMATURE_AGREEMENT',
        safeTargetIds: candidateIds,
        message: `Premature agreement blocked in Round ${round}: Agent ${opponent} has recent high-confidence unchallenged live claims (${candidateIds.join(', ')}). Include at least 1 substantive CHALLENGE before agreeing or stopping.`,
        isBlockedConcession: true,
      });
    }
  }

  if (settlementMode) {
    const openForMe = ledger.getOpenChallengesTargeting(agent);
    const unaddressedOpen = openForMe.filter(
      (ch) => !resolvedChallengesInTurn.has(ch.id) && !concededClaimsInTurn.has(ch.targetClaimId),
    );
    if (unaddressedOpen.length > 0) {
      const openIds = unaddressedOpen.map((ch) => ch.id);
      violations.push({
        code: 'SETTLEMENT_RESPONSE_REQUIRED',
        safeTargetIds: openIds,
        message: `Settlement phase requires addressing every open challenge targeting Agent ${agent} (${openIds.join(', ')}) with CONCEDE, REVISE, or DEFEND.`,
        isBlockedConcession: false,
      });
    }
  }

  const blockedConcessions = violations.filter((v) => v.isBlockedConcession).length;
  const validOperationIndices: number[] = [];
  const rejectedOperationIndices: number[] = [];
  output.operations.forEach((_, idx) => {
    if (rejectedIndices.has(idx)) {
      rejectedOperationIndices.push(idx);
    } else {
      validOperationIndices.push(idx);
    }
  });

  return {
    passed: violations.length === 0,
    violations,
    blockedConcessions,
    validOperationIndices,
    rejectedOperationIndices,
  };
}

export function formatGateFeedback(evaluation: GateEvaluation): string {
  const lines = [
    'YOUR PREVIOUS TURN WAS REJECTED BY THE ANTI-SYCOPHANCY GATE.',
    'Fix ALL violations below and resubmit valid JSON matching the required schema:',
  ];
  evaluation.violations.forEach((v, i) => {
    const code = safeViolationCode(v.code);
    const suggestion = code === 'GATE_VIOLATION' ? 'Resubmit a valid operation that satisfies the gate rules.' : GATE_FEEDBACK_BY_CODE[code];
    lines.push(`${i + 1}. [${code}]${safeOperationTag(v)} ${suggestion}${safeTargetIdHint(v)}`);
  });
  return lines.join('\n');
}
