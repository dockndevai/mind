import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { build } from 'esbuild';
import { MIND_VERSION } from '@openclaw-mind/contracts';
import { mcpPolicyFile, mindCliFile, repoRoot, RUNTIME_MARKER } from './paths.js';

/** The files of an installed runtime, by path relative to `<MIND home>/runtime`. */
export type RuntimeFiles = ReadonlyMap<string, string>;
export type BuildRuntime = () => Promise<RuntimeFiles>;

export const runtimeDir = (mindHome: string): string => join(mindHome, 'runtime');
/** The `mind` CLI the extensions spawn for jobs. Setup points `mind-execution`'s `mindCli` here. */
export const runtimeCliFile = (mindHome: string): string => join(runtimeDir(mindHome), 'main.js');

const REQUIRE_SHIM = "import { createRequire as __mindCreateRequire } from 'node:module'; const require = __mindCreateRequire(import.meta.url);";

async function filesUnder(dir: string, prefix: string, out: Map<string, string>): Promise<void> {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) await filesUnder(join(dir, entry.name), `${prefix}${entry.name}/`, out);
    else if (entry.isFile()) out.set(`${prefix}${entry.name}`, await readFile(join(dir, entry.name), 'utf8'));
  }
}

/**
 * Bundles the built CLI (`apps/mind-cli/dist/main.js`, so `pnpm build` comes first) and the files it reads into one
 * self-contained folder. A Gateway started by launchd cannot read the checkout when it sits in Documents, Desktop or
 * Downloads, so jobs started from chat run from a copy in MIND home instead.
 */
export const bundleRuntime: BuildRuntime = async () => {
  const bundle = await build({
    // esbuild writes module paths relative to this folder into the bundle, so without it the text depends on where `mind` was run.
    absWorkingDir: repoRoot,
    entryPoints: [mindCliFile],
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node24',
    write: false,
    outfile: 'main.js',
    banner: { js: REQUIRE_SHIM },
    legalComments: 'none',
    logLevel: 'silent',
  });
  const main = bundle.outputFiles[0];
  if (main === undefined) throw new Error('esbuild produced no output');
  const files = new Map<string, string>([['main.js', main.text], [RUNTIME_MARKER, `${JSON.stringify({ mindVersion: MIND_VERSION }, null, 2)}\n`]]);
  await filesUnder(join(repoRoot, 'templates', 'roles'), 'templates/roles/', files);
  await filesUnder(join(repoRoot, 'templates', 'workspace'), 'templates/workspace/', files);
  await filesUnder(join(repoRoot, 'templates', 'presets'), 'templates/presets/', files);
  files.set('data/mcp-policy.json', await readFile(mcpPolicyFile, 'utf8'));
  return files;
};

/** Which of `files` the installed runtime lacks or has different. Empty when it is current. */
export async function runtimeDrift(mindHome: string, files: RuntimeFiles): Promise<string[]> {
  const drift: string[] = [];
  for (const [path, text] of files) {
    const have = await readFile(join(runtimeDir(mindHome), path), 'utf8').catch(() => undefined);
    if (have !== text) drift.push(path);
  }
  return drift;
}

/** Writes the runtime next to its final place and swaps it in, so a job starting now sees the old copy or the new one, never half of one. */
export async function installRuntime(mindHome: string, files: RuntimeFiles): Promise<void> {
  const next = `${runtimeDir(mindHome)}.next`;
  await rm(next, { recursive: true, force: true });
  for (const [path, text] of files) {
    await mkdir(dirname(join(next, path)), { recursive: true });
    await writeFile(join(next, path), text);
  }
  await rm(runtimeDir(mindHome), { recursive: true, force: true });
  await rename(next, runtimeDir(mindHome));
}

export async function removeRuntime(mindHome: string): Promise<void> {
  await rm(runtimeDir(mindHome), { recursive: true, force: true });
}
