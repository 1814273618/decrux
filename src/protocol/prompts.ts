import type { DeliberationPreset } from '../presets/types.js';
import type { ChatMessage } from '../providers/types.js';
import { ClaimLedger, opponentOf } from './ledger.js';
import type { AgentId } from './schema.js';

export const BLIND_DRAFT_SCHEMA_HINT = `{
  "positionSummary": "string (concise thesis statement, >= 10 chars)",
  "claims": [
    {
      "statement": "string (falsifiable, concrete claim, >= 5 chars)",
      "assumptions": ["string (explicit assumption required for this claim)"],
      "evidence": ["string (concrete benchmark, code fact, or mechanism; leave [] if unverified)"],
      "confidence": 0.75
    }
  ],
  "keyAssumptions": ["string"]
}`;

export const ROUND_TURN_SCHEMA_HINT = `{
  "stanceSummary": "string (concise summary of your updated position, >= 5 chars)",
  "operations": [
    {
      "op": "ASSERT",
      "statement": "string",
      "assumptions": ["string"],
      "evidence": ["string"],
      "confidence": 0.7
    },
    {
      "op": "CHALLENGE",
      "targetClaimId": "C3",
      "flawType": "factual | logical | assumption | edge_case | tradeoff",
      "argument": "string (concrete falsifying argument, >= 8 chars)",
      "counterEvidence": "optional string"
    },
    {
      "op": "CONCEDE",
      "targetClaimId": "C1",
      "falsifierChallengeId": "CH2",
      "whatChanged": "string (specific assumption/mechanism falsified — never hollow agreement)"
    },
    {
      "op": "REVISE",
      "targetClaimId": "C1",
      "triggerChallengeId": "CH2",
      "revisedStatement": "string (materially updated claim)",
      "revisedAssumptions": ["string"]
    },
    {
      "op": "DEFEND",
      "targetClaimId": "C1",
      "targetChallengeId": "CH2",
      "argument": "string (direct rebuttal explaining why the challenge fails)",
      "evidence": ["string"]
    }
  ],
  "unaddressedCruxNote": "optional string naming the core unresolved disagreement"
}`;

export interface PromptContextBundle {
  question: string;
  sharedContext?: string;
  privateContext?: string;
  assignedPosition?: string;
  opponentPosition?: string;
}

function buildContextSection(bundle: PromptContextBundle, agent: AgentId): string {
  const parts: string[] = [`## Decision Question\n${bundle.question.trim()}`];

  if (bundle.assignedPosition?.trim()) {
    const oppNote = bundle.opponentPosition?.trim()
      ? `\nOpponent's assigned thesis to steelman/test against: ${bundle.opponentPosition.trim()}`
      : '';
    parts.push(
      `## Assigned Steelman Position for Agent ${agent}\nYou MUST argue the strongest, most falsifiable case for this position and explicitly state the boundary conditions under which it wins: ${bundle.assignedPosition.trim()}${oppNote}`,
    );
  }
  if (bundle.sharedContext?.trim()) {
    parts.push(`## Shared Context Material\n${bundle.sharedContext.trim()}`);
  }
  if (bundle.privateContext?.trim()) {
    parts.push(
      `## Additional Context Provided Specifically to Agent ${agent}\n${bundle.privateContext.trim()}`,
    );
  }
  return parts.join('\n\n');
}

export function buildBlindDraftMessages(
  agent: AgentId,
  preset: DeliberationPreset,
  bundle: PromptContextBundle,
): ChatMessage[] {
  const role = agent === 'A' ? preset.agentA : preset.agentB;

  const system = [
    `You are Agent ${agent} in decrux, an adversarial structured deliberation protocol.`,
    `Preset: ${preset.title} (${preset.name}).`,
    `Your assigned analytical role: ${role.label}.`,
    `Mandate: ${role.mandate}`,
    `Prior bias: ${role.priorBias}`,
    `Focus axes: ${preset.focusAxes.join(' | ')}.`,
    '',
    'PHASE 0 — BLIND DRAFT RULES:',
    '- You are drafting completely independently before seeing the opponent.',
    '- Produce 2 to 4 sharp, atomic, falsifiable claims (each `statement` 1–2 sentences, <= 200 characters).',
    '- Separate concrete evidence from assumptions. If you have no concrete evidence, leave `evidence: []` (the ledger will honestly tag it `[UNVERIFIED]`). Never fabricate fake citations or fake numbers.',
    '- Write all statements in the same language as the Decision Question.',
    '- Output ONLY a single valid JSON object matching the exact schema below. No prose outside JSON.',
    '',
    `REQUIRED JSON SCHEMA:\n${BLIND_DRAFT_SCHEMA_HINT}`,
  ].join('\n');

  const user = [
    buildContextSection(bundle, agent),
    '',
    `Produce your independent Phase 0 Blind Draft as Agent ${agent} in strict JSON.`,
  ].join('\n');

  return [
    { role: 'system', content: system },
    { role: 'user', content: user },
  ];
}

