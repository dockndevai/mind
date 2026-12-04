import { access } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { openMemory } from '@openclaw-mind/memory';
import { clock, fixture, git, harnessFor } from './helpers.js';

const exists = (p: string): Promise<boolean> => access(p).then(() => true, () => false);

describe('prune', () => {
  it('lists old finished jobs by default, removes only their worktrees when asked, and keeps branches and records', async () => {
    const fx = await fixture();
    const c = clock();
    const h = harnessFor(fx.home, c.now);
    const old = await h.create({ repo: fx.repo, title: 'Old', runner: 'stub', workMode: 'worktree' });
    await h.run(old.id);
    const done = await h.jobs.read(old.id);
    c.advance(60 * 24 * 10);
    const fresh = await h.create({ repo: fx.repo, title: 'Fresh', runner: 'stub', workMode: 'worktree' });
    await h.run(fresh.id);
    const running = await h.create({ repo: fx.repo, title: 'Running', runner: 'stub', workMode: 'worktree' });
    await h.advance(running.id);
    c.advance(60 * 24 * 5);

    const dry = await h.prune({ olderThanDays: 14, apply: false });
    expect(dry.map((d) => d.job)).toEqual([old.id]);
    expect(dry[0]?.worktrees).toHaveLength(4);
    for (const a of done.agents) expect(await exists(a.worktree)).toBe(true);

    await h.prune({ olderThanDays: 14, apply: true });
    for (const a of done.agents) expect(await exists(a.worktree)).toBe(false);
    for (const a of (await h.jobs.read(fresh.id)).agents) expect(await exists(a.worktree)).toBe(true);
    for (const a of (await h.jobs.read(running.id)).agents) expect(await exists(a.worktree)).toBe(true);
    expect(git(fx.repo, 'branch', '--list', `mind/${old.id}/builder`)).toContain(`mind/${old.id}/builder`);
    expect(await exists(h.jobs.dir(old.id))).toBe(true);
    expect((await h.prune({ olderThanDays: 14, apply: true }))).toEqual([]);
    expect((await openMemory(fx.home).ledger.read()).entries.length).toBeGreaterThan(0);
  });
});

describe('create', () => {
  it('refuses a directory that is not a git repository and an empty title', async () => {
    const fx = await fixture();
    const h = harnessFor(fx.home);
    await expect(h.create({ repo: fx.root, title: 'x', runner: 'stub', workMode: 'worktree' })).rejects.toThrow();
    await expect(h.create({ repo: fx.repo, title: '  ', runner: 'stub', workMode: 'worktree' })).rejects.toThrow(/needs a title/);
    await expect(h.create({ repo: fx.repo, title: 'x', project: 'bad name', runner: 'stub', workMode: 'worktree' })).rejects.toThrow(/cannot be a project name/);
    await expect(h.create({ repo: fx.repo, title: 'x', baseRef: 'nope', runner: 'stub', workMode: 'worktree' })).rejects.toThrow(/commit "nope"/);
  });
  it('pins the base to a commit so later commits do not move it', async () => {
    const fx = await fixture();
    const h = harnessFor(fx.home);
    const j = await h.create({ repo: fx.repo, title: 'pinned', runner: 'stub', workMode: 'worktree' });
    expect(j.baseRef).toBe(git(fx.repo, 'rev-parse', 'HEAD'));
    expect(j.project).toBe('repo');
  });
});
