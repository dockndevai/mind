import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);

/** Identity for commits the harness makes itself, so a machine with no git identity still works. */
export const HARNESS_IDENTITY = ['-c', 'user.name=MIND harness', '-c', 'user.email=harness@mind.local'] as const;

/** For commands that reach a remote: git never waits on a password prompt, and gives up after `timeoutMs`. */
export const REMOTE = { env: { ...process.env, GIT_TERMINAL_PROMPT: '0' }, timeoutMs: 120_000 } as const;

export async function git(cwd: string, args: readonly string[], opts: { env?: NodeJS.ProcessEnv; timeoutMs?: number } = {}): Promise<string> {
  try {
    const { stdout } = await run('git', [...args], { cwd, maxBuffer: 32 * 1024 * 1024, ...(opts.env === undefined ? {} : { env: opts.env }), ...(opts.timeoutMs === undefined ? {} : { timeout: opts.timeoutMs }) });
    return stdout;
  } catch (e) {
    const err = e as { stderr?: string; message: string };
    throw new Error(`git ${args.join(' ')} failed in ${cwd}: ${(err.stderr ?? err.message).trim()}`);
  }
}

/** How many commits `head` (HEAD by default) of `branchDir` has that `baseRef` does not. 0 when the directory is gone. */
export async function commitsAhead(branchDir: string, baseRef: string, head = 'HEAD'): Promise<number> {
  try {
    return Number((await git(branchDir, ['rev-list', '--count', `${baseRef}..${head}`])).trim());
  } catch {
    return 0;
  }
}

/** Lines added plus removed between `baseRef` and HEAD. Zero for a directory git cannot read. */
export async function changedLines(branchDir: string, baseRef: string): Promise<number> {
  try {
    const out = await git(branchDir, ['diff', '--numstat', `${baseRef}..HEAD`]);
    return out.split('\n').reduce((n, l) => {
      const [a, d] = l.split('\t');
      return n + (Number(a) || 0) + (Number(d) || 0);
    }, 0);
  } catch {
    return 0;
  }
}

/** Commits whatever the agent left uncommitted, so work is never lost on a branch nobody committed. Returns true when it committed. */
export async function commitLeftovers(worktree: string, message: string): Promise<boolean> {
  if ((await git(worktree, ['status', '--porcelain'])).trim() === '') return false;
  await git(worktree, ['add', '-A']);
  await git(worktree, [...HARNESS_IDENTITY, 'commit', '-m', message]);
  return true;
}
