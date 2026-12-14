import { describe, expect, it } from 'vitest';
import {
  AssertPayloadSchema,
  BlindDraftOutputSchema,
  FlawTypeSchema,
  LedgerOperationSchema,
  RoundTurnOutputSchema,
} from '../src/protocol/schema.js';

describe('Protocol Zod Schemas', () => {
  it('normalizes FlawTypeSchema case, hyphens, and whitespace while rejecting invalid flaw types', () => {
    expect(FlawTypeSchema.parse('  Edge-Case ')).toBe('edge_case');
    expect(FlawTypeSchema.parse('FACTUAL')).toBe('factual');
    expect(FlawTypeSchema.parse('edge   case')).toBe('edge_case');
    expect(FlawTypeSchema.parse('Tradeoff')).toBe('tradeoff');

    expect(FlawTypeSchema.safeParse('stylistic').success).toBe(false);
    expect(FlawTypeSchema.safeParse(123).success).toBe(false);
  });

  it('normalizes CleanStringArraySchema across scalar strings, null/undefined, and mixed arrays', () => {
    const fromScalar = AssertPayloadSchema.parse({
      statement: 'Use transactional outbox only where atomic enqueue is required.',
      assumptions: '  Single Postgres primary  ',
      evidence: null,
      confidence: 0.75,
    });
    expect(fromScalar.assumptions).toEqual(['Single Postgres primary']);
    expect(fromScalar.evidence).toEqual([]);

    const fromMixed = AssertPayloadSchema.parse({
      statement: 'Keep Redis BullMQ managed to avoid primary DB write amplification.',
      assumptions: ['  Assumption A  ', '', '   ', 42, null, 'Assumption B'],
      evidence: '   ',
      confidence: 0.8,
    });
    expect(fromMixed.assumptions).toEqual(['Assumption A', 'Assumption B']);
    expect(fromMixed.evidence).toEqual([]);
  });

  it('normalizes LedgerOperationSchema op casing and CHALLENGE counterEvidence arrays/blanks', () => {
    const parsed = LedgerOperationSchema.parse({
      op: '  challenge ',
      targetClaimId: ' C1 ',
      flawType: 'Edge-Case',
      argument: 'Burst traffic doubles WAL volume under shared Postgres primary.',
      counterEvidence: ['  Peak burst telemetry  ', '   ', 99, 'Autovacuum lag report'],
    });

    expect(parsed).toEqual({
      op: 'CHALLENGE',
      targetClaimId: 'C1',
      flawType: 'edge_case',
      argument: 'Burst traffic doubles WAL volume under shared Postgres primary.',
      counterEvidence: 'Peak burst telemetry; Autovacuum lag report',
    });

    const blankCounterEvidence = LedgerOperationSchema.parse({
      op: 'CHALLENGE',
      targetClaimId: 'C1',
      flawType: 'logical',
      argument: 'Dual-write rollback cannot stay atomic across stores.',
      counterEvidence: ['   ', ''],
    });
    expect(blankCounterEvidence.op).toBe('CHALLENGE');
    if (blankCounterEvidence.op === 'CHALLENGE') {
      expect(blankCounterEvidence.counterEvidence).toBeUndefined();
    }
  });

  it('keeps CONCEDE fields permissive with empty defaults so the Anti-Sycophancy Gate can classify and count them', () => {
    const emptyConcede = LedgerOperationSchema.parse({ op: 'concede' });
    expect(emptyConcede).toEqual({
      op: 'CONCEDE',
      targetClaimId: '',
      falsifierChallengeId: '',
      whatChanged: '',
    });
  });

  it('enforces confidence bounds [0, 1] and BlindDraftOutputSchema claim count bounds [1, 6]', () => {
    const baseClaim = {
      statement: 'Valid engineering claim text.',
      assumptions: [],
      evidence: [],
      confidence: 0.5,
    };

    expect(AssertPayloadSchema.safeParse({ ...baseClaim, confidence: 0 }).success).toBe(true);
    expect(AssertPayloadSchema.safeParse({ ...baseClaim, confidence: 1 }).success).toBe(true);
    expect(AssertPayloadSchema.safeParse({ ...baseClaim, confidence: -0.01 }).success).toBe(false);
    expect(AssertPayloadSchema.safeParse({ ...baseClaim, confidence: 1.01 }).success).toBe(false);
    expect(AssertPayloadSchema.safeParse({ ...baseClaim, confidence: Number.NaN }).success).toBe(false);

    expect(
      BlindDraftOutputSchema.safeParse({
        positionSummary: 'Detailed initial position summary.',
        claims: [],
      }).success,
    ).toBe(false);

    expect(
      BlindDraftOutputSchema.safeParse({
        positionSummary: 'Detailed initial position summary.',
        claims: Array.from({ length: 6 }, (_, i) => ({
          ...baseClaim,
          statement: `Valid claim number ${i + 1}.`,
        })),
      }).success,
    ).toBe(true);

    expect(
      BlindDraftOutputSchema.safeParse({
        positionSummary: 'Detailed initial position summary.',
        claims: Array.from({ length: 7 }, (_, i) => ({
          ...baseClaim,
          statement: `Valid claim number ${i + 1}.`,
        })),
      }).success,
    ).toBe(false);
  });

  it('defaults RoundTurnOutputSchema operations to [] and normalizes blank unaddressedCruxNote to undefined', () => {
    const parsedBlank = RoundTurnOutputSchema.parse({
      stanceSummary: 'Holding position until telemetry arrives.',
      unaddressedCruxNote: '   ',
    });
    expect(parsedBlank.operations).toEqual([]);
    expect(parsedBlank.unaddressedCruxNote).toBeUndefined();

    const parsedNote = RoundTurnOutputSchema.parse({
      stanceSummary: 'Holding position until telemetry arrives.',
      unaddressedCruxNote: '  Measure p99 tail under burst.  ',
    });
    expect(parsedNote.unaddressedCruxNote).toBe('Measure p99 tail under burst.');
  });
});
