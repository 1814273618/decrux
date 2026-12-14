// Public library API for decrux — core deliberation engine, MCP Server, and Local Web Viewer.

export { PACKAGE_VERSION } from './version.js';

export {
  analyzeDeliberation,
  compileDecisionMarkdown,
  writeDeliberationArtifacts,
  type CompiledDecision,
  type CruxEntry,
  type KilledClaimEntry,
  type WrittenArtifacts,
} from './compiler/index.js';
export {
  EvalBenchmarkSchema,
  EvalBenchmarkSuiteSchema,
  loadEvalBenchmarks,
  renderEvalReportMarkdown,
  runEvalSuite,
  summarizeEvalResults,
  type EvalBenchmark,
  type EvalCaseSummary,
  type EvalSuiteSummary,
} from './compare/eval.js';
export {
  runNaiveBaseline,
  runProtocolComparison,
  type ComparisonResult,
  type NaiveChatResult,
  type NaiveTurnRecord,
} from './compare/naive.js';
export {
  loadProviderConfigs,
  type ProviderConfigOverrides,
  type ResolvedProviderConfigs,
} from './config/env.js';
export {
  createDecruxMcpServer,
  startMcpStdioServer,
  type DecruxMcpServerOptions,
  type McpProviderBundle,
} from './mcp/index.js';
export {
  getPreset,
  listPresets,
  PRESET_NAMES,
  type AgentRoleConfig,
  type DeliberationPreset,
  type PresetName,
} from './presets/index.js';
export { checkConvergence, determineVerdictStatus } from './protocol/convergence.js';
export { DeliberationEngine, type DeliberationEngineOptions } from './protocol/engine.js';
export {
  evaluateAntiSycophancyGate,
  formatGateFeedback,
  type GateContext,
} from './protocol/gate.js';
export { ClaimLedger, opponentOf } from './protocol/ledger.js';
export * from './protocol/schema.js';
export {
  createProvider,
  extractJsonFromText,
  OpenAICompatibleProvider,
  type ChatMessage,
  type FreeformGenerateParams,
  type FreeformGenerateResult,
  type JsonExtractResult,
  type LLMProvider,
  type OpenAICompatibleConfig,
  type StructuredGenerateParams,
  type StructuredGenerateResult,
} from './providers/index.js';
export {
  buildReplayTimeline,
  createViewerServer,
  discoverRuns,
  loadTraceFile,
  renderViewerHtml,
  startViewerServer,
  type DiscoveredRun,
  type ReplayStep,
  type ReplayTimeline,
  type RunningViewerServer,
  type ViewerServerOptions,
} from './viewer/index.js';
