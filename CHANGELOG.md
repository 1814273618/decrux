# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added
- CI status, MIT license, and Node.js version badges in `README.md`, plus zero-API-key offline `examples/` quick-start instructions.
- `CHANGELOG.md` and `SECURITY.md` documenting project history and security boundaries.
- Real unmodified deliberation artifacts in `examples/` (`compare-graphql-vs-rest`, `hetero-redteam-gate`, `fast-settlement-ci-gate`) and `examples/README.md`.
- GitHub YAML issue forms (`.github/ISSUE_TEMPLATE/`) and pull request template (`.github/PULL_REQUEST_TEMPLATE.md`).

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
