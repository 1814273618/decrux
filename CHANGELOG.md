# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.2.1] - 2026-12-14

First npm-published release of **decrux**, hardening protocol state machines, lexical anti-sycophancy checks, trace replay fidelity, cross-platform CLI execution, and npm packaging.

### Added
- CI status, npm version, MIT license, and Node.js version badges in `README.md`, plus npm installation and zero-API-key offline `examples/` quick-start instructions.
- `CHANGELOG.md`, `SECURITY.md`, GitHub YAML issue forms (`.github/ISSUE_TEMPLATE/`), and `.github/PULL_REQUEST_TEMPLATE.md`.
- Real unmodified deliberation artifacts in `examples/` (`compare-graphql-vs-rest`, `hetero-redteam-gate`, `fast-settlement-ci-gate`) and `examples/README.md`.
- Protocol invariant and regression test suites (`tests/convergence.test.ts`, `tests/schema.test.ts`, `tests/cli.test.ts`, plus expanded coverage across `gate`, `ledger`, `engine`, `compiler`, and `viewer`; 12 suites, 118 offline tests).
- `prepublishOnly` build/test guard in `package.json`, `CHANGELOG.md` in package `files`, and a CI `CLI & Package Smoke Check` verifying `dist/cli/index.js` and `dist/mcp/bin.js` in the packed tarball (#5).

### Fixed
- **Convergence & Closing Settlement state machine (#3)**:
  - Prevented zero-challenge retry exhaustion from stopping early with `ALL_CHALLENGES_RESOLVED` or returning `CONVERGED`.
  - Blocked late-round unvetted `ASSERT` operations from bypassing cross-examination via premature `ALL_CHALLENGES_RESOLVED`.
  - Counted applied `CONCEDE` / `REVISE` / `DEFEND` progress (`resolvedOpsInRound`) so active challenge-resolution rounds no longer trip `STAGNATION` or skip Phase 1B Settlement.
  - Enforced `SETTLEMENT_RESPONSE_REQUIRED` with targetable open challenge IDs (`safeTargetIds`) during Phase 1B Settlement while respecting sibling challenge closure on `CONCEDE`.
- **Gate, `ClaimLedger`, and Trace Replay synchronization (#4)**:
  - Made intra-turn challenge consumption and same-claim mutation guards symmetric across `DEFEND`, `REVISE`, and `CONCEDE`; added direct challenge-status guards on `ClaimLedger.applyDefend` / `applyRevise` / `applyConcede`.
  - Synchronized cross-round `rebutted -> revised` and `rebutted -> conceded` challenge status transitions across `ClaimLedger`, telemetry, and `buildReplayTimeline`.
  - Upgraded intra-turn `CHALLENGE` deduplication to Jaccard `>= 0.75`, tracked multi-`REVISE` state within a turn, and introduced operator-preserving `normalizeForRevisionDiff`.
  - Hardened English/Chinese compound hollow concession & defense filtering with word/delimiter boundaries and fixed mixed CJK/ASCII tokenization in `tokenizeNormalized`.
  - Preserved Phase 0 initial evidence in `buildReplayTimeline` Step 0 across both new traces (optional `evidence` on `ASSERT` records) and legacy `v0.1.0` traces.
- **Cross-platform CLI, single version source & config hygiene (#5)**:
  - Replaced POSIX suffix CLI entrypoint detection with `fs.realpathSync` + cross-platform `fileURLToPath` + Windows drive/UNC/`\\?\` normalization.
  - Switched `--fast` flag precedence to Commander `getOptionValueSource`, honoring explicit `--no-settlement`, `--no-compact`, `--max-rounds 3`, and `--max-rounds=3` while tightening integer flag validation.
  - Centralized runtime version lookup in `src/version.ts` (`PACKAGE_VERSION`) and updated `decision.md` headers to distinguish engine version from `trace schema v0.1.0`.
  - Preserved explicit `compactLedger: false` and `settlementPhase: false` in `trace.config`, trimmed whitespace-only `positionA`/`positionB`, validated finite numeric bounds with `RangeError`, and persisted optional `unaddressedCruxNote` on `TurnAttemptTrace`.

## [0.2.0] - 2026-12-09

Initial public release of **decrux**.

### Added
- **Adversarial Deliberation Protocol (`src/protocol/`)**:
  - Phase 0 parallel blind drafts with optional opposing theses (`--position-a` / `--position-b`) and asymmetric private context (`--context-a` / `--context-b`).
  - Zod-validated `ClaimLedger` (`ASSERT`, `CHALLENGE`, `CONCEDE`, `REVISE`, `DEFEND`) with automatic `[UNVERIFIED]` tagging when evidence is absent and optional ledger compaction in Round 2+.
  - Programmatic Anti-Sycophancy Gate blocking unsubstantiated/hollow concessions, Round 1–2 zero-challenge agreement, Round 3+ premature agreement on recent high-confidence claims, hollow challenges, and order-only assumption no-op revisions, with zero-reflection retry feedback.
  - Phase 1B Closing Settlement Phase (`--settlement`) forbidding new attacks after `maxRounds` so remaining open challenges can be resolved cleanly.
  - Convergence & Stagnation Circuit Breaker and deterministic verdict classification (`CONVERGED` vs `UNRESOLVED_SPLIT`).
- **Deterministic Artifact Compiler (`src/compiler/`)**: Bilingual (English / Chinese auto-detected) 6-section `decision.md` (Verdict, Crux Matrix, Survived Claims, Killed Ideas & Why, Open Risks & Next Steps, Telemetry) and replayable `trace.json` (`schemaVersion: "0.1.0"`).
- **OpenAI-Compatible Provider Layer (`src/providers/`)**: Reasoning-model support (`reasoning_content`, `<think>` stripping), JSON extraction/repair, and per-agent model overrides (`DECRUX_AGENT_A_*` / `DECRUX_AGENT_B_*`).
- **CLI & Presets (`src/cli/`, `src/presets/`)**: `run`, `compare`, `presets`, `mcp`, `view` commands and 4 built-in presets (`arch-review`, `code-redteam`, `spec-critique`, `general`).
- **MCP Server (`decrux-mcp`, `src/mcp/`)**: Stdio server exposing `decrux_deliberate`, `decrux_list_presets`, `decrux_inspect_trace`, and `decrux_compare_naive` with symlink-safe `allowedRoot` sandboxing, opt-in progress heartbeats, and `AbortSignal` cancellation.
- **Offline Local Web Trace Viewer (`src/viewer/`)**: Zero-CDN local server with SSE auto-refresh, timeline replay scrubber, word/CJK revision diff, zoomable/exportable SVG argument graph, and rendered Markdown view.
- **Comparison & Evaluation Harness (`src/compare/`, `evals/`)**: Naive two-AI free-chat baseline and 12-case multi-preset benchmark suite (`evals/benchmarks.json`).
- **Verification & CI**: 9 offline Vitest suites (65 tests) and GitHub Actions CI across Node.js 20 and 22.
