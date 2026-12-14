import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

function loadPackageVersion(): string {
  try {
    const pkg = require('../package.json') as { version?: unknown };
    if (typeof pkg.version === 'string' && pkg.version.trim().length > 0) {
      return pkg.version.trim();
    }
  } catch {
    // Fallback if package metadata is unavailable in a bundled environment.
  }
  return '0.0.0';
}

/** Single runtime version source read from package.json. */
export const PACKAGE_VERSION: string = loadPackageVersion();
