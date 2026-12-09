export type JsonExtractResult =
  | { ok: true; value: unknown; jsonText: string }
  | { ok: false; error: string };

function stripThinkingTags(raw: string): string {
  return raw.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
}

function tryParseJson(candidate: string): { ok: true; value: unknown; jsonText: string } | null {
  const trimmed = candidate.trim();
  if (!trimmed) return null;

  try {
    return { ok: true, value: JSON.parse(trimmed), jsonText: trimmed };
  } catch {
    // Fallback: remove trailing commas before } or ] (common LLM formatting mistake).
    const repaired = trimmed.replace(/,\s*([}\]])/g, '$1');
    if (repaired !== trimmed) {
      try {
        return { ok: true, value: JSON.parse(repaired), jsonText: repaired };
      } catch {
        return null;
      }
    }
    return null;
  }
}

function extractFencedBlocks(text: string): string[] {
  const blocks: string[] = [];
  const fenceRegex = /```(?:json|JSON)?\s*\n?([\s\S]*?)```/g;
  let match: RegExpExecArray | null;
  while ((match = fenceRegex.exec(text)) !== null) {
    if (match[1]?.trim()) {
      blocks.push(match[1].trim());
    }
  }
  return blocks;
}

function extractBalancedJsonObjects(text: string): string[] {
  const candidates: string[] = [];
  let inString = false;
  let escaped = false;
  let depth = 0;
  let start = -1;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];

    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
      continue;
    }

    if (ch === '{') {
      if (depth === 0) {
        start = i;
      }
      depth++;
    } else if (ch === '}') {
      if (depth > 0) {
        depth--;
        if (depth === 0 && start !== -1) {
          candidates.push(text.slice(start, i + 1));
          start = -1;
        }
      }
    }
  }

  return candidates;
}

/**
 * Robustly extracts a JSON object from LLM text output.
 * Handles raw JSON, `<think>` blocks, markdown code fences, prose wrappers,
 * and minor trailing-comma errors common in reasoning models.
 */
export function extractJsonFromText(raw: string): JsonExtractResult {
  const cleaned = stripThinkingTags(raw);
  if (!cleaned) {
    return { ok: false, error: 'Model returned empty content after stripping reasoning tags.' };
  }

  // 1. Direct parse
  const direct = tryParseJson(cleaned);
  if (direct) return direct;

  // 2. Markdown fenced blocks (try last-to-first because reasoning models often conclude with final JSON)
  const fenced = extractFencedBlocks(cleaned);
  for (let i = fenced.length - 1; i >= 0; i--) {
    const block = fenced[i];
    if (!block) continue;
    const parsed = tryParseJson(block);
    if (parsed) return parsed;
  }

  // 3. Balanced top-level JSON objects (try largest / last valid object)
  const balanced = extractBalancedJsonObjects(cleaned);
  for (let i = balanced.length - 1; i >= 0; i--) {
    const obj = balanced[i];
    if (!obj) continue;
    const parsed = tryParseJson(obj);
    if (parsed) return parsed;
  }

  const preview = cleaned.slice(0, 180).replace(/\s+/g, ' ');
  return {
    ok: false,
    error: `Failed to locate valid JSON object in model output. Preview: "${preview}"`,
  };
}
