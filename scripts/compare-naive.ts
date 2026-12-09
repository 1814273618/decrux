#!/usr/bin/env tsx
/**
 * Standalone comparison runner: Naive two-AI free chat vs decrux adversarial protocol.
 *
 * Usage:
 *   npx tsx scripts/compare-naive.ts "Should we migrate our queue from Redis BullMQ to Postgres?"
 *   npx tsx scripts/compare-naive.ts "<question>" --preset arch-review --max-rounds 3 --out ./out/compare
 */
import { buildCli } from '../src/cli/index.js';

const userArgs = process.argv.slice(2);
const forwardedArgv = [process.argv[0] ?? 'node', process.argv[1] ?? 'compare-naive.ts', 'compare', ...userArgs];

buildCli()
  .parseAsync(forwardedArgv)
  .catch((err: unknown) => {
    const message = err instanceof Error ? err.message : String(err);
    process.stderr.write(`compare-naive error: ${message}\n`);
    process.exitCode = 1;
  });
