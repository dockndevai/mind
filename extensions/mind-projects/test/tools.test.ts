import { execFileSync } from 'node:child_process';
import { access, mkdir, mkdtemp, realpath, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createStubRunner, openHarness } from '@openclaw-mind/harness';
import { describe, expect, it } from 'vitest';
import { inferProjectName, projectAdd, projectBoard, projectCreate, projects, repoCreate } from '../src/tools.js';

const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', ...args], { cwd, encoding: 'utf8' }).trim();

async function fixture(folder = 'My Repo') {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'mind-projects-ext-')));
  const repo = join(root, folder);
  await mkdir(repo);
  git(repo, 'init', '-q', '-b', 'main');
  await writeFile(join(repo, 'a.txt'), 'a\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'init');
  return { repo, home: join(root, 'home') };
}

describe('inferProjectName', () => {
  it('slugs a folder name into a valid project name', () => {
    expect(inferProjectName('My Repo')).toBe('my-repo');
    expect(inferProjectName('.hidden_app')).toBe('hidden_app');
    expect(() => inferProjectName('---')).toThrow(/Pass name/);
  });
});

describe('mind_projects and mind_project_add', () => {
  it('says so when nothing is registered', async () => {
    const { home } = await fixture();
    expect(await projects(home, {})).toMatchObject({ projects: [], message: expect.stringContaining('mind_project_add') });
  });

  it('infers the name from the repository folder and registers it once', async () => {
    const { repo, home } = await fixture();
    const first = await projectAdd(home, { repo });
    expect(first).toMatchObject({ created: true, added: true, inferredName: true, project: { name: 'my-repo', repos: [repo], limit: 1 } });
    const again = await projectAdd(home, { repo });
    expect(again).toMatchObject({ created: false, added: false });
    expect((await projects(home, {})).projects).toEqual([{ name: 'my-repo', repos: [repo], limit: 1, running: 0, queued: 0, waitingForUser: 0 }]);
  });

  it('takes an explicit name and job limit, and a subdirectory resolves to the repository root', async () => {
    const { repo, home } = await fixture();
    await mkdir(join(repo, 'sub'));
    const r = await projectAdd(home, { repo: join(repo, 'sub'), name: 'shop', maxActiveJobs: 3 });
    expect(r).toMatchObject({ inferredName: false, project: { name: 'shop', repos: [repo], limit: 3 } });
  });

  it('refuses a path that is not a git repository and unknown fields', async () => {
    const { home } = await fixture();
    const plain = await mkdtemp(join(tmpdir(), 'mind-plain-'));
    await expect(projectAdd(home, { repo: plain })).rejects.toThrow(/not inside a git repository/);
    await expect(projectAdd(home, { repo: plain, extra: 1 })).rejects.toThrow(/Invalid input/);
  });
});

describe('mind_project_board', () => {
  it('shows the limit, the slots in use and the job that holds one', async () => {
    const { repo, home } = await fixture();
    await projectAdd(home, { repo, name: 'shop', maxActiveJobs: 2 });
    const harness = openHarness({ home, runners: { stub: createStubRunner(), claude: createStubRunner() } });
    const job = await harness.create({ repo, title: 'Add a cart', runner: 'stub' });
    const board = await projectBoard(home, { name: 'shop' });
    expect(board).toMatchObject({ project: 'shop', limit: 2 });
    expect([...board.running, ...board.queued].map((j) => j.id)).toContain(job.id);
    expect(board.message).toContain('of 2 slots in use');
  });

  it('names the registered projects when the name is wrong', async () => {
    const { repo, home } = await fixture();
    await projectAdd(home, { repo, name: 'shop' });
    await expect(projectBoard(home, { name: 'nope' })).rejects.toThrow(/Registered: shop/);
  });
});

describe('mind_project_create', () => {
  it('starts a project a job can run in at once', async () => {
    const userHome = await realpath(await mkdtemp(join(tmpdir(), 'mind-user-')));
    const home = join(userHome, 'mind-home');
    const made = await projectCreate(home, { path: join(userHome, 'Flick') }, { userHome });
    expect(made).toMatchObject({ repo: join(userHome, 'Flick'), project: { name: 'flick', repos: [join(userHome, 'Flick')] } });
    const harness = openHarness({ home, runners: { stub: createStubRunner(), claude: createStubRunner() } });
    expect(await harness.create({ repo: made.repo, title: 'Build it', runner: 'stub' })).toMatchObject({ project: 'flick' });
  });

  it('makes no folder when the project name is taken', async () => {
    const userHome = await realpath(await mkdtemp(join(tmpdir(), 'mind-user-')));
    const home = join(userHome, 'mind-home');
    await projectCreate(home, { path: join(userHome, 'flick') }, { userHome });
    await mkdir(join(userHome, 'other'));
    await expect(projectCreate(home, { path: join(userHome, 'other', 'flick') }, { userHome })).rejects.toThrow(/already a project named flick/);
    await expect(access(join(userHome, 'other', 'flick'))).rejects.toThrow();
  });
});

describe('mind_repo_create', () => {
  it('says where the new repository is, and that nothing changed the second time', async () => {
    const { repo, home } = await fixture('plugin');
    await projectAdd(home, { repo });
    const gh = async (args: readonly string[]): Promise<string> => {
      if (args[1] === 'create') git(repo, 'remote', 'add', 'origin', 'https://github.com/me/plugin.git');
      return '{"url":"https://github.com/me/plugin","visibility":"PRIVATE"}';
    };
    expect((await repoCreate(home, { repo }, gh)).message).toBe('Created the private repository https://github.com/me/plugin and pushed main.');
    expect((await repoCreate(home, { repo }, gh)).message).toContain('nothing was changed or pushed');
  });

  it('has no way to ask for a public repository', async () => {
    const { repo, home } = await fixture('plugin');
    await expect(repoCreate(home, { repo, visibility: 'public' })).rejects.toThrow(/Invalid input/);
  });
});
