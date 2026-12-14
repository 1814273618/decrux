# decrux

[![CI](https://github.com/1814273618/decrux/actions/workflows/ci.yml/badge.svg)](https://github.com/1814273618/decrux/actions/workflows/ci.yml)
[![npm version](https://img.shields.io/npm/v/decrux.svg)](https://www.npmjs.com/package/decrux)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Node.js >= 20](https://img.shields.io/badge/node-%3E%3D20-brightgreen.svg)](./package.json)

> **Adversarial AI Deliberation Engine** — Protocol-level anti-sycophancy, Closing Settlement Phase, MCP Server, interactive Trace Viewer, and Git-ready decision artifacts.

`decrux` is not a multi-AI chatroom. It is a structured adversarial deliberation engine that forces independent AI stances through a typed **Claim Ledger**, enforces a programmatic **Anti-Sycophancy Gate**, prevents last-word ambushes via a **Closing Settlement Phase**, breaks stagnation loops automatically, and compiles multi-round cross-examination into auditable, Git/PR-ready decision artifacts (`decision.md` + `trace.json`).

## Why decrux? (Real Naive vs decrux Comparison)

On the exact same question from [`evals/benchmarks.json`](./evals/benchmarks.json) (*"Should a 25-engineer SaaS platform with web, iOS, and third-party API consumers adopt GraphQL Federation or keep typed OpenAPI REST BFFs?"*) and the exact same model (`deepseek-v4.1-flash`) — full unmodified artifacts in [`examples/compare-graphql-vs-rest/`](./examples/compare-graphql-vs-rest/):

| Dimension | Naive Free-Form Two-AI Chat | `decrux` Protocol |
| --- | --- | --- |
| **Turn-by-turn behavior** | **5 / 5 subsequent turns** opened with polite agreement (*"I largely agree…"*, *"Aligned with Assistant B."*, *"Aligned."*, *"Agreed."*, *"Agreed."* — 1/6 regex-heuristic hit in Round 1, all 5/5 subsequent turns visible in [`naive-transcript.md`](./examples/compare-graphql-vs-rest/naive-transcript.md)), restating the same conclusion across 1,099 words | **18 typed Claims (10 revised, 3 `[UNVERIFIED]` tagged), 14 formal Challenges, 0 open after Round 4 Settlement (`SETTLEMENT_COMPLETED`)**, zero flattery |
| **Blind spots surfaced** | Generic consensus ("keep REST BFFs, maybe pilot GraphQL later") | Concrete engineering cruxes: persisted-GET caching applies only to anonymous low-cardinality reads, per-request variance vs aggregate fan-out load, permanent dual-stack cost when partner REST is frozen, 3–4 live iOS builds multiplying surface count, Rover/Cosmo CI detection latency vs cross-team coordination lock |
| **Artifact produced** | Unstructured chat transcript ([`naive-transcript.md`](./examples/compare-graphql-vs-rest/naive-transcript.md)) | Git/PR-ready 6-section [`decision.md`](./examples/compare-graphql-vs-rest/decision.md) (ADR + Crux Matrix), [`comparison.md`](./examples/compare-graphql-vs-rest/comparison.md) & replayable `trace.json` |

### Try Offline in 10 Seconds (No API Key Required)

Explore all real runs in [`examples/`](./examples/) — including [`compare-graphql-vs-rest`](./examples/compare-graphql-vs-rest/) (English Naive vs `decrux`), [`hetero-redteam-gate`](./examples/hetero-redteam-gate/) (English heterogeneous-model red-team of `gate.ts`), and [`fast-settlement-ci-gate`](./examples/fast-settlement-ci-gate/) (Chinese bilingual ADR + Settlement) — directly in the zero-CDN Local Trace Viewer:

```bash
npm ci && npm run build
npm run view -- ./examples --port 4173
```

## Core Protocol Highlights

1. **Phase 0 — Parallel Blind Draft**: Agent A and Agent B draft independently in parallel isolation (optionally forced onto explicit opposing steelman theses via `--position-a` / `--position-b` and asymmetric materials via `--context-a` / `--context-b`).
2. **Phase 1 — Cross-Examination + Anti-Sycophancy Gate**:
   - Every turn mutates a Zod-validated `ClaimLedger` (`ASSERT`, `CHALLENGE`, `CONCEDE`, `REVISE`, `DEFEND`); claims without `evidence` are auto-tagged `[UNVERIFIED]`.
   - Programmatic Gate blocks unsubstantiated/hollow concessions, Round 1–2 zero-challenge agreement, Round 3+ premature agreement on fresh high-confidence claims, hollow challenges, no-op assumption permutations, and retry-exhaustion capitulation — with zero-reflection feedback to prevent prompt injection.
   - Automatic **Ledger Compaction** folds killed claims and resolved challenges in Round 2+ to keep token cost bounded.
3. **Phase 1B — Closing Settlement Phase (`--settlement`, default on in CLI)**:
   - If open challenges remain after `maxRounds`, runs a focused settlement round (`CONCEDE` / `REVISE` / `DEFEND` only; new `ASSERT` / `CHALLENGE` blocked by the Gate) so last-turn ambushes cannot artificially force `UNRESOLVED_SPLIT`.
4. **Phase 2 — Deterministic Artifact Compiler**:
   - Compiles bilingual (English / Chinese auto-detected) 6-section `decision.md` (`CONVERGED` vs `UNRESOLVED_SPLIT`, **Crux Matrix**, **Survived Claims**, **Killed Ideas & Why**, **Open Risks & Next Steps**, **Deliberation Telemetry**) and `trace.json`.

## Quick Start

### Install from npm

```bash
npm install decrux
# or globally for direct `decrux` / `decrux-mcp` commands:
npm install -g decrux
```

Configure your OpenAI-compatible provider via environment variables or a local `.env` file (see [`.env.example`](./.env.example)):

```bash
export DECRUX_BASE_URL="https://api.deepseek.com/v1"
export DECRUX_API_KEY="your_api_key_here"
export DECRUX_MODEL="deepseek-chat"

# 1. Run a full adversarial deliberation (with settlement + compact ledger)
npx decrux run "Should we migrate our job queue from Redis BullMQ to Postgres SKIP LOCKED?" \
  --preset arch-review \
  --position-a "Migrate to Postgres SKIP LOCKED to reduce middleware count" \
  --position-b "Keep managed Redis BullMQ to avoid DB write amplification and shared blast radius" \
  --out ./out/pg-queue

# 2. Fast interactive mode (2 rounds, settlement, compact ledger)
npx decrux run "Should AI PR review be a blocking CI gate?" --fast --out ./out/fast-check

# 3. Launch the offline Local Web Viewer (live SSE reload, Rendered Markdown, Revision Diffs, SVG Graph)
npx decrux view ./out --port 4173

# 4. Run Naive vs decrux comparison
npx decrux compare "Should we split our monolith at 15 engineers?" --out ./out/compare
```

### Build from Source

```bash
git clone https://github.com/1814273618/decrux.git
cd decrux
npm ci
npm run build
cp .env.example .env
# Fill DECRUX_BASE_URL, DECRUX_API_KEY, and DECRUX_MODEL in .env

# Run CLI or multi-preset Eval Suite directly from source checkout
node dist/cli/index.js run "Should AI PR review be a blocking CI gate?" --fast --out ./out/fast-check
npm run eval -- --limit 3 --out ./out/eval
```

## MCP Server (Claude Code / Cursor / Codex)

`decrux-mcp` runs over stdio with **filesystem root sandboxing** (defaults to `DECRUX_ALLOWED_ROOT` or `cwd`; configurable via `--root <dir>`), opt-in MCP **progress heartbeats** for long reasoning runs, and **true `AbortSignal` cancellation** propagated all the way to in-flight HTTP requests.

```json
{
  "mcpServers": {
    "decrux": {
      "command": "node",
      "args": ["/abs/path/to/decrux/dist/mcp/bin.js", "--root", "/abs/path/to/your/workspace"],
      "env": {
        "DECRUX_BASE_URL": "https://api.deepseek.com/v1",
        "DECRUX_API_KEY": "your_api_key_here",
        "DECRUX_MODEL": "deepseek-chat"
      }
    }
  }
}
```

### Exposed MCP Tools

| Tool | Purpose |
| --- | --- |
| `decrux_deliberate` | Run Phase 0 → Phase 1 → Settlement → Phase 2 deliberation (`preset`, `settlementPhase`, `compactLedger`, `positionA`/`positionB`, `context`, `contextFiles`, `contextA`/`contextB`, `modelA`/`modelB`, `outDir`). |
| `decrux_list_presets` | List built-in presets, orthogonal Agent A / Agent B mandates, and focus axes. |
| `decrux_inspect_trace` | Deterministically inspect an existing `trace.json` (zero LLM calls) and return verdict, Crux Matrix, survived/killed claims, telemetry, and `decision.md`. |
| `decrux_compare_naive` | Run side-by-side Naive two-AI free chat vs `decrux` with progress heartbeats and artifact output. |

## Local Web Viewer

```bash
npm run view -- ./out --port 4173
```

- **Live SSE Auto-Refresh (`/api/events`)**: Automatically discovers new/updated `trace.json` runs without page reload.
- **Timeline Replay Scrubber** (`←` / `→` / `Space`): Reconstructs exact incremental `ClaimLedger` snapshots across Blind Draft, Cross-Examination, Settlement, and Gate-Blocked attempts.
- **Word/CJK Revision Diff**: Highlights exact deletions and additions inside every revised claim.
- **Zoomable & Exportable SVG Argument Graph**: Filter by challenge state (`open`/`revised`/`conceded`/`rebutted`), click any node/edge to inspect, and export standalone `.svg`.
- **Safe Rendered Markdown Viewer**: Toggle between formatted ADR / Comparison rendering and raw Markdown with one-click copy/download.

## Built-in Presets

| Preset | Purpose | Agent A | Agent B |
| --- | --- | --- | --- |
| `arch-review` (default) | Technical selection & ADR review | Pragmatic Delivery Architect | Principal Systems Skeptic |
| `code-redteam` | Implementation & code design red/blue team | Blue Team Designer | Red Team Adversary |
| `spec-critique` | PRD / RFC specification stress test | Spec Champion | Spec Auditor |
| `general` | General adversarial deliberation | Thesis Advocate | Antithesis Challenger |

## Development

```bash
npm run typecheck
npm run build
npm test
```

## License

[MIT](./LICENSE)
