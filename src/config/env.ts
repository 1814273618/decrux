import dotenv from 'dotenv';
import type { OpenAICompatibleConfig } from '../providers/openai-compatible.js';

export interface ResolvedProviderConfigs {
  agentA: OpenAICompatibleConfig;
  agentB: OpenAICompatibleConfig;
  summarizer: OpenAICompatibleConfig;
}

export interface ProviderConfigOverrides {
  baseUrl?: string;
  apiKey?: string;
  model?: string;
  modelA?: string;
  modelB?: string;
  baseUrlA?: string;
  baseUrlB?: string;
  apiKeyA?: string;
  apiKeyB?: string;
  temperatureA?: number;
  temperatureB?: number;
}

function parseOptionalNumber(raw?: string): number | undefined {
  if (!raw?.trim()) return undefined;
  const parsed = Number(raw.trim());
  if (!Number.isFinite(parsed)) {
    throw new Error(`Invalid numeric environment variable value: "${raw}"`);
  }
  return parsed;
}

function nonEmpty(...values: Array<string | undefined>): string | undefined {
  for (const val of values) {
    if (val !== undefined && val.trim().length > 0) {
      return val.trim();
    }
  }
  return undefined;
}

/**
 * Loads `.env` and resolves independent OpenAI-compatible provider configs
 * for Agent A, Agent B, and Summarizer.
 *
 * Defaults fall back to `DECRUX_BASE_URL`, `DECRUX_API_KEY`, `DECRUX_MODEL`,
 * and `DECRUX_TEMPERATURE`, while allowing zero-code-change heterogeneous overrides
 * via `DECRUX_AGENT_A_*`, `DECRUX_AGENT_B_*`, and `DECRUX_SUMMARIZER_*`.
 */
export function loadProviderConfigs(
  overrides: ProviderConfigOverrides = {},
  env: NodeJS.ProcessEnv = process.env,
): ResolvedProviderConfigs {
  dotenv.config({ quiet: true } as dotenv.DotenvConfigOptions);

  const defaultBaseUrl =
    nonEmpty(overrides.baseUrl, env.DECRUX_BASE_URL) ?? 'https://api.deepseek.com/v1';
  const defaultApiKey = nonEmpty(overrides.apiKey, env.DECRUX_API_KEY);
  const defaultModel = nonEmpty(overrides.model, env.DECRUX_MODEL) ?? 'deepseek-chat';
  const defaultTemp = parseOptionalNumber(env.DECRUX_TEMPERATURE);

  const resolveRole = (
    roleLabel: string,
    prefix: 'DECRUX_AGENT_A' | 'DECRUX_AGENT_B' | 'DECRUX_SUMMARIZER',
    roleOverrides: {
      baseUrl?: string;
      apiKey?: string;
      model?: string;
      temperature?: number;
    } = {},
  ): OpenAICompatibleConfig => {
    const baseUrl = nonEmpty(roleOverrides.baseUrl, env[`${prefix}_BASE_URL`], defaultBaseUrl)!;
    const apiKey = nonEmpty(roleOverrides.apiKey, env[`${prefix}_API_KEY`], defaultApiKey);
    const model = nonEmpty(roleOverrides.model, env[`${prefix}_MODEL`], defaultModel)!;
    const temperature =
      roleOverrides.temperature ??
      parseOptionalNumber(env[`${prefix}_TEMPERATURE`]) ??
      defaultTemp;

    if (!apiKey) {
      throw new Error(
        `Missing API key for ${roleLabel}. Set DECRUX_API_KEY or ${prefix}_API_KEY in your .env file.`,
      );
    }

    return {
      baseUrl,
      apiKey,
      model,
      temperature,
    };
  };

  return {
    agentA: resolveRole('Agent A', 'DECRUX_AGENT_A', {
      baseUrl: overrides.baseUrlA,
      apiKey: overrides.apiKeyA,
      model: overrides.modelA,
      temperature: overrides.temperatureA,
    }),
    agentB: resolveRole('Agent B', 'DECRUX_AGENT_B', {
      baseUrl: overrides.baseUrlB,
      apiKey: overrides.apiKeyB,
      model: overrides.modelB,
      temperature: overrides.temperatureB,
    }),
    summarizer: resolveRole('Summarizer', 'DECRUX_SUMMARIZER'),
  };
}
