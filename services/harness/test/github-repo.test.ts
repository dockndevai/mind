import { execFileSync } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createPrivateRepo, openProjects, type GhRun } from '../src/index.js';
import { fixture, git } from './helpers.js';

/** A `gh` that records its calls and, on create, adds the remote as the real one does. */
function fakeGh() {
  const calls: string[][] = [];
  const gh: GhRun = async (args, cwd) => {
    calls.push([...args]);
    if (args[1] === 'create') execFileSync('git', ['remote', 'add', 'origin', 'https://github.com/me/x.git'], { cwd });
    return args[1] === 'view' ? '{"url":"https://github.com/me/x","visibility":"PRIVATE"}' : '';
  };
  return { gh, calls };
}

async function registered() {
  const fx = await fixture();
  await openProjects(fx.home).add({ name: 'p', repo: fx.repo });
  return fx;
}

describe('createPrivateRepo', () => {
  it('creates a private repository, pushes the branch, and reports where it is', async () => {
    const { home, repo } = await registered();
    const { gh, calls } = fakeGh();
    expect(await createPrivateRepo(home, { repo, name: 'my-plugin', description: 'A plugin' }, gh)).toEqual({ created: true, branch: 'main', url: 'https://github.com/me/x', visibility: 'private' });
    expect(calls[0]).toEqual(['repo', 'create', 'my-plugin', '--private', '--source', repo, '--remote', 'origin', '--push', '--description', 'A plugin']);
  });

  it('changes nothing when the repository already has an origin, so asking twice is safe', async () => {
    const { home, repo } = await registered();
    const { gh, calls } = fakeGh();
    await createPrivateRepo(home, { repo }, gh);
    expect(await createPrivateRepo(home, { repo }, gh)).toMatchObject({ created: false });
    expect(calls.filter((c) => c[1] === 'create')).toHaveLength(1);
  });

  it('refuses a repository that is not a project, and a name that is an option or names another owner', async () => {
    const { home, repo } = await fixture();
    const { gh, calls } = fakeGh();
    await expect(createPrivateRepo(home, { repo }, gh)).rejects.toThrow(/not a registered project/);
    await openProjects(home).add({ name: 'p', repo });
    for (const name of ['--public', 'someone/else']) await expect(createPrivateRepo(home, { repo, name }, gh)).rejects.toThrow(/cannot be a GitHub repository name/);
    expect(calls).toEqual([]);
  });

  it('creates nothing when an old commit holds a secret, even one removed since', async () => {
    const { home, repo } = await registered();
    const { gh, calls } = fakeGh();
    const key = `AKIA${'Q7RT2MZK9XWB4LPD'}`;
    await writeFile(join(repo, 'k.txt'), `${key}\n`);
    git(repo, 'add', '.');
    git(repo, 'commit', '-q', '-m', 'k');
    git(repo, 'rm', '-q', 'k.txt');
    git(repo, 'commit', '-q', '-m', 'gone');
    const refused = await createPrivateRepo(home, { repo }, gh).catch((e: Error) => e.message);
    expect(refused).toMatch(/Nothing was created.*k\.txt:1 aws-access-key/);
    expect(refused).not.toContain(key);
    expect(calls).toEqual([]);
  });
});
