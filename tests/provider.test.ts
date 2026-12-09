import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { OpenAICompatibleProvider } from '../src/providers/openai-compatible.js';

const SimpleSchema = z.object({
  answer: z.string().min(3),
  score: z.number().min(0).max(1),
});

function injectMockCreate(
  provider: OpenAICompatibleProvider,
  fn: (payload: Record<string, unknown>) => Promise<unknown>,
) {
  const internal = provider as unknown as {
    client: { chat: { completions: { create: ReturnType<typeof vi.fn> } } };
  };
  const mockFn = vi.fn(fn);
  internal.client.chat.completions.create = mockFn;
  return mockFn;
}

describe('OpenAICompatibleProvider', () => {
  it('handles deepseek-reasoner defaults (no json_object/temperature) and preserves reasoning_content', async () => {
    const provider = new OpenAICompatibleProvider({
      baseUrl: 'https://example.invalid/v1',
      apiKey: 'test-key',
      model: 'deepseek-reasoner',
    });

    const mockCreate = injectMockCreate(provider, async () => ({
      choices: [
        {
          message: {
            reasoning_content: 'Step 1: verify invariants...',
            content: '```json\n{"answer":"postgres","score":0.8}\n```',
          },
        },
      ],
      usage: {
        prompt_tokens: 50,
        completion_tokens: 40,
        total_tokens: 90,
        completion_tokens_details: { reasoning_tokens: 20 },
      },
    }));

    const res = await provider.generateStructured({
      messages: [{ role: 'user', content: 'pick one' }],
      schema: SimpleSchema,
      schemaName: 'Simple',
      schemaHint: '{"answer":"string","score":0.5}',
      temperature: 0.7,
    });

    expect(res.data).toEqual({ answer: 'postgres', score: 0.8 });
    expect(res.reasoningContent).toBe('Step 1: verify invariants...');
    expect(res.usage.reasoningTokens).toBe(20);
    expect(res.formatRetries).toBe(0);

    const sentPayload = mockCreate.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(sentPayload.response_format).toBeUndefined();
    expect(sentPayload.temperature).toBeUndefined();
  });

  it('auto-downgrades response_format on 400 unsupported error and retries seamlessly', async () => {
    const provider = new OpenAICompatibleProvider({
      baseUrl: 'https://example.invalid/v1',
      apiKey: 'test-key',
      model: 'deepseek-chat',
    });

    let callCount = 0;
    const mockCreate = injectMockCreate(provider, async (payload) => {
      callCount++;
      if (callCount === 1) {
        expect(payload.response_format).toEqual({ type: 'json_object' });
        const err = new Error('response_format is not supported by this backend') as Error & {
          status: number;
        };
        err.status = 400;
        throw err;
      }
      expect(payload.response_format).toBeUndefined();
      return {
        choices: [{ message: { content: '{"answer":"fallback-ok","score":0.9}' } }],
        usage: { prompt_tokens: 30, completion_tokens: 15, total_tokens: 45 },
      };
    });

    const res = await provider.generateStructured({
      messages: [{ role: 'user', content: 'test' }],
      schema: SimpleSchema,
      schemaName: 'Simple',
      schemaHint: '{"answer":"string","score":0.5}',
    });

    expect(res.data).toEqual({ answer: 'fallback-ok', score: 0.9 });
    expect(mockCreate).toHaveBeenCalledTimes(2);
  });

  it('retries with schema error feedback when first response fails Zod validation and aggregates token usage', async () => {
    const provider = new OpenAICompatibleProvider({
      baseUrl: 'https://example.invalid/v1',
      apiKey: 'test-key',
      model: 'deepseek-chat',
    });

    let callCount = 0;
    const mockCreate = injectMockCreate(provider, async () => {
      callCount++;
      if (callCount === 1) {
        return {
          choices: [{ message: { content: '{"answer":"x","score":99}' } }],
          usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 },
        };
      }
      return {
        choices: [{ message: { content: '{"answer":"repaired","score":0.6}' } }],
        usage: { prompt_tokens: 150, completion_tokens: 25, total_tokens: 175 },
      };
    });

    const res = await provider.generateStructured({
      messages: [{ role: 'user', content: 'test repair' }],
      schema: SimpleSchema,
      schemaName: 'Simple',
      schemaHint: '{"answer":"string","score":0.5}',
      maxFormatRetries: 2,
    });

    expect(res.data).toEqual({ answer: 'repaired', score: 0.6 });
    expect(res.formatRetries).toBe(1);
    expect(res.usage.totalTokens).toBe(295);
    expect(mockCreate).toHaveBeenCalledTimes(2);
  });

  it('auto-downgrades response_format and temperature sequentially when backend rejects them one at a time', async () => {
    const provider = new OpenAICompatibleProvider({
      baseUrl: 'https://example.invalid/v1',
      apiKey: 'test-key',
      model: 'custom-gateway-model',
    });

    let callCount = 0;
    const mockCreate = injectMockCreate(provider, async (payload) => {
      callCount++;
      if (callCount === 1) {
        const err = new Error('unsupported parameter: response_format') as Error & { status: number };
        err.status = 400;
        throw err;
      }
      if (callCount === 2) {
        expect(payload.response_format).toBeUndefined();
        expect(payload.temperature).toBe(0.6);
        const err = new Error('unsupported parameter: temperature') as Error & { status: number };
        err.status = 400;
        throw err;
      }
      expect(payload.response_format).toBeUndefined();
      expect(payload.temperature).toBeUndefined();
      return {
        choices: [{ message: { content: '{"answer":"double-downgrade-ok","score":0.85}' } }],
        usage: { prompt_tokens: 20, completion_tokens: 15, total_tokens: 35 },
      };
    });

    const res = await provider.generateStructured({
      messages: [{ role: 'user', content: 'test' }],
      schema: SimpleSchema,
      schemaName: 'Simple',
      schemaHint: '{"answer":"string","score":0.5}',
      temperature: 0.6,
    });

    expect(res.data).toEqual({ answer: 'double-downgrade-ok', score: 0.85 });
    expect(mockCreate).toHaveBeenCalledTimes(3);
  });

  it('forwards AbortSignal to OpenAI SDK and aborts immediately without retrying', async () => {
    const provider = new OpenAICompatibleProvider({
      baseUrl: 'https://example.invalid/v1',
      apiKey: 'test-key',
      model: 'deepseek-chat',
    });

    const controller = new AbortController();
    const internal = provider as unknown as {
      client: { chat: { completions: { create: ReturnType<typeof vi.fn> } } };
    };
    const mockCreate = vi.fn(async (_payload: unknown, reqOpts?: { signal?: AbortSignal }) => {
      expect(reqOpts?.signal).toBe(controller.signal);
      controller.abort(new Error('aborted mid-request'));
      throw new Error('aborted mid-request');
    });
    internal.client.chat.completions.create = mockCreate;

    await expect(
      provider.generateStructured({
        messages: [{ role: 'user', content: 'abort me' }],
        schema: SimpleSchema,
        schemaName: 'Simple',
        schemaHint: '{"answer":"string","score":0.5}',
        maxFormatRetries: 2,
        signal: controller.signal,
      }),
    ).rejects.toThrow('aborted mid-request');

    expect(mockCreate).toHaveBeenCalledTimes(1);
  });
});
