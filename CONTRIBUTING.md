# Contributing to decrux

Thank you for contributing to **decrux**!

## Architecture Boundaries

- `src/protocol/` — Core Zod schemas, `ClaimLedger`, `Anti-Sycophancy Gate`, `Convergence Circuit Breaker`, prompts, and `DeliberationEngine`. No network or CLI dependencies.
- `src/providers/` — OpenAI-compatible & reasoning-model adapters (`LLMProvider` interface) and JSON extraction/repair.
- `src/presets/` — Built-in orthogonal role presets (`arch-review`, `code-redteam`, `spec-critique`, `general`).
- `src/compiler/` — Pure deterministic ADR (`decision.md`) and `trace.json` compiler.
- `src/compare/` — Naive two-AI free-chat baseline and multi-benchmark evaluation harness.
- `src/mcp/` — Stdio MCP Server wrapping the core engine with filesystem sandboxing and progress heartbeats.
- `src/viewer/` — Zero-CDN offline Local Web Viewer (discovery, deterministic replay, modular SPA assets, SSE live refresh).

## Engineering Invariants

1. **Zero regressions**: Run `npm run typecheck && npm run build && npm test` before submitting a PR. All tests must run offline using `MockProvider` / `InMemoryTransport` / temporary directories.
2. **Trace backward compatibility**: `trace.json` (`schemaVersion: "0.1.0"`) changes must remain backward-compatible so older traces continue replaying cleanly in `decrux view` and `decrux_inspect_trace`.
3. **Security hygiene**: Never reflect untrusted free text in `formatGateFeedback`, never weaken MCP path sandboxing (`allowedRoot`), and never commit `.env` or `out/`.
4. **Lightweight footprint**: Keep runtime dependencies minimal and avoid heavy frontend bundler toolchains for the local viewer.
