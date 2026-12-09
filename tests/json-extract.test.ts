import { describe, expect, it } from 'vitest';
import { extractJsonFromText } from '../src/providers/json-extract.js';

describe('extractJsonFromText', () => {
  it('parses clean JSON directly', () => {
    const res = extractJsonFromText('{"stanceSummary":"ok","operations":[]}');
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.value).toEqual({ stanceSummary: 'ok', operations: [] });
    }
  });

  it('strips <think> reasoning tags before extracting JSON', () => {
    const raw = `<think>Let me analyze the ledger carefully... {"not": "final"}</think>
\`\`\`json
{
  "positionSummary": "Postgres queue is simpler at <500 jobs/s.",
  "claims": []
}
\`\`\``;
    const res = extractJsonFromText(raw);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.value).toEqual({
        positionSummary: 'Postgres queue is simpler at <500 jobs/s.',
        claims: [],
      });
    }
  });

  it('extracts JSON wrapped in prose and repairs minor trailing commas', () => {
    const raw = `Here is my structured output:
{
  "stanceSummary": "Hold ground on C1",
  "operations": [
    { "op": "ASSERT", "statement": "Avoid extra infra", },
  ],
}
Hope this helps!`;
    const res = extractJsonFromText(raw);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect((res.value as { stanceSummary: string }).stanceSummary).toBe('Hold ground on C1');
    }
  });

  it('returns ok=false on empty or non-JSON content', () => {
    const res = extractJsonFromText('<think>only thoughts</think>');
    expect(res.ok).toBe(false);

    const res2 = extractJsonFromText('I totally agree with everything you said.');
    expect(res2.ok).toBe(false);
  });
});
