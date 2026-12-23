import { execFile } from 'node:child_process';
import { basename } from 'node:path';
import { currentBranch } from './checkout.js';
import { git } from './git.js';
import { openProjects } from './projects.js';
import { describeFinding, scanDiff } from './secrets.js';
import { repoRoot } from './worktrees.js';

/** Runs `gh` with these arguments in `cwd` and returns its stdout. Rejects with gh's own message. */
export type GhRun = (args: readonly string[], cwd: string) => Promise<string>;

export const runGh: GhRun = (args, cwd) =>
  new Promise((resolve, reject) => {
    execFile('gh', [...args], { cwd, timeout: 120_000, env: { ...process.env, GH_PROMPT_DISABLED: '1', GIT_TERMINAL_PROMPT: '0', NO_COLOR: '1' } }, (err, stdout, stderr) => {
      if (err === null) return resolve(stdout);
      const missing = (err as NodeJS.ErrnoException).code === 'ENOENT';
      reject(new Error(`gh ${args.slice(0, 2).join(' ')} failed: ${missing ? 'the gh CLI is not installed' : stderr.trim() || err.message}`));
    });
  });

const REPO_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;

export interface CreatedRepo {
  created: boolean;
  url: string;
  visibility: string;
  branch: string;
}

/**
 * Puts a registered project's repository on the user's own GitHub account as a new private repository, and pushes the
 * branch it has checked out. It can only ever create a private one: nothing here changes, deletes or publishes a
 * repository. One that already has an `origin` is left alone and reported. Every commit is scanned first, because a
 * secret in the history would be pushed with it.
 */
export async function createPrivateRepo(home: string, input: { repo: string; name?: string | undefined; description?: string | undefined }, gh: GhRun = runGh): Promise<CreatedRepo> {
  const root = await repoRoot(input.repo).catch(() => {
    throw new Error(`${input.repo} is not inside a git repository.`);
  });
  if ((await openProjects(home).forRepo(root)) === undefined) throw new Error(`${root} is not a registered project. Register it with mind_project_add first.`);
  const branch = await currentBranch(root);
  if (branch === undefined) throw new Error(`${root} has no branch checked out, so there is nothing to push.`);
  const view = async (): Promise<Omit<CreatedRepo, 'created' | 'branch'>> => {
    const seen = JSON.parse(await gh(['repo', 'view', '--json', 'url,visibility'], root)) as { url?: unknown; visibility?: unknown };
    return { url: String(seen.url), visibility: String(seen.visibility).toLowerCase() };
  };
  if ((await git(root, ['remote'])).split('\n').includes('origin')) return { created: false, branch, ...(await view()) };

  const name = input.name ?? basename(root);
  if (!REPO_NAME.test(name)) throw new Error(`"${name}" cannot be a GitHub repository name: use letters, digits and . _ -, without an owner.`);
  const found = scanDiff(await git(root, ['log', '-p', '--no-color', '--no-ext-diff', '--format=', 'HEAD']));
  if (found.length > 0) throw new Error(`Nothing was created: the commits hold what looks like ${found.length === 1 ? 'a secret' : `${found.length} secrets`} (${found.slice(0, 3).map(describeFinding).join('; ')}). The user has to look at this first.`);
  await gh(['repo', 'create', name, '--private', '--source', root, '--remote', 'origin', '--push', ...(input.description === undefined ? [] : ['--description', input.description])], root);
  return { created: true, branch, ...(await view()) };
}
