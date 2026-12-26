import { mkdir, mkdtemp, readdir, realpath, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createLocalRepo } from '../src/index.js';
import { git } from './helpers.js';

const userHome = async (): Promise<string> => realpath(await mkdtemp(join(tmpdir(), 'mind-new-repo-')));

describe('createLocalRepo', () => {
  it('makes a folder a job can start from: a main branch with one commit and nothing uncommitted', async () => {
    const home = await userHome();
    const repo = await createLocalRepo('~/flick', { userHome: home });
    expect(repo).toBe(join(home, 'flick'));
    expect(git(repo, 'branch', '--show-current').trim()).toBe('main');
    expect(git(repo, 'rev-list', '--count', 'HEAD').trim()).toBe('1');
    expect(git(repo, 'status', '--porcelain').trim()).toBe('');
  });

  it('uses an empty folder that is already there, and never one that holds something', async () => {
    const home = await userHome();
    await mkdir(join(home, 'empty'));
    expect(await createLocalRepo(join(home, 'empty'), { userHome: home })).toBe(join(home, 'empty'));
    await mkdir(join(home, 'full'));
    await writeFile(join(home, 'full', 'notes.txt'), 'mine');
    await expect(createLocalRepo(join(home, 'full'), { userHome: home })).rejects.toThrow(/not empty, so nothing was changed/);
    expect(await readdir(join(home, 'full'))).toEqual(['notes.txt']);
  });

  it('refuses places a project does not belong in, also through a link', async () => {
    const home = await userHome();
    const outside = await userHome();
    await mkdir(join(home, '.ssh'));
    await mkdir(join(home, 'Library'));
    await symlink(outside, join(home, 'link'));
    for (const path of [join(outside, 'x'), join(home, '.ssh', 'x'), join(home, 'Library', 'x'), join(home, '.x'), join(home, 'link', 'x'), home, `${home}/a/../../x`]) await expect(createLocalRepo(path, { userHome: home }), path).rejects.toThrow(/not a place for a project/);
    await expect(createLocalRepo('flick', { userHome: home })).rejects.toThrow(/not an absolute path/);
    await expect(createLocalRepo(join(home, 'nope', 'x'), { userHome: home })).rejects.toThrow(/does not exist/);
    expect(await readdir(outside)).toEqual([]);
  });

  it('does not nest one repository in another', async () => {
    const home = await userHome();
    const outer = await createLocalRepo(join(home, 'outer'), { userHome: home });
    await expect(createLocalRepo(join(outer, 'inner'), { userHome: home })).rejects.toThrow(/inside another git repository/);
    expect(await readdir(outer)).not.toContain('inner');
  });
});
