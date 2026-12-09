import OpenAI from 'openai';
import type { TokenUsage } from '../protocol/schema.js';
import { extractJsonFromText } from './json-extract.js';
import type {
  ChatMessage,
  FreeformGenerateParams,
  FreeformGenerateResult,
  LLMProvider,
  StructuredGenerateParams,
  StructuredGenerateResult,
} from './types.js';

export interface OpenAICompatibleConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
  temperature?: number;
  supportsJsonMode?: boolean;
  supportsTemperature?: boolean;
  timeoutMs?: number;
  maxSdkRetries?: number;
}

interface ReasoningMessageExtension {
  content?: string | null;
  reasoning_content?: string | null;
}

interface ExtendedUsage {
  prompt_tokens?: number;
  completion_tokens?: number;
  total_tokens?: number;
  completion_tokens_details?: {
    reasoning_tokens?: number;
  };
}

function isLikelyReasoningModel(model: string): boolean {
  return /(reasoner|deepseek-r1|\br1\b|^o1\b|^o3\b|^o4-mini|qwq)/i.test(model);
}

function emptyUsage(): TokenUsage {
  return {
    promptTokens: 0,
    completionTokens: 0,
    totalTokens: 0,
    reasoningTokens: 0,
  };
}

function mergeUsage(target: TokenUsage, delta: TokenUsage): void {
  target.promptTokens += delta.promptTokens;
  target.completionTokens += delta.completionTokens;
  target.totalTokens += delta.totalTokens;
  if (delta.reasoningTokens !== undefined) {
    target.reasoningTokens = (target.reasoningTokens ?? 0) + delta.reasoningTokens;
  }
}

function parseUsage(raw?: ExtendedUsage | null): TokenUsage {
  const promptTokens = raw?.prompt_tokens ?? 0;
  const completionTokens = raw?.completion_tokens ?? 0;
  const totalTokens = raw?.total_tokens ?? promptTokens + completionTokens;
  const reasoningTokens = raw?.completion_tokens_details?.reasoning_tokens;
  return {
    promptTokens,
    completionTokens,
    totalTokens,
    ...(reasoningTokens !== undefined ? { reasoningTokens } : {}),
  };
}

function isUnsupportedParamError(err: unknown, paramName: string): boolean {
  if (!err || typeof err !== 'object') return false;
  const maybe = err as { status?: number; message?: string; error?: { message?: string } };
  if (maybe.status !== 400 && maybe.status !== 422) return false;
  const text = `${maybe.message ?? ''} ${maybe.error?.message ?? ''}`.toLowerCase();
  return text.includes(paramName.toLowerCase());
}

/**
 * OpenAI-compatible LLM provider tuned for DeepSeek (`deepseek-chat` and `deepseek-reasoner`)
 * as well as Claude/GPT/Gemini/Ollama OpenAI-compatible gateways.
 *
 * Handles:
 * - `reasoning_content` extraction without corrupting JSON parsing
 * - Automatic capability fallback when a gateway/reasoning model rejects `response_format` or `temperature`
 * - Robust JSON extraction + Zod validation with structured repair retries
 */
export class OpenAICompatibleProvider implements LLMProvider {
  readonly modelName: string;
  private readonly client: OpenAI;
  private readonly defaultTemperature?: number;
  private supportsJsonMode: boolean;
  private supportsTemperature: boolean;

  constructor(config: OpenAICompatibleConfig) {
    this.modelName = config.model;
    this.defaultTemperature = config.temperature;
    const reasoningModel = isLikelyReasoningModel(config.model);
    this.supportsJsonMode = config.supportsJsonMode ?? !reasoningModel;
    this.supportsTemperature = config.supportsTemperature ?? !reasoningModel;

    this.client = new OpenAI({
      apiKey: config.apiKey,
      baseURL: config.baseUrl,
      timeout: config.timeoutMs ?? 120_000,
      maxRetries: config.maxSdkRetries ?? 2,
    });
  }

