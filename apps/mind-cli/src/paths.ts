import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** apps/mind-cli/{src,dist}/paths.* sits three levels below the repository root. */
const here = dirname(fileURLToPath(import.meta.url));
export const repoRoot = resolve(here, '../../..');

/** Written next to `main.js` in an installed runtime (`<MIND home>/runtime`). Its presence is how the bundle knows it is one. */
export const RUNTIME_MARKER = 'mind-runtime.json';
const bundled = existsSync(join(here, RUNTIME_MARKER));

/** The runtime keeps the files the CLI reads at `templates/` and `data/` beside `main.js`; a checkout keeps them in the repository. */
const asset = (inRuntime: string, inRepo: string): string => (bundled ? join(here, inRuntime) : join(repoRoot, inRepo));

/**
 * The `mind` entry point this process is running: the built one in the checkout, or the bundle itself when it runs from
 * MIND home. Setup bundles the CLI into MIND home and points the extensions at that copy, and what the watcher and
 * a worker start for a job must be the same copy, not a path into a checkout the bundle cannot see.
 */
export const mindCliFile = bundled ? join(here, 'main.js') : join(repoRoot, 'apps', 'mind-cli', 'dist', 'main.js');
export const extensionsDir = join(repoRoot, 'extensions');
/** The role templates the job harness gives its agents. */
export const rolesDir = asset('templates/roles', 'templates/roles');
/** The resident presets `mind residents seed` reads. */
export const presetsDir = asset('templates/presets', 'templates/presets');
export const templatesDir = asset('templates/workspace', 'templates/workspace');
export const mcpPolicyFile = asset('data/mcp-policy.json', 'apps/mind-cli/data/mcp-policy.json');

export const officeAssetsDir = asset('data/office', 'apps/mind-cli/data/office');

export const defaultMindHome = (): string => join(homedir(), 'mind-home');

export function expandHome(p: string, home: string = homedir()): string {
  return p === '~' ? home : p.startsWith('~/') ? join(home, p.slice(2)) : p;
}
/** The Python program the openhands runner starts, with the desk's beside it. The harness cannot find it itself: it is also bundled into plugins, and OpenClaw refuses a plugin that looks for files beside its own code. */
export const openHandsDriver = asset('openhands/driver.py', 'services/harness/openhands/driver.py');
