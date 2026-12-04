import { readdir, realpath } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path';
import type { RepoKind, RepoRecord } from '@openclaw-mind/contracts';
import { remoteNameOf, sanitizeRemote } from './parse.js';
import { mapPool, outputOf, type Run } from './run.js';

/** Folders the walk never enters: caches, build output, dependencies, and macOS folders that ask the user for permission. */
export const DEFAULT_SKIP = [
  'Library', 'node_modules', '.cache', '.Trash', 'vendor', 'dist', 'build', '.git',
  'Pictures', 'Movies', 'Music', '.npm', '.pnpm-store', '.cargo', '.rustup', '.gradle', '.m2', '.docker', '.venv', 'venv', '__pycache__',
] as const;

export interface Found {
  path: string;
  kind: RepoKind;
}

export interface Discovery {
  found: Found[];
  unreadable: number;
  truncated: boolean;
}

export interface DiscoverOptions {
  roots: string[];
  maxDepth: number;
  skip?: readonly string[];
  /** MIND's own worktrees: jobs' checkouts are not the user's repositories. */
  skipPath?: (path: string) => boolean;
  deadline: number;
  now: () => Date;
}

/** Looks for `.git` entries from each root down to `maxDepth`. Never follows a symlink, never reads a file. */
export async function discoverRepos(o: DiscoverOptions): Promise<Discovery> {
  const skip = new Set(o.skip ?? DEFAULT_SKIP);
  const seen = new Set<string>();
  const found: Found[] = [];
  let unreadable = 0;
  let truncated = false;
  const queue: Array<{ dir: string; depth: number }> = [];
  for (const root of o.roots) {
    const real = await realpath(root).catch(() => undefined);
    if (real === undefined) unreadable += 1;
    else if (!seen.has(real)) {
      seen.add(real);
      queue.push({ dir: real, depth: 0 });
    }
  }
  while (queue.length > 0) {
    if (o.now().getTime() > o.deadline) {
      truncated = true;
      break;
    }
    const { dir, depth } = queue.shift() as { dir: string; depth: number };
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => undefined);
    if (entries === undefined) {
      unreadable += 1;
      continue;
    }
    const git = entries.find((e) => e.name === '.git');
    if (git !== undefined) found.push({ path: dir, kind: git.isDirectory() ? 'repo' : 'worktree' });
    if (depth >= o.maxDepth) continue;
    for (const e of entries) {
      if (!e.isDirectory() || skip.has(e.name)) continue;
      const child = join(dir, e.name);
      if (o.skipPath?.(child) === true || seen.has(child)) continue;
      seen.add(child);
      queue.push({ dir: child, depth: depth + 1 });
    }
  }
  return { found, unreadable, truncated };
}

/** `<home>/projects/<project>/worktrees`: where jobs' agents work. */
export const mindWorktrees = (home: string) => {
  const projects = join(resolve(home), 'projects');
  return (path: string): boolean => basename(path) === 'worktrees' && dirname(dirname(path)) === projects;
};

const GIT = ['--no-optional-locks', '-c', 'core.fsmonitor=false', '-c', 'core.quotepath=off'];
const git = (run: Run, path: string, args: string[], timeoutMs = 15_000) => run('git', [...GIT, '-C', path, ...args], { timeoutMs });

interface Status {
  branch?: string;
  detached?: boolean;
  upstream?: string;
  ahead?: number;
  behind?: number;
  changedFiles: number;
}

/** `git status --porcelain=v2 --branch`: branch headers, then one line per changed or untracked path. */
export function parseStatus(text: string): Status {
  const s: Status = { changedFiles: 0 };
  for (const line of text.split('\n')) {
    if (line === '') continue;
    if (!line.startsWith('# ')) {
      s.changedFiles += 1;
      continue;
    }
    const head = /^# branch\.head (.+)$/.exec(line)?.[1];
    if (head === '(detached)') s.detached = true;
    else if (head !== undefined) s.branch = head;
    const upstream = /^# branch\.upstream (.+)$/.exec(line)?.[1];
    if (upstream !== undefined) s.upstream = upstream;
    const ab = /^# branch\.ab \+(\d+) -(\d+)$/.exec(line);
    if (ab !== null) {
      s.ahead = Number(ab[1]);
      s.behind = Number(ab[2]);
    }
  }
  return s;
}

