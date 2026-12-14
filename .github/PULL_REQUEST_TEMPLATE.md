## Summary
<!-- What changed and why? Link related issue if applicable: Closes # -->

## Verification
- [ ] `npm run typecheck`
- [ ] `npm run build`
- [ ] `npm test` (offline Vitest suites pass)

## Engineering Invariants (`CONTRIBUTING.md`)
- [ ] `trace.json` (`schemaVersion: "0.1.0"`) backward compatibility preserved
- [ ] Zero untrusted free-text reflection in `formatGateFeedback`
- [ ] MCP `allowedRoot` path sandboxing intact
- [ ] No `.env`, API keys, or `out/` artifacts committed
