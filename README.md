# decrux

[![CI](https://github.com/1814273618/decrux/actions/workflows/ci.yml/badge.svg)](https://github.com/1814273618/decrux/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Node.js >= 20](https://img.shields.io/badge/node-%3E%3D20-brightgreen.svg)](./package.json)

> **Adversarial AI Deliberation Engine** — Protocol-level anti-sycophancy, Closing Settlement Phase, MCP Server, interactive Trace Viewer, and Git-ready decision artifacts.

`decrux` is not a multi-AI chatroom. It is a structured adversarial deliberation engine that forces independent AI stances through a typed **Claim Ledger**, enforces a programmatic **Anti-Sycophancy Gate**, prevents last-word ambushes via a **Closing Settlement Phase**, breaks stagnation loops automatically, and compiles multi-round cross-examination into auditable, Git/PR-ready decision artifacts (`decision.md` + `trace.json`).

## Why decrux? (Real Naive vs decrux Comparison)

On the exact same question (*"Should a 15-engineer B2B SaaS split auth, billing, and notifications into 3 microservices?"*) and the exact same model:

| Dimension | Naive Free-Form Two-AI Chat | `decrux` Protocol |
| --- | --- | --- |
| **Turn-by-turn behavior** | **5 / 5 subsequent turns** opened with polite agreement (*"I largely agree with A…"*, *"Agree with B's list…"*), repeating the same points across 2,002 words | **13 typed Claims, 14 formal Challenges, 12 evidence-driven Revisions**, zero flattery |
| **Blind spots surfaced** | Generic advice ("use a modular monolith") | Concrete traps: JWT+JWKS revocation latency vs SCIM, why billing forbids dual-write cutovers, compute-process vs shared-DB "third state", gross vs net SRE FTE math |
| **Artifact produced** | Unstructured chat transcript | Git/PR-ready 6-section `decision.md` (ADR + Crux Matrix) & replayable `trace.json` |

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

```bash
npm install
npm run build
cp .env.example .env
# Fill DECRUX_BASE_URL, DECRUX_API_KEY, and DECRUX_MODEL in .env

# 1. Run a full adversarial deliberation (with settlement + compact ledger)
node dist/cli/index.js run "Should we migrate our job queue from Redis BullMQ to Postgres SKIP LOCKED?" \
  --preset arch-review \
  --position-a "Migrate to Postgres SKIP LOCKED to reduce middleware count" \
  --position-b "Keep managed Redis BullMQ to avoid DB write amplification and shared blast radius" \
  --out ./out/pg-queue

# 2. Fast interactive mode (2 rounds, settlement, compact ledger)
node dist/cli/index.js run "Should AI PR review be a blocking CI gate?" --fast --out ./out/fast-check

# 3. Launch the offline Local Web Viewer (live SSE reload, Rendered Markdown, Revision Diffs, SVG Graph)
node dist/cli/index.js view ./out --port 4173

# 4. Run Naive vs decrux comparison or multi-preset Eval Suite
npx tsx scripts/compare-naive.ts "Should we split our monolith at 15 engineers?"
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
