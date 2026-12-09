import type {
  ChatMessage,
  FreeformGenerateParams,
  FreeformGenerateResult,
  LLMProvider,
  StructuredGenerateParams,
  StructuredGenerateResult,
} from '../../src/providers/types.js';

export type StructuredResponder = (
  messages: ChatMessage[],
  callIndex: number,
) => unknown | Promise<unknown>;

export interface RecordedCall {
  kind: 'structured' | 'text';
  callIndex: number;
  messages: ChatMessage[];
  temperature?: number;
  startedAt: number;
  finishedAt: number;
}

export class MockProvider implements LLMProvider {
  readonly modelName: string;
  readonly calls: RecordedCall[] = [];
  private structuredIndex = 0;
  private textIndex = 0;
  private readonly structuredQueue: Array<unknown | StructuredResponder>;
  private readonly textQueue: string[];

  constructor(options: {
    modelName?: string;
    structuredResponses?: Array<unknown | StructuredResponder>;
    textResponses?: string[];
  }) {
    this.modelName = options.modelName ?? 'mock-model-secret-id';
    this.structuredQueue = options.structuredResponses ?? [];
    this.textQueue = options.textResponses ?? [];
  }

  async generateStructured<T>(
    params: StructuredGenerateParams<T>,
  ): Promise<StructuredGenerateResult<T>> {
    const idx = this.structuredIndex++;
    const startedAt = Date.now();
    const item = this.structuredQueue[idx];
    if (item === undefined) {
      throw new Error(
        `MockProvider (${this.modelName}) ran out of structuredResponses at call #${idx}`,
      );
    }

    const rawValue =
      typeof item === 'function'
        ? await (item as StructuredResponder)(params.messages, idx)
        : item;

    const parsed = params.schema.parse(rawValue);
    const finishedAt = Date.now();

    this.calls.push({
      kind: 'structured',
      callIndex: idx,
      messages: structuredClone(params.messages),
      temperature: params.temperature,
      startedAt,
      finishedAt,
    });

    return {
      data: parsed,
      rawText: JSON.stringify(parsed),
      usage: {
        promptTokens: 120,
        completionTokens: 80,
        totalTokens: 200,
      },
      latencyMs: Math.max(1, finishedAt - startedAt),
      formatRetries: 0,
    };
  }

  async generateText(params: FreeformGenerateParams): Promise<FreeformGenerateResult> {
    const idx = this.textIndex++;
    const startedAt = Date.now();
    const text = this.textQueue[idx] ?? 'Great point! I completely agree with your analysis.';
    const finishedAt = Date.now();

    this.calls.push({
      kind: 'text',
      callIndex: idx,
      messages: structuredClone(params.messages),
      temperature: params.temperature,
      startedAt,
      finishedAt,
    });

    return {
      text,
      usage: {
        promptTokens: 100,
        completionTokens: 60,
        totalTokens: 160,
      },
      latencyMs: Math.max(1, finishedAt - startedAt),
    };
  }
}
