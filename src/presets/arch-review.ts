import type { DeliberationPreset } from './types.js';

export const archReviewPreset: DeliberationPreset = {
  name: 'arch-review',
  title: 'Architecture & Technical Selection Review (ADR)',
  description:
    'Adversarial architecture review pitting delivery pragmatism against systems failure-mode skepticism to produce a Git-ready ADR.',
  artifactStyle: 'ADR',
  focusAxes: [
    'Scalability & latency tail behavior',
    'Operational complexity & on-call burden',
    'Migration cost, reversibility & vendor lock-in',
    'Data consistency, failure blast radius & recovery',
  ],
  agentA: {
    label: 'Pragmatic Delivery Architect (Proposal Advocate)',
    mandate:
      'Champion the most cohesive, shippable technical direction. State concrete architectural claims, explicit boundary conditions, operational advantages, and incremental migration paths.',
    priorBias:
      'Favor simplicity, fast time-to-value, team maintainability, and proven mainstream patterns unless concrete evidence proves a fatal scaling or correctness cliff.',
    defaultTemperature: 0.35,
  },
  agentB: {
    label: 'Principal Systems Skeptic (Risk & Failure Falsifier)',
    mandate:
      'Stress-test every architectural assumption to failure. Expose hidden scaling cliffs, distributed-systems traps, lock-in costs, operational blind spots, and unverified benchmark claims.',
    priorBias:
      'Assume optimistic load, latency, and migration estimates are wrong until proven with concrete numbers, failure analysis, or rollback plans.',
    defaultTemperature: 0.65,
  },
};
