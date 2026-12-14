# Real Deliberation Examples

All files in this directory are **unmodified outputs** produced by real LLM runs of `decrux`. You can inspect the Markdown artifacts directly on GitHub or explore every trace interactively offline (**no API key required**).

## Explore Offline in the Trace Viewer (No API Key)

```bash
npm ci
npm run build
npm run view -- ./examples --port 4173
# or: node dist/cli/index.js view ./examples --port 4173
```

Open `http://127.0.0.1:4173` to scrub step-by-step `ClaimLedger` replay snapshots, inspect word/CJK revision diffs, filter and export the SVG argument graph, and inspect rendered `decision.md`, `comparison.md`, and `naive-transcript.md`.

## Included Runs

| Directory | Language | Preset | Models (A vs B) | Stop Condition & Verdict | Highlights |
| --- | --- | --- | --- | --- | --- |
| [`compare-graphql-vs-rest/`](./compare-graphql-vs-rest/) | English | `arch-review` | `deepseek-v4.1-flash` vs `deepseek-v4.1-flash` | `SETTLEMENT_COMPLETED` · `UNRESOLVED_SPLIT` | Side-by-side Naive chat vs `decrux` (`evals/benchmarks.json` case `arch-graphql-vs-rest`): Naive 5/5 subsequent turns opened with agreement (1/6 regex-heuristic hit in Round 1; 1,099 words); `decrux` tracked 18 claims (10 revised, 3 `[UNVERIFIED]`), 14 challenges, and closed all open challenges in Round 4 Settlement. Includes [`comparison.md`](./compare-graphql-vs-rest/comparison.md), [`naive-transcript.md`](./compare-graphql-vs-rest/naive-transcript.md), [`decision.md`](./compare-graphql-vs-rest/decision.md), and `trace.json`. |
| [`hetero-redteam-gate/`](./hetero-redteam-gate/) | English | `code-redteam` | `deepseek-v4.1-flash` vs `glm-5.3` | `MAX_ROUNDS_REACHED` · `UNRESOLVED_SPLIT` | Heterogeneous-model dogfooding red-team of `decrux`'s own Anti-Sycophancy Gate (`gate.ts`): 14 claims, 8 challenges, and 1 falsified/killed claim (`C8`) in Section 4 (*Killed Ideas & Why*). Conducted during v0.1 hardening; its findings directly motivated v0.2.0 gate fixes (Round 3+ guard, hollow-challenge check, zero-reflection feedback). See [`decision.md`](./hetero-redteam-gate/decision.md). |
| [`fast-settlement-ci-gate/`](./fast-settlement-ci-gate/) | Chinese | `general` | `deepseek-v4.1-flash` vs `deepseek-v4.1-flash` | `SETTLEMENT_COMPLETED` · `UNRESOLVED_SPLIT` | Bilingual Chinese ADR compilation with Phase 1B Closing Settlement (`--fast` profile: 2 rounds + Round 3 settlement): 16 claims, 8 challenges (7 revised, 1 rebutted, 0 open). See [`decision.md`](./fast-settlement-ci-gate/decision.md). |

> **Note on header version**: `decision.md` currently prints `trace.schemaVersion` (`v0.1.0`) in its metadata banner to reflect trace format compatibility (`schemaVersion: "0.1.0"`).
