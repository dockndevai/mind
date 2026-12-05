import { GITHUB_REPO, type TriageConfig } from '@openclaw-mind/contracts';
import { openProjects } from '@openclaw-mind/harness';
import { readRepos } from '@openclaw-mind/inventory';
import { execFile } from 'node:child_process';
import { stat } from 'node:fs/promises';

/** `owner/name` of a remote URL that points at github.com, in any of its spellings. Undefined for any other host. */
export function githubRepoOf(remote: string | undefined): string | undefined {
  if (remote === undefined) return undefined;
  const m = /^(?:(?:https?|ssh|git):\/\/)?(?:[^@/\s]+@)?(?:www\.)?github\.com[:/]+([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i.exec(remote.trim());
  const name = m === null ? undefined : `${m[1]}/${m[2]}`;
  return name !== undefined && GITHUB_REPO.test(name) ? name : undefined;
}

/** The URL of a checkout's `origin`. Tests replace it so no git process runs. */
export type OriginOf = (path: string) => Promise<string | undefined>;

export const gitOrigin: OriginOf = (path) =>
  new Promise((resolve) => {
    execFile('git', ['-C', path, 'config', '--get', 'remote.origin.url'], { timeout: 10_000 }, (err, stdout) => resolve(err === null && stdout.trim() !== '' ? stdout.trim() : undefined));
  });

/** The scan's record of the checkout first (no process), else git. */
export async function originOf(home: string, path: string): Promise<string | undefined> {
  const scanned = (await readRepos(home))?.repos.find((r) => r.path === path)?.remote;
  return scanned ?? (await gitOrigin(path));
}

export interface TriageRepo {
  /** `owner/name`. */
  repo: string;
  via: 'config' | 'project';
  project?: string;
}

/** The repositories a run reads: `triage.repos`, then the repositories of registered projects whose origin is on GitHub. One entry per repository. */
export async function triageRepos(home: string, cfg: Pick<TriageConfig, 'repos'>, origin: (path: string) => Promise<string | undefined> = (p) => originOf(home, p)): Promise<TriageRepo[]> {
  const out = new Map<string, TriageRepo>();
  for (const repo of cfg.repos) if (!out.has(repo.toLowerCase())) out.set(repo.toLowerCase(), { repo, via: 'config' });
  for (const project of await openProjects(home).list()) {
    // A project on a remote worker keeps its repositories on that machine, so there is no origin to read here.
    if (project.worker !== undefined) continue;
    for (const path of project.repos) {
      const repo = githubRepoOf(await origin(path));
      if (repo !== undefined && !out.has(repo.toLowerCase())) out.set(repo.toLowerCase(), { repo, via: 'project', project: project.name });
    }
  }
  return [...out.values()];
}

/**
 * The local checkout of a GitHub repository: a registered project's first, then any repository the machine scan found
 * with that origin (a main checkout before a linked worktree, the newest commit first). Undefined when none is on this machine.
 */
export async function findCheckout(home: string, repo: string, origin: (path: string) => Promise<string | undefined> = (p) => originOf(home, p)): Promise<string | undefined> {
  const want = repo.toLowerCase();
  const candidates: string[] = [];
  for (const project of await openProjects(home).list()) {
    if (project.worker !== undefined) continue;
    for (const path of project.repos) if (githubRepoOf(await origin(path))?.toLowerCase() === want) candidates.push(path);
  }
  const scanned = ((await readRepos(home))?.repos ?? [])
    .filter((r) => githubRepoOf(r.remote)?.toLowerCase() === want)
    .map((r, i) => ({ r, i }))
    .sort((a, b) => Number(a.r.kind !== 'repo') - Number(b.r.kind !== 'repo') || Number(a.r.nestedIn !== undefined) - Number(b.r.nestedIn !== undefined) || a.i - b.i);
  candidates.push(...scanned.map((s) => s.r.path));
  for (const path of candidates) if ((await stat(path).catch(() => undefined))?.isDirectory() === true) return path;
  return undefined;
}
