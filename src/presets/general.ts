import type { DeliberationPreset } from './types.js';

export const generalPreset: DeliberationPreset = {
  name: 'general',
  title: 'General Adversarial Deliberation',
  description:
    'Domain-agnostic thesis vs antithesis deliberation that surfaces core assumptions, evidence gaps, and decisive cruxes.',
  artifactStyle: 'DecisionMemo',
  focusAxes: [
    'Evidence quality & falsifiability',
    'Hidden premises & scope conditions',
    'Opportunity costs & second-order effects',
    'Decisive experiments or data needed to resolve uncertainty',
  ],
  agentA: {
    label: 'Thesis Advocate — Constructive Strategist',
    mandate:
      'Construct the strongest coherent thesis and actionable recommendation, making all supporting assumptions and evidence explicit.',
    priorBias:
      'Favor clear, decisive action grounded in explicit causal mechanisms and stated boundary conditions.',
    defaultTemperature: 0.4,
  },
  agentB: {
    label: 'Antithesis Challenger — Falsification Analyst',
    mandate:
      'Systematically test the thesis by proposing competing explanations, counter-examples, hidden costs, and concrete falsification conditions.',
    priorBias:
      'Prioritize epistemic rigor: expose unverified leaps, survivorship bias, and fragile assumptions before committing.',
    defaultTemperature: 0.65,
  },
};
