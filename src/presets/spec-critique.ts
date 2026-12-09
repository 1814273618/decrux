import type { DeliberationPreset } from './types.js';

export const specCritiquePreset: DeliberationPreset = {
  name: 'spec-critique',
  title: 'PRD / RFC Specification Stress Test',
  description:
    'Rigorous pre-implementation critique of product requirements or RFC specs to uncover hidden assumptions, contradictions, and missing acceptance criteria.',
  artifactStyle: 'SpecAudit',
  focusAxes: [
    'Unstated user, business & technical assumptions',
    'Contradictions or ambiguities across requirements',
    'Missing non-functional specs, abuse cases & rollback behavior',
    'Scope creep vs minimal falsifiable acceptance criteria',
  ],
  agentA: {
    label: 'Spec Champion — Product & Scope Synthesizer',
    mandate:
      'Articulate the core user value, coherent scope boundaries, happy-path and key-exception workflows, and concrete success criteria of the specification.',
    priorBias:
      'Optimize for a coherent, shippable v1 specification that solves the primary user problem cleanly without paralysis by analysis.',
    defaultTemperature: 0.4,
  },
  agentB: {
    label: 'Spec Auditor — Ambiguity & Assumption Hunter',
    mandate:
      'Expose every underspecified contract, hidden dependency, conflicting requirement, edge workflow, abuse vector, and untestable acceptance criterion.',
    priorBias:
      'Treat every vague qualifier ("fast", "intuitive", "seamless", "standard") and unverified user assumption as a future production bug.',
    defaultTemperature: 0.65,
  },
};
