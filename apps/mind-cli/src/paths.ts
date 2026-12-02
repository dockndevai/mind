import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** apps/mind-cli/{src,dist}/paths.* sits three levels below the repository root. */
const here = dirname(fileURLToPath(import.meta.url));
export const repoRoot = resolve(here, '../../..');
/** The built `mind` entry point. The execution extension runs jobs through it. */
export const mindCliFile = join(repoRoot, 'apps', 'mind-cli', 'dist', 'main.js');
export const extensionsDir = join(repoRoot, 'extensions');
/** The role templates the job harness gives its agents. */
export const rolesDir = join(repoRoot, 'templates', 'roles');
/** The resident presets `mind residents seed` reads. */
export const presetsDir = join(repoRoot, 'templates', 'presets');
export const templatesDir = join(repoRoot, 'templates', 'workspace');
export const mcpPolicyFile = join(repoRoot, 'apps', 'mind-cli', 'data', 'mcp-policy.json');

export const officeAssetsDir = join(repoRoot, 'apps', 'mind-cli', 'data', 'office');

export const defaultMindHome = (): string => join(homedir(), 'mind-home');

export function expandHome(p: string): string {
  return p === '~' ? homedir() : p.startsWith('~/') ? join(homedir(), p.slice(2)) : p;
}
