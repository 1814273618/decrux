export type PresetName = 'arch-review' | 'code-redteam' | 'spec-critique' | 'general';

export interface AgentRoleConfig {
  label: string;
  mandate: string;
  priorBias: string;
  defaultTemperature: number;
}

export interface DeliberationPreset {
  name: PresetName;
  title: string;
  description: string;
  artifactStyle: 'ADR' | 'RedTeamReport' | 'SpecAudit' | 'DecisionMemo';
  focusAxes: string[];
  agentA: AgentRoleConfig;
  agentB: AgentRoleConfig;
}
