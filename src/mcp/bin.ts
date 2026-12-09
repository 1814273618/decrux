#!/usr/bin/env node
import { startMcpStdioServer } from './index.js';

function parseRootArg(argv: string[]): { allowedRoot?: string } {
  const idx = argv.indexOf('--root');
  if (idx !== -1 && argv[idx + 1]) {
    return { allowedRoot: argv[idx + 1] };
  }
  if (argv.includes('--no-sandbox')) {
    return { allowedRoot: undefined };
  }
  return {
    allowedRoot: process.env.DECRUX_ALLOWED_ROOT?.trim() || process.cwd(),
  };
}

startMcpStdioServer(parseRootArg(process.argv.slice(2))).catch((err: unknown) => {
  const message = err instanceof Error ? err.message : String(err);
  process.stderr.write(`decrux-mcp fatal error: ${message}\n`);
  process.exitCode = 1;
});
