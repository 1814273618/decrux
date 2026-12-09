import fs from 'node:fs/promises';
import path from 'node:path';
import type { DeliberationTrace } from '../protocol/schema.js';
import { compileDecisionMarkdown } from './markdown.js';
import type { WrittenArtifacts } from './types.js';

export async function writeDeliberationArtifacts(
  trace: DeliberationTrace,
  outDir: string,
): Promise<WrittenArtifacts> {
  const resolvedDir = path.resolve(outDir);
  await fs.mkdir(resolvedDir, { recursive: true });

  const { markdown, compiled } = compileDecisionMarkdown(trace);
  const decisionPath = path.join(resolvedDir, 'decision.md');
  const tracePath = path.join(resolvedDir, 'trace.json');

  await Promise.all([
    fs.writeFile(decisionPath, markdown, 'utf8'),
    fs.writeFile(tracePath, JSON.stringify(trace, null, 2) + '\n', 'utf8'),
  ]);

  return {
    outDir: resolvedDir,
    decisionPath,
    tracePath,
    decisionMarkdown: markdown,
    compiled,
  };
}