  private async callCompletion(
    messages: ChatMessage[],
    options: {
      jsonMode: boolean;
      temperature?: number;
      maxTokens?: number;
      signal?: AbortSignal;
    },
  ): Promise<{
    text: string;
    reasoningContent?: string;
    usage: TokenUsage;
    latencyMs: number;
  }> {
    options.signal?.throwIfAborted();
    const startedAt = Date.now();

    const execute = async (useJsonMode: boolean, useTemperature: boolean) => {
      options.signal?.throwIfAborted();
      const payload: OpenAI.Chat.Completions.ChatCompletionCreateParamsNonStreaming = {
        model: this.modelName,
        messages,
      };
      if (useJsonMode) {
        payload.response_format = { type: 'json_object' };
      }
      const effectiveTemp = options.temperature ?? this.defaultTemperature;
      if (useTemperature && effectiveTemp !== undefined) {
        payload.temperature = effectiveTemp;
      }
      if (options.maxTokens !== undefined) {
        payload.max_tokens = options.maxTokens;
      }
      return options.signal
        ? this.client.chat.completions.create(payload, { signal: options.signal })
        : this.client.chat.completions.create(payload);
    };

    let useJsonMode = options.jsonMode && this.supportsJsonMode;
    let useTemperature = this.supportsTemperature;
    let completion: OpenAI.Chat.Completions.ChatCompletion | undefined;

    for (let downgradeAttempt = 0; downgradeAttempt <= 2; downgradeAttempt++) {
      try {
        completion = await execute(useJsonMode, useTemperature);
        break;
      } catch (err) {
        if (options.signal?.aborted) {
          throw err;
        }
        let shouldRetry = false;
        if (useJsonMode && isUnsupportedParamError(err, 'response_format')) {
          this.supportsJsonMode = false;
          useJsonMode = false;
          shouldRetry = true;
        }
        if (useTemperature && isUnsupportedParamError(err, 'temperature')) {
          this.supportsTemperature = false;
          useTemperature = false;
          shouldRetry = true;
        }
        if (!shouldRetry || downgradeAttempt === 2) {
          throw err;
        }
      }
    }

    if (!completion) {
      throw new Error(`Provider (${this.modelName}) returned no completion.`);
    }
    const choice = completion.choices[0];
    const message = choice?.message as ReasoningMessageExtension | undefined;
    const text = message?.content ?? '';
    const reasoningContent = message?.reasoning_content ?? undefined;

    return {
      text,
      reasoningContent: reasoningContent || undefined,
      usage: parseUsage(completion.usage as ExtendedUsage | undefined),
      latencyMs: Date.now() - startedAt,
    };
  }

  async generateStructured<T>(
    params: StructuredGenerateParams<T>,
  ): Promise<StructuredGenerateResult<T>> {
    const maxFormatRetries = Math.max(0, params.maxFormatRetries ?? 2);
    const messages: ChatMessage[] = [...params.messages];
    const totalUsage = emptyUsage();
    let totalLatencyMs = 0;
    let lastError = 'Unknown structured generation failure';
    let lastRawText = '';
    let lastReasoning: string | undefined;

    for (let attempt = 0; attempt <= maxFormatRetries; attempt++) {
      params.signal?.throwIfAborted();
      const response = await this.callCompletion(messages, {
        jsonMode: true,
        temperature: params.temperature,
        maxTokens: params.maxTokens,
        signal: params.signal,
      });

      mergeUsage(totalUsage, response.usage);
      totalLatencyMs += response.latencyMs;
      lastRawText = response.text;
      if (response.reasoningContent) {
        lastReasoning = response.reasoningContent;
      }

      const extracted = extractJsonFromText(response.text);
      if (extracted.ok) {
        const parsed = params.schema.safeParse(extracted.value);
        if (parsed.success) {
          return {
            data: parsed.data,
            rawText: response.text,
            usage: totalUsage,
            latencyMs: totalLatencyMs,
            formatRetries: attempt,
            reasoningContent: lastReasoning,
          };
        }

        const issues = parsed.error.issues
          .map((i) => `${i.path.join('.') || '<root>'}: ${i.message}`)
          .join('; ');
        lastError = `Zod schema validation failed for ${params.schemaName}: ${issues}`;
      } else {
        lastError = extracted.error;
      }

      if (attempt < maxFormatRetries) {
        messages.push({
          role: 'assistant',
          content: response.text || '(empty response)',
        });
        messages.push({
          role: 'user',
          content: [
            `Your previous output failed strict JSON/schema validation: ${lastError}`,
            'Return ONLY one valid JSON object matching this schema (no markdown explanation):',
            params.schemaHint,
          ].join('\n'),
        });
      }
    }

    throw new Error(
      `Provider (${this.modelName}) failed to produce valid ${params.schemaName} after ${maxFormatRetries + 1} attempts. Last error: ${lastError}. Last raw output preview: ${lastRawText.slice(0, 240)}`,
    );
  }

  async generateText(params: FreeformGenerateParams): Promise<FreeformGenerateResult> {
    params.signal?.throwIfAborted();
    const response = await this.callCompletion(params.messages, {
      jsonMode: false,
      temperature: params.temperature,
      maxTokens: params.maxTokens,
      signal: params.signal,
    });
    return {
      text: response.text,
      usage: response.usage,
      latencyMs: response.latencyMs,
      reasoningContent: response.reasoningContent,
    };
  }
}