export function buildCrossExamMessages(
  agent: AgentId,
  round: number,
  maxRounds: number,
  preset: DeliberationPreset,
  bundle: PromptContextBundle,
  ledger: ClaimLedger,
  options?: { settlementMode?: boolean; compactLedger?: boolean },
): ChatMessage[] {
  const role = agent === 'A' ? preset.agentA : preset.agentB;
  const opponent = opponentOf(agent);
  const settlementMode = options?.settlementMode ?? false;
  const ledgerView = ledger.toAnonymizedPromptView(agent, {
    compact: options?.compactLedger ?? false,
  });

  const roundRule = settlementMode
    ? `- CLOSING SETTLEMENT PHASE: New ASSERT and new CHALLENGE operations are PROGRAMMATICALLY FORBIDDEN. Respond ONLY to every OPEN CHALLENGE targeting your own claims using CONCEDE (if falsified), REVISE (to narrow/adapt), or DEFEND (to stand firm with rebuttal/evidence).`
    : round <= 2
      ? `- ROUND ${round} ANTI-SYCOPHANCY REQUIREMENT: Premature agreement is programmatically BLOCKED. You MUST include at least 1 substantive CHALLENGE targeting one of Agent ${opponent}'s live claims (probe hidden assumptions, edge cases, failure modes, or unstated tradeoffs). Emit at most 2 new ASSERT operations per turn.`
      : `- ROUND ${round} CONVERGENCE RULE: Only emit operations that add genuine information (at most 2 new ASSERT operations). Respond to any remaining open challenges against your claims (via CONCEDE, REVISE, or DEFEND). If all challenges are addressed and no substantive flaw remains, you may emit \`"operations": []\`.`;

  const phaseHeader = settlementMode
    ? `PHASE 1B — CLOSING SETTLEMENT ROUND (No New Attacks) RULES:`
    : `PHASE 1 — CROSS-EXAMINATION (Round ${round} of ${maxRounds}) RULES:`;

  const system = [
    `You are Agent ${agent} in decrux, an adversarial structured deliberation protocol.`,
    `Preset: ${preset.title} (${preset.name}).`,
    `Your assigned analytical role: ${role.label}.`,
    `Mandate: ${role.mandate}`,
    `Prior bias: ${role.priorBias}`,
    '',
    phaseHeader,
    '- Never flatter, hedge politely, or agree for the sake of consensus. An automated Anti-Sycophancy Gate inspects your JSON and REJECTS non-compliant turns.',
    roundRule,
    '- Respond explicitly to every OPEN CHALLENGE targeting your own claims using CONCEDE (if the core premise or quantitative claim was falsified — do NOT disguise a full retraction as REVISE), REVISE (if narrowing scope or adjusting boundary conditions while keeping the core thesis), or DEFEND (if the challenge fails on logic or evidence).',
    '- CONCEDE requires BOTH an exact existing `falsifierChallengeId` authored by the opponent against that exact `targetClaimId` AND a concrete `whatChanged` explaining what premise broke. Hollow phrases ("good point", "I agree", "有道理") are BLOCKED.',
    '- Keep every `statement`, `revisedStatement`, `argument`, and `whatChanged` crisp and atomic (1–2 sentences, <= 220 characters) — no multi-paragraph essays.',
    '- Every `targetClaimId`, `falsifierChallengeId`, `triggerChallengeId`, and `targetChallengeId` MUST match an exact ID from the Shared Claim Ledger below.',
    settlementMode
      ? '- You may ONLY CONCEDE, REVISE, or DEFEND your own live claims against open challenges targeting you.'
      : '- You may ONLY CHALLENGE opponent live claims, and you may ONLY CONCEDE / REVISE / DEFEND your own live claims.',
    '- Do NOT duplicate existing live claims or repeat already-open challenges.',
    '- Write in the same language as the Decision Question.',
    '- Output ONLY a single valid JSON object matching the exact schema below. No markdown explanation outside JSON.',
    '',
    `REQUIRED JSON SCHEMA:\n${ROUND_TURN_SCHEMA_HINT}`,
  ].join('\n');

  const user = [
    buildContextSection(bundle, agent),
    '',
    '## Shared Claim Ledger (Anonymized)',
    ledgerView,
    '',
    settlementMode
      ? `Submit your Closing Settlement operations (CONCEDE / REVISE / DEFEND only) as Agent ${agent} in strict JSON.`
      : `Submit your Round ${round}/${maxRounds} structured operations as Agent ${agent} in strict JSON.`,
  ].join('\n');

  return [
    { role: 'system', content: system },
    { role: 'user', content: user },
  ];
}
