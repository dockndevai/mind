import { mkdir, readFile, realpath, rename, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { randomBytes } from 'node:crypto';
import { machineConfigSchema, mindConfigSchema, reposFileSchema, type ReposFile } from '@openclaw-mind/contracts';
import { openProjects } from '@openclaw-mind/harness';
import { readJsonFile, writeJsonAtomic } from '@openclaw-mind/memory';
import { collectInventory, type Inventory } from './inventory.js';
import { annotate, byRecency, describeAll, discoverRepos, mindWorktrees } from './repos.js';
import { renderMachine, renderRepos } from './render.js';
import { execRun, type Run } from './run.js';

export const DEFAULT_MAX_DEPTH = 4;
export const DEFAULT_MAX_AGE_HOURS = 24;

/** Where the scan keeps things under `<MIND home>` (ARCHITECTURE: Machine inventory). */
export const machinePaths = (home: string) => ({
  config: join(home, 'machine.json'),
  repos: join(home, 'state', 'machine', 'repos.json'),
  workspace: (orchestrator: string): string => join(home, 'agents', orchestrator),
  machineMd: (orchestrator: string): string => join(home, 'agents', orchestrator, 'memory', 'machine.md'),
  reposMd: (orchestrator: string): string => join(home, 'agents', orchestrator, 'memory', 'repos.md'),
});

export interface ScanOptions {
  home: string;
  /** Where to look for repositories. Default: `roots` from `<MIND home>/machine.json`, else the user's home directory. */
  roots?: string[];
  maxDepth?: number;
  now?: () => Date;
  run?: Run;
  /** The user's home directory. */
  homeDir?: string;
  platform?: NodeJS.Platform;
  applicationDirs?: string[];
  /** Time allowed for sizing the home folders, and for walking for repositories. */
  duBudgetMs?: number;
  walkBudgetMs?: number;
}

export interface ScanSummary {
  scannedAt: string;
  reposFile: string;
  /** The files written into orchestrator workspaces. */
  written: string[];
  /** Orchestrators whose workspace folder does not exist yet, so nothing was written for them. */
  skipped: string[];
  counts: { repos: number; registered: number; apps: number; brewFormulae: number; brewCasks: number; tools: number };
  unavailable: string[];
  truncated: boolean;
}

async function writeTextAtomic(file: string, text: string): Promise<void> {
  await mkdir(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  await writeFile(tmp, text);
  await rename(tmp, file);
}

async function orchestratorIds(home: string): Promise<string[]> {
  const text = await readFile(join(home, 'mind.config.json'), 'utf8').catch(() => undefined);
  if (text === undefined) return [];
  try {
    const parsed = mindConfigSchema.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data.orchestrators.map((o) => o.id) : [];
  } catch {
    return [];
  }
}

/** Resolves a project's repositories to real paths, so a symlinked checkout still matches. */
async function registeredRepos(home: string): Promise<Map<string, string>> {
  const byPath = new Map<string, string>();
  const projects = await openProjects(home).list().catch(() => []);
  for (const p of projects) for (const r of p.repos) byPath.set(await realpath(r).catch(() => resolve(r)), p.name);
  return byPath;
}

/**
 * Looks at the machine and writes what it found: `machine.md` and `repos.md` into each orchestrator's workspace
 * `memory/` folder, and `state/machine/repos.json` for tools. Reads git metadata, never file contents. A probe that
 * fails leaves an "unavailable" note and never fails the scan.
 */
export async function runMachineScan(options: ScanOptions): Promise<ScanSummary> {
  const now = options.now ?? ((): Date => new Date());
  const homeDir = options.homeDir ?? homedir();
  const run = options.run ?? execRun(homeDir);
  const platform = options.platform ?? process.platform;
  const p = machinePaths(options.home);
  const config = await readJsonFile(p.config, machineConfigSchema, {}).catch(() => ({}) as ReturnType<typeof machineConfigSchema.parse>);
  const roots = (options.roots ?? config.roots ?? [homeDir]).map((r) => resolve(r));
  const maxDepth = options.maxDepth ?? config.maxDepth ?? DEFAULT_MAX_DEPTH;
  const startedAt = now();

  const inventory: Inventory = await collectInventory({ run, now, homeDir, platform, applicationDirs: options.applicationDirs ?? ['/Applications', join(homeDir, 'Applications')], duBudgetMs: options.duBudgetMs ?? 40_000 });

  // `git` on a Mac without the developer tools opens an install dialog, so do not call it there.
  const hasGit = platform !== 'darwin' || (await run('xcode-select', ['-p'])).status === 0;
  const discovery = hasGit
    ? await discoverRepos({ roots, maxDepth, skipPath: mindWorktrees(options.home), deadline: now().getTime() + (options.walkBudgetMs ?? 60_000), now })
    : { found: [], unreadable: 0, truncated: false };
  if (!hasGit) inventory.unavailable.push('git repositories (Xcode Command Line Tools are not installed)');
  const registered = await registeredRepos(options.home);
  const described = await describeAll(run, discovery.found);
  const repos = annotate(described, (path) => registered.get(path)).sort(byRecency);

  const file: ReposFile = { version: 1, scannedAt: startedAt.toISOString(), roots, maxDepth, repos, unreadable: discovery.unreadable, truncated: discovery.truncated };
  await writeJsonAtomic(p.repos, file);

  const written: string[] = [];
  const skipped: string[] = [];
  const machineMd = renderMachine(inventory, startedAt);
  const reposMd = renderRepos(file);
  for (const id of await orchestratorIds(options.home)) {
    if (!(await stat(p.workspace(id)).then((s) => s.isDirectory(), () => false))) {
      skipped.push(id);
      continue;
    }
    await writeTextAtomic(p.machineMd(id), machineMd);
    await writeTextAtomic(p.reposMd(id), reposMd);
    written.push(p.machineMd(id), p.reposMd(id));
  }
  return {
    scannedAt: file.scannedAt,
    reposFile: p.repos,
    written,
    skipped,
    counts: {
      repos: repos.length,
      registered: repos.filter((r) => r.project !== undefined).length,
      apps: inventory.apps.length,
      brewFormulae: inventory.brew.formulae?.length ?? 0,
      brewCasks: inventory.brew.casks?.length ?? 0,
      tools: inventory.tools.filter((t) => t.version !== undefined).length,
    },
    unavailable: inventory.unavailable,
    truncated: discovery.truncated,
  };
}

/** The last scan's repository file, or undefined when there is none or it is not ours. */
export async function readRepos(home: string): Promise<ReposFile | undefined> {
  return readJsonFile(machinePaths(home).repos, reposFileSchema.nullable(), null).then((f) => f ?? undefined, () => undefined);
}

let inFlight: Promise<ScanSummary | undefined> | undefined;

/**
 * Rescans when the last scan is older than `maxAgeHours` (default 24) or there was none. The watcher calls this
 * after each sweep without awaiting it: the scan runs on child processes and never blocks the sweep. At most one
 * runs at a time in a process, and a failure is swallowed, so the watcher is never hurt by it.
 * Returns the summary when it scanned, else undefined.
 */
export function rescanIfStale(options: ScanOptions & { maxAgeHours?: number }): Promise<ScanSummary | undefined> {
  if (inFlight !== undefined) return inFlight;
  const now = options.now ?? ((): Date => new Date());
  const maxAgeMs = (options.maxAgeHours ?? DEFAULT_MAX_AGE_HOURS) * 3_600_000;
  inFlight = (async () => {
    const last = await readRepos(options.home);
    const age = last === undefined ? Infinity : now().getTime() - Date.parse(last.scannedAt);
    return age < maxAgeMs ? undefined : runMachineScan(options);
  })()
    .catch(() => undefined)
    .finally(() => {
      inFlight = undefined;
    });
  return inFlight;
}
