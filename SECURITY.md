# Security Policy

## Supported Versions

| Version | Supported |
| --- | --- |
| `0.2.x` | Yes |
| `< 0.2.0` | No |

## Reporting a Vulnerability

Please do **not** open a public GitHub issue for suspected security vulnerabilities (for example, MCP filesystem sandbox escapes, prompt-injection reflection in gate feedback, XSS in the local trace viewer, or credential leakage).

Instead, report vulnerabilities privately via email to **`wsr1814273618@outlook.com`** with the subject `[SECURITY] decrux: <short summary>`.

Please include:
- Affected component (`src/mcp/`, `src/protocol/`, `src/viewer/`, `src/providers/`, or CLI)
- Reproduction steps or a minimal proof of concept
- Potential security impact and any suggested remediation

You can expect an initial acknowledgment within **72 hours**. Once confirmed, fixes will be developed privately and disclosed together with a patched release.

## Security Model & Trust Boundaries

`decrux` enforces four explicit security invariants documented in [CONTRIBUTING.md](./CONTRIBUTING.md):

1. **MCP Filesystem Sandboxing (`src/mcp/server.ts`)**: `decrux-mcp` confines `contextFiles`, `outDir`, and `path` arguments to `allowedRoot` (`--root`, `DECRUX_ALLOWED_ROOT`, or `cwd`), resolving symlinks and ancestor paths to prevent directory traversal and symlink escape.
2. **Zero-Reflection Gate Feedback (`src/protocol/gate.ts`)**: `formatGateFeedback` emits static allowlisted remediation guidance and strictly validated engine-generated ledger IDs (`^(?:C|CH)[1-9]\d*$`), avoiding reflection of untrusted model or context strings back into retry prompts.
3. **Offline Local Trace Viewer (`src/viewer/server.ts`, `src/viewer/assets/app.ts`)**: Binds to `127.0.0.1` by default, loads zero external CDN scripts, escapes rendered Markdown/SVG content, and only serves traces discovered inside the configured target directory.
4. **Credential & Artifact Hygiene**: Provider API keys are read exclusively from environment variables or local `.env` files (gitignored) and are never written to `decision.md` or `trace.json`.
