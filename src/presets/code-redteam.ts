import type { DeliberationPreset } from './types.js';

export const codeRedteamPreset: DeliberationPreset = {
  name: 'code-redteam',
  title: 'Implementation & Code Design Red/Blue Team',
  description:
    'Adversarial review of code or system implementation focusing on security boundaries, concurrency races, resource limits, and failure recovery.',
  artifactStyle: 'RedTeamReport',
  focusAxes: [
    'Authentication, authorization & injection boundaries',
    'Concurrency, race conditions, idempotency & ordering',
    'Backpressure, memory/CPU exhaustion & timeout cascades',
    'Partial failure states, retries & state corruption',
  ],
  agentA: {
    label: 'Blue Team — Implementation Architect',
    mandate:
      'Design and defend a concrete, maintainable implementation with explicit invariants, locking/idempotency guarantees, error handling, and defense-in-depth controls.',
    priorBias:
      'Prioritize clean invariants, deterministic state transitions, and practical engineering safeguards without over-engineering.',
    defaultTemperature: 0.35,
  },
  agentB: {
    label: 'Red Team — Security & Chaos Adversary',
    mandate:
      'Actively attempt to break the proposed implementation. Hunt TOCTOU races, privilege escalations, poison-pill payloads, clock skew bugs, retry storms, and subtle boundary conditions.',
    priorBias:
      'Assume hostile inputs, dropped packets, duplicate deliveries, process crashes mid-write, and adversarial callers.',
    defaultTemperature: 0.7,
  },
};