/** The `origin` remote's URL, else the first remote's, from `git config --get-regexp`. */
export function pickRemote(text: string): string | undefined {
  const rows = text.split('\n').flatMap((l) => {
    const m = /^remote\.(.+)\.url (.+)$/.exec(l.trim());
    return m === null ? [] : [{ name: m[1] as string, url: m[2] as string }];
  });
  return (rows.find((r) => r.name === 'origin') ?? rows[0])?.url;
}

const pathOf = (base: string, p: string): string => (isAbsolute(p) ? p : resolve(base, p));

/** A `.git` file marks a linked worktree (its git dir is under `<main>/.git/worktrees`) or a submodule (under `modules`). */
async function classify(run: Run, f: Found): Promise<Pick<RepoRecord, 'kind' | 'mainCheckout'>> {
  if (f.kind === 'repo') return { kind: 'repo' };
  const out = outputOf(await git(run, f.path, ['rev-parse', '--git-dir', '--git-common-dir']));
  const [gitDir, common] = (out ?? '').split('\n').map((l) => l.trim());
  if (gitDir === undefined || gitDir === '') return { kind: 'worktree' };
  if (gitDir.includes(`${sep}modules${sep}`) || gitDir.includes('/modules/')) return { kind: 'submodule' };
  return { kind: 'worktree', ...(common === undefined || common === '' ? {} : { mainCheckout: dirname(pathOf(f.path, common)) }) };
}

/** Reads one repository's state through git. A repository git refuses to read is still listed, with what is known. */
export async function describeRepo(run: Run, f: Found): Promise<RepoRecord> {
  const [kind, status, log, remotes] = await Promise.all([
    classify(run, f),
    git(run, f.path, ['status', '--porcelain=v2', '--branch', '--untracked-files=normal'], 30_000),
    git(run, f.path, ['log', '-1', '--format=%cI%x1f%s']),
    git(run, f.path, ['config', '--get-regexp', '^remote\\..*\\.url$']),
  ]);
  const record: RepoRecord = { path: f.path, name: basename(f.path), ...kind };
  const url = outputOf(remotes) === undefined ? undefined : pickRemote(outputOf(remotes) as string);
  const remote = url === undefined ? undefined : sanitizeRemote(url);
  if (remote !== undefined && remote !== '') {
    record.remote = remote;
    const named = remoteNameOf(remote);
    if (named !== undefined) record.remoteName = named;
  }
  if (status.status === 0) {
    const s = parseStatus(status.stdout);
    if (s.branch !== undefined) record.branch = s.branch;
    if (s.detached === true) record.detached = true;
    if (s.upstream !== undefined) record.upstream = s.upstream;
    if (s.ahead !== undefined) record.ahead = s.ahead;
    if (s.behind !== undefined) record.behind = s.behind;
    record.dirty = s.changedFiles > 0;
    record.changedFiles = s.changedFiles;
  }
  const [at, ...subject] = (outputOf(log) ?? '').split('\x1f');
  if (at !== undefined && at !== '') {
    record.lastCommitAt = at;
    const text = subject.join('\x1f').trim();
    if (text !== '') record.lastCommitSubject = text.slice(0, 200);
  }
  return record;
}

/** Newest commit first. A repository with no commit goes last. */
export const byRecency = (a: RepoRecord, b: RepoRecord): number =>
  (b.lastCommitAt === undefined ? 0 : Date.parse(b.lastCommitAt)) - (a.lastCommitAt === undefined ? 0 : Date.parse(a.lastCommitAt)) || a.path.localeCompare(b.path);

/** Marks each repo that sits inside another one, and the MIND project that registered it. */
export function annotate(repos: RepoRecord[], projectOf: (path: string) => string | undefined): RepoRecord[] {
  const containers = repos.filter((r) => r.kind === 'repo').map((r) => r.path);
  return repos.map((r) => {
    const parent = containers.filter((c) => c !== r.path && r.path.startsWith(c + sep)).sort((a, b) => b.length - a.length)[0];
    const project = projectOf(r.path);
    return { ...r, ...(parent === undefined ? {} : { nestedIn: parent }), ...(project === undefined ? {} : { project }) };
  });
}

export async function describeAll(run: Run, found: readonly Found[]): Promise<RepoRecord[]> {
  return mapPool(found, 8, (f) => describeRepo(run, f));
}
