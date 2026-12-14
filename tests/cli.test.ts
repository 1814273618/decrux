import fs from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildCli, isDirectCliExecution, resolveRunOptions } from '../src/cli/index.js';
import { PACKAGE_VERSION } from '../src/index.js';

function parseRunFlags(args: string[]) {
  const cli = buildCli();
  const runCmd = cli.commands.find((c) => c.name() === 'run');
  if (!runCmd) {
    throw new Error('Expected run subcommand on CLI');
  }
  runCmd.exitOverride();
  // Parse only the run subcommand options without executing the network action.
  const parsed = runCmd.parseOptions(args);
  expect(parsed.unknown).toEqual([]);
  return resolveRunOptions(runCmd.opts(), runCmd);
}

describe('CLI Packaging, Entrypoint & Option Precedence', () => {
  it('applies --fast defaults while honoring explicit --no-settlement, --no-compact, and --max-rounds=N', () => {
    expect(parseRunFlags(['--fast'])).toEqual({
      maxRounds: 2,
      maxGateRetries: 2,
      settlementPhase: true,
      compactLedger: true,
    });

    expect(parseRunFlags(['--fast', '--max-rounds=3'])).toEqual({
      maxRounds: 3,
      maxGateRetries: 2,
      settlementPhase: true,
      compactLedger: true,
    });

    expect(parseRunFlags(['--fast', '--max-rounds', '3'])).toEqual({
      maxRounds: 3,
      maxGateRetries: 2,
      settlementPhase: true,
      compactLedger: true,
    });

    expect(parseRunFlags(['--fast', '-r', '5'])).toEqual({
      maxRounds: 5,
      maxGateRetries: 2,
      settlementPhase: true,
      compactLedger: true,
    });

    expect(parseRunFlags(['--fast', '--no-settlement'])).toEqual({
      maxRounds: 2,
      maxGateRetries: 2,
      settlementPhase: false,
      compactLedger: true,
    });

    expect(parseRunFlags(['--fast', '--no-compact'])).toEqual({
      maxRounds: 2,
      maxGateRetries: 2,
      settlementPhase: true,
      compactLedger: false,
    });

    expect(parseRunFlags(['--no-settlement', '--no-compact'])).toEqual({
      maxRounds: 4,
      maxGateRetries: 2,
      settlementPhase: false,
      compactLedger: false,
    });

    // Reject invalid integer values instead of falling back to --fast default or truncating decimals/suffixes.
    for (const badArgs of [
      ['--fast', '--max-rounds=0'],
      ['--fast', '--max-rounds=abc'],
      ['--fast', '--max-rounds=3.5'],
      ['--fast', '--max-rounds=3foo'],
      ['--fast', '-r=3'],
    ]) {
      expect(() => parseRunFlags(badArgs)).toThrow(/positive integer/i);
    }
  });

  it('wires Commander parseAsync option sources into run action resolveRunOptions identically', async () => {
    const cli = buildCli();
    const runCmd = cli.commands.find((c) => c.name() === 'run')!;
    let captured: ReturnType<typeof resolveRunOptions> | undefined;
    runCmd.action((_question: string, opts, command) => {
      captured = resolveRunOptions(opts, command);
    });

    await cli.parseAsync([
      'node',
      'decrux',
      'run',
      'Keep monolith?',
      '--fast',
      '--no-settlement',
      '--max-rounds=3',
    ]);

    expect(captured).toEqual({
      maxRounds: 3,
      maxGateRetries: 2,
      settlementPhase: false,
      compactLedger: true,
    });
  });

  it('detects direct CLI execution across POSIX paths, symlinks, relative fallback, and Windows drive/UNC/extended paths', () => {
    const posixModuleUrl = 'file:///repo/dist/cli/index.js';
    const identity = (p: string) => p;

    expect(isDirectCliExecution('/repo/dist/cli/index.js', posixModuleUrl, identity, 'linux')).toBe(
      true,
    );
    expect(
      isDirectCliExecution(
        '/usr/local/bin/decrux',
        posixModuleUrl,
        (p) => (p === '/usr/local/bin/decrux' ? '/repo/dist/cli/index.js' : p),
        'linux',
      ),
    ).toBe(true);
    expect(
      isDirectCliExecution('/repo/scripts/compare-naive.ts', posixModuleUrl, identity, 'linux'),
    ).toBe(false);
    expect(isDirectCliExecution(undefined, posixModuleUrl, identity, 'linux')).toBe(false);

    // Relative argvEntry fallback when realpathSync throws (e.g., restricted sandbox) resolves against cwd.
    const cwdEntryUrl = `file://${path.posix.join(process.cwd().replace(/\\/g, '/'), 'dist/cli/index.js')}`;
    const throwingRealPath = () => {
      throw new Error('ENOENT');
    };
    if (process.platform !== 'win32') {
      expect(
        isDirectCliExecution('dist/cli/index.js', cwdEntryUrl, throwingRealPath, 'linux'),
      ).toBe(true);
    }

    // Windows drive letter, extended \\?\ prefix, and UNC paths
    expect(
      isDirectCliExecution(
        'c:\\Users\\dev\\decrux\\dist\\cli\\index.js',
        'file:///C:/Users/dev/decrux/dist/cli/index.js',
        identity,
        'win32',
      ),
    ).toBe(true);
    expect(
      isDirectCliExecution(
        '\\\\?\\C:\\Users\\dev\\decrux\\dist\\cli\\index.js',
        'file:///C:/Users/dev/decrux/dist/cli/index.js',
        identity,
        'win32',
      ),
    ).toBe(true);
    expect(
      isDirectCliExecution(
        '\\\\server\\share\\decrux\\dist\\cli\\index.js',
        'file://server/share/decrux/dist/cli/index.js',
        identity,
        'win32',
      ),
    ).toBe(true);
    expect(
      isDirectCliExecution(
        '\\\\?\\UNC\\server\\share\\decrux\\dist\\cli\\index.js',
        'file://server/share/decrux/dist/cli/index.js',
        identity,
        'win32',
      ),
    ).toBe(true);
    expect(
      isDirectCliExecution(
        'C:\\Users\\dev\\decrux\\scripts\\compare-naive.ts',
        'file:///C:/Users/dev/decrux/dist/cli/index.js',
        identity,
        'win32',
      ),
    ).toBe(false);
  });

  it('exposes a single PACKAGE_VERSION matching package.json and defines prepublishOnly build/test gate', async () => {
    const pkgPath = path.resolve(process.cwd(), 'package.json');
    const pkg = JSON.parse(await fs.readFile(pkgPath, 'utf8')) as {
      version: string;
      scripts?: Record<string, string>;
    };

    expect(PACKAGE_VERSION).toBe(pkg.version);
    expect(buildCli().version()).toBe(pkg.version);
    expect(pkg.scripts?.prepublishOnly).toBeDefined();
    expect(pkg.scripts?.prepublishOnly).toContain('npm run typecheck');
    expect(pkg.scripts?.prepublishOnly).toContain('npm run build');
    expect(pkg.scripts?.prepublishOnly).toContain('npm test');
  });
});
