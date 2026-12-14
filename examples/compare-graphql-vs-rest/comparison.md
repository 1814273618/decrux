# decrux vs Naive Two-AI Chat Comparison

> Question: **Should a 25-engineer SaaS platform with web, iOS, and third-party API consumers adopt GraphQL Federation or keep typed OpenAPI REST BFFs?**
> Models: Agent A = `deepseek-v4.1-flash`, Agent B = `deepseek-v4.1-flash` · Preset: `arch-review`

| Dimension | Naive Free-Form Chat | decrux Protocol |
| --- | --- | --- |
| Blind Initial Isolation | No (Agent B anchored by Agent A turn 1) | Yes (Phase 0 parallel Blind Draft) |
| Rounds Executed | 3 | 4 (stopped via `SETTLEMENT_COMPLETED`) |
| Sycophancy Phrase Hits (Free-Chat Heuristic) | **1** (1/6 turns) | Enforced via typed Claim Ledger |
| First Premature Agreement Signal | Round 1 | Programmatically blocked in R1–R2 |
| Blocked Premature / Unsubstantiated Concessions | 0 (no gate) | **0** (0 total gate rejections) |
| Typed Claims Tracked | 0 | 18 (8 active, 10 revised, 0 killed) |
| Unverified Claims Explicitly Tagged | 0 | 3 `[UNVERIFIED]` |
| Formal Challenges Tracked | 0 | 14 (0 killed, 10 revised, 4 rebutted, 0 open) |
| Verdict Discipline | Unstructured prose | `UNRESOLVED_SPLIT` + Crux Matrix |
| Output Artifact | 1099 words of raw chat prose | `decision.md` (ADR) + `trace.json` |
| Total Tokens | 7,863 | 58,014 |
| Wall-Clock Duration | 14.11s | 133.59s |

## Artifact Files

- `decision.md` — Compiled ADR-style decision record from `decrux`
- `trace.json` — Full structured event trace from `decrux`
- `naive-transcript.md` — Raw transcript from naive two-AI free chat
