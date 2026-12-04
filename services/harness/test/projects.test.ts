import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { loadPolicy } from '@openclaw-mind/policy';
import { describe, expect, it } from 'vitest';
import { openProjects } from '../src/projects.js';
import { fixture, git, harnessFor } from './helpers.js';

const projectFile = (home: string, name: string): Promise<Record<string, unknown>> => readFile(join(home, 'projects', name, 'project.json'), 'utf8').then((t) => JSON.parse(t) as Record<string, unknown>);

describe('the project registry', () => {
  it('registers a repository under a name, with the defaults filled in', async () => {
    const { home, repo } = await fixture();
    const r = await openProjects(home).add({ name: 'mind', repo });
    expect(r).toMatchObject({ created: true, added: true, entry: { name: 'mind', repos: [repo], maxActiveJobs: 1 } });
    expect(await projectFile(home, 'mind')).toEqual({ name: 'mind', repos: [repo], maxActiveJobs: 1 });
  });

  it('is idempotent, keeps what the file already says, and adds a second repository', async () => {
    const { home, repo, root } = await fixture();
    const reg = openProjects(home);
    await reg.add({ name: 'mind', repo, maxActiveJobs: 3, policy: '/somewhere/policy.json' });
    expect(await reg.add({ name: 'mind', repo })).toMatchObject({ created: false, added: false });
    const second = join(root, 'second');
    await mkdir(second);
    git(second, 'init', '-q', '-b', 'main');
    await writeFile(join(second, 'a'), 'a');
    git(second, 'add', '.');
    git(second, 'commit', '-q', '-m', 'init');
    await reg.add({ name: 'mind', repo: second });
    expect(await projectFile(home, 'mind')).toEqual({ name: 'mind', repos: [repo, await realpath(second)], maxActiveJobs: 3, policy: '/somewhere/policy.json' });
  });

  it('refuses a repository that already belongs to another project, a path that is not a repository and a bad name', async () => {
    const { home, repo, root } = await fixture();
    const reg = openProjects(home);
    await reg.add({ name: 'mind', repo });
    await expect(reg.add({ name: 'other', repo })).rejects.toThrow(/already belongs to project mind/);
    await expect(reg.add({ name: 'x', repo: root })).rejects.toThrow(/not inside a git repository/);
    await expect(reg.add({ name: '../evil', repo })).rejects.toThrow(/cannot be a project name/);
  });

  it('lists projects by name, reading a file that only sets maxActiveJobs', async () => {
    const { home, repo } = await fixture();
    await mkdir(join(home, 'projects', 'legacy'), { recursive: true });
    await writeFile(join(home, 'projects', 'legacy', 'project.json'), JSON.stringify({ maxActiveJobs: 2 }));
    await openProjects(home).add({ name: 'alpha', repo });
    expect((await openProjects(home).list()).map((e) => [e.name, e.maxActiveJobs, e.repos.length])).toEqual([['alpha', 1, 1], ['legacy', 2, 0]]);
  });

  it('puts a job started in a registered repository, or a folder inside it, in that project', async () => {
    const { home, repo } = await fixture();
    await openProjects(home).add({ name: 'mind', repo });
    await mkdir(join(repo, 'src'));
    const h = harnessFor(home);
    expect((await h.create({ repo, title: 'In the root', runner: 'stub', workMode: 'worktree' })).project).toBe('mind');
    expect((await h.create({ repo: join(repo, 'src'), title: 'In a folder', runner: 'stub', workMode: 'worktree' })).project).toBe('mind');
  });

  it('lets an explicit project win, and falls back to the folder name for a repository nobody registered', async () => {
    const { home, repo } = await fixture();
    const h = harnessFor(home);
    expect((await h.create({ repo, title: 'Unregistered', runner: 'stub', workMode: 'worktree' })).project).toBe('repo');
    await openProjects(home).add({ name: 'mind', repo });
    expect((await h.create({ repo, title: 'Named', runner: 'stub', workMode: 'worktree', project: 'elsewhere' })).project).toBe('elsewhere');
  });

  it('runs as many jobs at once as the registry says and queues the rest', async () => {
    const { home, repo } = await fixture();
    await openProjects(home).add({ name: 'mind', repo, maxActiveJobs: 2 });
    const h = harnessFor(home);
    const phases = [];
    for (const t of ['A', 'B', 'C']) phases.push((await h.create({ repo, title: t, runner: 'stub', workMode: 'worktree' })).phase);
    expect(phases).toEqual(['plan', 'plan', 'queued']);
  });

  it('reads the project\'s policy overrides from the path the registry names', async () => {
    const { home, repo } = await fixture();
    await openProjects(home).add({ name: 'mind', repo, policy: join(home, 'shared', 'mind-policy.json') });
    await mkdir(join(home, 'shared'), { recursive: true });
    await writeFile(join(home, 'shared', 'mind-policy.json'), JSON.stringify({ sharedBranches: ['staging'] }));
    expect((await loadPolicy(home, 'mind')).sharedBranches).toContain('staging');
    expect((await loadPolicy(home, 'other')).sharedBranches).not.toContain('staging');
  });
});
