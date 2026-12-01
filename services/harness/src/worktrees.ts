import { access, rm } from 'node:fs/promises';
import { git } from './git.js';

const exists = (p: string): Promise<boolean> => access(p).then(() => true, () => false);

/** The commit `ref` names in `repo`, or a readable error. Also proves `repo` is a git repository with history. */
export async function resolveCommit(repo: string, ref: string): Promise<string> {
  try {
    return (await git(repo, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`])).trim();
  } catch {
    throw new Error(`${repo} is not a git repository with a commit "${ref}". Give --repo a repository that has at least one commit.`);
  }
}

/** The repository's top-level directory, so a job started from a subdirectory still works on the whole repo. */
export const repoRoot = async (path: string): Promise<string> => (await git(path, ['rev-parse', '--show-toplevel'])).trim();

const hasBranch = async (repo: string, branch: string): Promise<boolean> => {
  try {
    await git(repo, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`]);
    return true;
  } catch {
    return false;
  }
};

/**
 * Gives an agent its own checkout: `git worktree add` on `branch`, cut from `base` on first use.
 * A retry finds the worktree already there and reuses it, so work on the branch is kept.
 */
export async function ensureWorktree(opts: { repo: string; path: string; branch: string; base: string }): Promise<void> {
  if (await exists(opts.path)) return;
  const { repo, path, branch, base } = opts;
  await git(repo, (await hasBranch(repo, branch)) ? ['worktree', 'add', path, branch] : ['worktree', 'add', '-b', branch, path, base]);
}

/** Removes a worktree's checkout and keeps its branch. A missing worktree is not an error. */
export async function removeWorktree(repo: string, path: string): Promise<void> {
  if (!(await exists(path))) {
    await git(repo, ['worktree', 'prune']).catch(() => undefined);
    return;
  }
  try {
    await git(repo, ['worktree', 'remove', '--force', path]);
  } catch {
    await rm(path, { recursive: true, force: true });
    await git(repo, ['worktree', 'prune']).catch(() => undefined);
  }
}
