import type { ZodType, ZodTypeDef } from 'zod';
import type { TokenUsage } from '../protocol/schema.js';

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface StructuredGenerateParams<T> {
  messages: ChatMessage[];
  schema: ZodType<T, ZodTypeDef, unknown>;
  schemaName: string;
  schemaHint: string;
  temperature?: number;
  maxTokens?: number;
  maxFormatRetries?: number;
  signal?: AbortSignal;
}

export interface StructuredGenerateResult<T> {
  data: T;
  rawText: string;
  usage: TokenUsage;
  latencyMs: number;
  formatRetries: number;
  reasoningContent?: string;
}

export interface FreeformGenerateParams {
  messages: ChatMessage[];
  temperature?: number;
  maxTokens?: number;
  signal?: AbortSignal;
}

export interface FreeformGenerateResult {
  text: string;
  usage: TokenUsage;
  latencyMs: number;
  reasoningContent?: string;
}

export interface LLMProvider {
  readonly modelName: string;
  generateStructured<T>(params: StructuredGenerateParams<T>): Promise<StructuredGenerateResult<T>>;
  generateText(params: FreeformGenerateParams): Promise<FreeformGenerateResult>;
}
