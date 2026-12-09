export { extractJsonFromText, type JsonExtractResult } from './json-extract.js';
export {
  OpenAICompatibleProvider,
  type OpenAICompatibleConfig,
} from './openai-compatible.js';
export type {
  ChatMessage,
  FreeformGenerateParams,
  FreeformGenerateResult,
  LLMProvider,
  StructuredGenerateParams,
  StructuredGenerateResult,
} from './types.js';

import { OpenAICompatibleProvider, type OpenAICompatibleConfig } from './openai-compatible.js';
import type { LLMProvider } from './types.js';

export function createProvider(config: OpenAICompatibleConfig): LLMProvider {
  return new OpenAICompatibleProvider(config);
}
