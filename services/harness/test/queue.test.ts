import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { fixture, harnessFor, slots, writeStub } from './helpers.js';

describe('queueing', () => {
  it('queues what does not fit in a project, and starts it oldest first', async () => {
    const fx = await fixture();
    await slots(fx.home, 1);
    const harness = harnessFor(fx.home);
    const a = await harness.create({ repo: fx.repo, title: 'First', runner: 'stub', workMode: 'worktree' });
    const b = await harness.create({ repo: fx.repo, title: 'Second', runner: 'stub', workMode: 'worktree' });
    const c = await harness.create({ repo: fx.repo, title: 'Third', runner: 'stub', workMode: 'worktree' });
    expect([a.phase, b.phase, c.phase]).toEqual(['plan', 'queued', 'queued']);
    // running the first to the end starts the second, not the third
    await harness.run(a.id);
    expect((await harness.jobs.read(a.id)).phase).toBe('done');
    expect((await harness.jobs.read(b.id)).phase).toBe('plan');
    expect((await harness.jobs.read(c.id)).phase).toBe('queued');
    // a queued job that is run does nothing and says it is queued
    expect((await harness.run(c.id)).phase).toBe('queued');
    await harness.run(b.id);
    expect((await harness.jobs.read(c.id)).phase).toBe('plan');
  });

  it('honours maxActiveJobs from the project config', async () => {
    const fx = await fixture();
    const h = harnessFor(fx.home);
    await mkdir(join(fx.home, 'projects', 'big'), { recursive: true });
    await writeFile(join(fx.home, 'projects', 'big', 'project.json'), JSON.stringify({ maxActiveJobs: 2 }));
    const jobs = [];
    for (const t of ['one', 'two', 'three']) jobs.push(await h.create({ repo: fx.repo, title: t, project: 'big', runner: 'stub', workMode: 'worktree' }));
    expect(jobs.map((j) => j.phase)).toEqual(['plan', 'plan', 'queued']);
  });

  it('runs at most maxRunningJobs over all projects, and starts the next when one ends', async () => {
    const fx = await fixture();
    const h = harnessFor(fx.home);
    await mkdir(fx.home, { recursive: true });
    await writeFile(join(fx.home, 'harness.json'), JSON.stringify({ maxRunningJobs: 2 }));
    const jobs = await Promise.all(['a', 'b', 'c'].map((project) => h.create({ repo: fx.repo, title: project, project, runner: 'stub', workMode: 'worktree' })));
    expect(jobs.map((j) => j.phase).sort()).toEqual(['plan', 'plan', 'queued']);
    const [working, waiting] = [jobs.find((j) => j.phase === 'plan'), jobs.find((j) => j.phase === 'queued')];
    await h.cancel(working?.id ?? '');
    await h.promote(waiting?.project ?? '');
    expect((await h.jobs.read(waiting?.id ?? '')).phase).toBe('plan');
  });

  it('lets projects run side by side', async () => {
    const fx = await fixture();
    const h = harnessFor(fx.home);
    const a = await h.create({ repo: fx.repo, title: 'A', project: 'alpha', runner: 'stub', workMode: 'worktree' });
    const b = await h.create({ repo: fx.repo, title: 'B', project: 'beta', runner: 'stub', workMode: 'worktree' });
    expect([a.phase, b.phase]).toEqual(['plan', 'plan']);
  });

  it('promotes when the running job parks for the user, and again when it is cancelled', async () => {
    const fx = await fixture();
    await slots(fx.home, 1);
    const h = harnessFor(fx.home);
    const a = await h.create({ repo: fx.repo, title: 'A', runner: 'stub', workMode: 'worktree' });
    const b = await h.create({ repo: fx.repo, title: 'B', runner: 'stub', workMode: 'worktree' });
    await writeStub(fx.home, a.id, { behavior: { planner: { omit: ['Goal'] } } });
    expect((await h.run(a.id)).phase).toBe('need_human');
    expect((await h.jobs.read(b.id)).phase).toBe('plan');
    // answering A while B holds the slot parks A in the queue with its place remembered
    const answered = await h.answer(a.id, 'retry');
    expect(answered).toMatchObject({ phase: 'queued', resumeAt: 'plan' });
    await h.cancel(b.id);
    expect((await h.jobs.read(a.id)).phase).toBe('plan');
  });

  it('is safe to promote twice at once without exceeding the limit', async () => {
    const fx = await fixture();
    await slots(fx.home, 1);
    const h = harnessFor(fx.home);
    const a = await h.create({ repo: fx.repo, title: 'A', runner: 'stub', workMode: 'worktree' });
    await h.create({ repo: fx.repo, title: 'B', runner: 'stub', workMode: 'worktree' });
    await h.create({ repo: fx.repo, title: 'C', runner: 'stub', workMode: 'worktree' });
    await Promise.all([h.promote('repo'), h.promote('repo'), h.promote('repo')]);
    const phases = (await h.jobs.list()).jobs.map((j) => j.phase);
    expect(phases.filter((p) => p === 'plan')).toHaveLength(1);
    expect(a.phase).toBe('plan');
  });
});
