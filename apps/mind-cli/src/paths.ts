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

/** The built `mind` entry point in the checkout. Setup bundles it into MIND home and points the extensions at that copy. */
export const mindCliFile = join(repoRoot, 'apps', 'mind-cli', 'dist', 'main.js');
export const extensionsDir = join(repoRoot, 'extensions');
/** The role templates the job harness gives its agents. */
export const rolesDir = asset('templates/roles', 'templates/roles');
/** The resident presets `mind residents seed` reads. */
export const presetsDir = asset('templates/presets', 'templates/presets');
export const templatesDir = asset('templates/workspace', 'templates/workspace');
export const mcpPolicyFile = asset('data/mcp-policy.json', 'apps/mind-cli/data/mcp-policy.json');

export const officeAssetsDir = asset('data/office', 'apps/mind-cli/data/office');

export const defaultMindHome = (): string => join(homedir(), 'mind-home');

export function expandHome(p: string): string {
  return p === '~' ? homedir() : p.startsWith('~/') ? join(homedir(), p.slice(2)) : p;
}
