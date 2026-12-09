import { archReviewPreset } from './arch-review.js';
import { codeRedteamPreset } from './code-redteam.js';
import { generalPreset } from './general.js';
import { specCritiquePreset } from './spec-critique.js';
import type { DeliberationPreset, PresetName } from './types.js';

export type { AgentRoleConfig, DeliberationPreset, PresetName } from './types.js';

const PRESET_REGISTRY: Record<PresetName, DeliberationPreset> = {
  'arch-review': archReviewPreset,
  'code-redteam': codeRedteamPreset,
  'spec-critique': specCritiquePreset,
  general: generalPreset,
};

export const PRESET_NAMES = Object.keys(PRESET_REGISTRY) as PresetName[];

export function getPreset(name: string): DeliberationPreset {
  const normalized = name.trim().toLowerCase() as PresetName;
  const preset = PRESET_REGISTRY[normalized];
  if (!preset) {
    throw new Error(
      `Unknown preset "${name}". Available presets: ${PRESET_NAMES.join(', ')}`,
    );
  }
  return preset;
}

export function listPresets(): DeliberationPreset[] {
  return PRESET_NAMES.map((name) => PRESET_REGISTRY[name]);
}
