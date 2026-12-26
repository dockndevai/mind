import { mkdir, readdir, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path';
import { git, HARNESS_IDENTITY } from './git.js';
import { repoRoot } from './worktrees.js';

/**
 * Makes an empty git repository for a project that does not exist yet: the folder, a `main` branch and a first commit
 * with a README, because a job needs a commit to start from. It only ever adds: the folder must be new or empty, inside
 * the user's home, in a parent that exists, and not in a hidden folder, `Library` or another repository.
 * Returns the repository's real path.
 */
export async function createLocalRepo(path: string, opts: { userHome?: string } = {}): Promise<string> {
  const userHome = await realpath(opts.userHome ?? homedir());
  const asked = path === '~' || path.startsWith('~/') ? join(userHome, path.slice(1)) : path;
  if (!isAbsolute(asked)) throw new Error(`${path} is not an absolute path.`);
  const parent = await realpath(dirname(join(asked))).catch(() => {
    throw new Error(`The folder ${dirname(join(asked))} does not exist, so nothing can be made in it.`);
  });
  const target = join(parent, basename(join(asked)));
  const inside = relative(userHome, target).split(sep);
  if (inside[0] === '' || inside[0] === '..' || inside[0] === 'Library' || inside.some((s) => s.startsWith('.'))) throw new Error(`${target} is not a place for a project. Use a normal folder inside ${userHome}.`);
  const outer = await repoRoot(parent).catch(() => undefined);
  if (outer !== undefined) throw new Error(`${target} would be inside another git repository, ${outer}. Choose a folder outside it.`);

  const found = await stat(target).catch(() => undefined);
  if (found !== undefined && (!found.isDirectory() || (await readdir(target)).length > 0)) throw new Error(`${target} already exists and is not empty, so nothing was changed. If it is the user's project, register it with mind_project_add.`);
  if (found === undefined) await mkdir(target);
  try {
    await git(target, ['init', '-q', '-b', 'main']);
    await writeFile(join(target, 'README.md'), `# ${basename(target)}\n`);
    await git(target, ['add', 'README.md']);
    const hasIdentity = await git(target, ['config', 'user.email']).then((e) => e.trim() !== '', () => false);
    // A signing key would wait for a passphrase that nobody is there to type.
    await git(target, [...(hasIdentity ? [] : HARNESS_IDENTITY), '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'Start the project']);
  } catch (e) {
    // It held nothing before this call, so a failure leaves it that way and the next try starts clean.
    for (const made of ['.git', 'README.md']) await rm(join(target, made), { recursive: true, force: true });
    throw e;
  }
  return target;
}
