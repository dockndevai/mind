import type { PushRecord, PushTarget } from '@openclaw-mind/contracts';
import { git, REMOTE } from './git.js';

/**
 * ARCHITECTURE: Worktrees (direct mode). The git commands the harness itself runs in a project's own checkout:
 * reading its state, the pull before a build and the push the user asked for. Job agents never run these.
 */

const quiet = async (repo: string, args: readonly string[]): Promise<string | undefined> => {
  try {
    const out = (await git(repo, args)).trim();
    return out === '' ? undefined : out;
  } catch {
    return undefined;
  }
};

const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** The branch the checkout has checked out, or undefined for a detached HEAD. */
export const currentBranch = (repo: string): Promise<string | undefined> => quiet(repo, ['symbolic-ref', '--short', '-q', 'HEAD']);

/** Files with uncommitted changes, untracked ones included, as `git status --porcelain` lists them. */
export async function changedFiles(repo: string): Promise<string[]> {
  return (await git(repo, ['status', '--porcelain'])).split('\n').filter((l) => l.trim() !== '');
}

export const head = async (repo: string): Promise<string> => (await git(repo, ['rev-parse', 'HEAD'])).trim();

/** Where `branch` pulls from and pushes to: its remote, the remote's branch, and the name git shows, such as origin/main. */
export interface Upstream {
  remote: string;
  target: string;
  name: string;
}

export async function upstreamOf(repo: string, branch: string): Promise<Upstream | undefined> {
  const remote = await quiet(repo, ['config', '--get', `branch.${branch}.remote`]);
  const target = await quiet(repo, ['config', '--get', `branch.${branch}.merge`]);
  const name = await quiet(repo, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', `${branch}@{upstream}`]);
  return remote === undefined || target === undefined || name === undefined ? undefined : { remote, target, name };
}

/** `git pull --ff-only` from the upstream of the branch checked out. Throws with git's words when it cannot fast-forward. */
export async function pullFastForward(repo: string): Promise<{ from: string; to: string }> {
  const from = await head(repo);
  await git(repo, ['pull', '--ff-only'], REMOTE);
  return { from, to: await head(repo) };
}

/** The commits `branch` has that its upstream lacks, or undefined when it has no upstream or nothing to push. */
export async function pushTarget(repo: string, branch: string): Promise<PushTarget | undefined> {
  const up = await upstreamOf(repo, branch);
  if (up === undefined) return undefined;
  const commits = Number((await quiet(repo, ['rev-list', '--count', `${up.name}..refs/heads/${branch}`])) ?? 0);
  return commits > 0 ? { upstream: up.name, commits } : undefined;
}

/**
 * The local branches with commits that are on no branch of any remote, as git last saw the remotes. A commit pushed under
 * another branch's name counts as pushed. Undefined when the repository has no remote or git cannot read it.
 */
export async function unpushedBranches(repo: string): Promise<{ branch: string; commits: number }[] | undefined> {
  if ((await quiet(repo, ['remote'])) === undefined) return undefined;
  const branches = (await quiet(repo, ['for-each-ref', '--format=%(refname)', 'refs/heads']))?.split('\n') ?? [];
  const out: { branch: string; commits: number }[] = [];
  for (const ref of branches) {
    const commits = Number((await quiet(repo, ['rev-list', '--count', ref, '--not', '--remotes'])) ?? 0);
    if (commits > 0) out.push({ branch: ref.replace(/^refs\/heads\//, ''), commits });
  }
  return out;
}

/**
 * Pushes `branch` to its upstream. Never forced: a push the remote would have to rewrite history for fails, and the
 * failure is reported, not retried another way.
 */
export async function pushBranch(repo: string, branch: string): Promise<Omit<PushRecord, 'at'>> {
  const up = await upstreamOf(repo, branch);
  if (up === undefined) return { remote: '(none)', target: branch, commits: 0, ok: false, detail: `${branch} has no upstream branch any more` };
  const commits = (await pushTarget(repo, branch))?.commits ?? 0;
  try {
    await git(repo, ['push', up.remote, `refs/heads/${branch}:${up.target}`], REMOTE);
    return { remote: up.remote, target: up.target, commits, ok: true, detail: '' };
  } catch (e) {
    return { remote: up.remote, target: up.target, commits, ok: false, detail: errorText(e) };
  }
}
