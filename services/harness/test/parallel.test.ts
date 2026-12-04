import { readFile } from 'node:fs/promises';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { UserEvent } from '@openclaw-mind/contracts';
import { describe, expect, it } from 'vitest';
import { filesTouched, overlapping } from '../src/parallel.js';
import { fixture, harnessFor, writeStub } from './helpers.js';

const prompt = (home: string, job: string, agent: string): Promise<string> => readFile(join(home, 'state', 'jobs', job, 'agents', `${agent}.prompt.md`), 'utf8');

describe('matching files', () => {
  it('reads paths out of a plan\'s file list and ignores free text', () => {
    const section = [
      '- `src/a.ts` (new): the parser',
      '- ./lib//b.ts:12',
      '- src/auth/**',
      '- README.md, docs/guide.md.',
      '- /r/src/c.ts',
      '- the files named in the job',
      '- e.g. something else',
      '* "quoted/dir/"',
    ].join('\n');
    expect(filesTouched(section, '/r')).toEqual(['src/a.ts', 'lib/b.ts', 'src/auth', 'README.md', 'docs/guide.md', 'src/c.ts', 'quoted/dir']);
  });

  it('lets a directory cover the files under it, and only those', () => {
    expect(overlapping(['src/auth'], ['src/auth/login.ts', 'src/authz.ts', 'src/auth'])).toEqual(['src/auth', 'src/auth/login.ts']);
    expect(overlapping(['src/auth/login.ts', 'a.ts'], ['src/auth', 'b.ts'])).toEqual(['src/auth/login.ts']);
    expect(overlapping(['a.ts'], ['b.ts'])).toEqual([]);
  });
});

/** A project that lets two jobs work at once, and a helper that takes a job to the start of its build phase. */
async function twoSlots() {
  const fx = await fixture();
  await mkdir(join(fx.home, 'projects', 'repo'), { recursive: true });
  await writeFile(join(fx.home, 'projects', 'repo', 'project.json'), JSON.stringify({ maxActiveJobs: 2 }));
  const events: UserEvent[] = [];
  const h = harnessFor(fx.home, undefined, (e) => void events.push(e));
  const start = async (title: string, files: string[], extra: { planFirst?: boolean } = {}) => {
    const job = await h.create({ repo: fx.repo, title, runner: 'stub', workMode: 'worktree', ...extra });
    await writeStub(fx.home, job.id, { planFiles: files });
    return job;
  };
  const toBuild = async (id: string) => {
    for (let i = 0; i < 4 && !['build', 'need_human'].includes((await h.jobs.read(id)).phase); i++) await h.advance(id);
    return h.jobs.read(id);
  };
  return { ...fx, h, events, start, toBuild };
}

describe('other work in this repository', () => {
  it('tells the planner, plan reviewer and builder what the other jobs on the repository are doing', async () => {
    const { h, home, start, toBuild } = await twoSlots();
    const first = await start('Add login', ['src/auth/login.ts', 'docs/login.md']);
    await toBuild(first.id);
    await h.advance(first.id);
    const second = await start('Add billing', ['src/billing.ts']);
    await h.run(second.id);
    for (const agent of ['planner', 'plan-reviewer', 'builder']) {
      const text = await prompt(home, second.id, agent);
      expect(text, agent).toContain('# 4. Other work in this repository');
      expect(text, agent).toContain(`## ${first.id}: Add login`);
      expect(text, agent).toContain(`mind/${first.id}/builder`);
      expect(text, agent).toContain('src/auth/login.ts');
      expect(text, agent).not.toContain('Add billing\nPhase');
    }
    expect(await prompt(home, second.id, 'reviewer')).not.toContain('Other work in this repository');
    // the first job's own prompts list the second only once it exists, and never itself
    expect(await prompt(home, first.id, 'planner')).not.toContain('Other work in this repository');
  });

  it('lists a job of the same project in another repository, and leaves out jobs that ended and unrelated ones', async () => {
    const a = await twoSlots();
    const elsewhere = await fixture();
    const sameProject = await a.h.create({ repo: elsewhere.repo, project: 'repo', title: 'Same project, other checkout', runner: 'stub', workMode: 'worktree' });
    const stranger = await a.h.create({ repo: elsewhere.repo, project: 'unrelated', title: 'Somebody else', runner: 'stub', workMode: 'worktree' });
    const mine = await a.start('Mine', ['x.ts']);
    await a.h.advance(mine.id);
    const text = await prompt(a.home, mine.id, 'planner');
    expect(text).toContain(`## ${sameProject.id}: Same project, other checkout`);
    expect(text).not.toContain(stranger.id);
    await a.h.cancel(sameProject.id);
    const next = await a.start('Next', ['y.ts']);
    await a.h.advance(next.id);
    expect(await prompt(a.home, next.id, 'planner')).not.toContain(sameProject.id);
  });

  it('parks a plan that touches files of a job already building, naming the job and the files, and builds when told go', async () => {
    const { h, home, events, start, toBuild } = await twoSlots();
    const first = await start('Add login', ['src/auth/', 'docs/login.md']);
    await toBuild(first.id);
    const second = await start('Add logout', ['src/auth/logout.ts', 'src/session.ts']);
    const held = await h.run(second.id);
    expect(held).toMatchObject({ phase: 'need_human', planRounds: 1, park: { from: 'plan_review', kind: 'parallel_overlap' } });
    expect(held.park?.reason).toContain(first.id);
    expect(held.park?.reason).toContain('Add login');
    expect(held.park?.reason).toContain('src/auth/logout.ts');
    expect(held.park?.reason).not.toContain('src/session.ts');
    const told = events.find((e) => e.type === 'parked' && e.job === second.id);
    expect(told).toMatchObject({ type: 'parked', kind: 'parallel_overlap' });

    const resumed = await h.answer(second.id, 'go');
    expect(resumed.phase).toBe('build');
    expect(resumed.park).toBeUndefined();
    expect((await h.run(second.id)).phase).toBe('done');
    expect(await readFile(join(home, 'state', 'jobs', second.id, 'plan.md'), 'utf8')).toContain('src/auth/logout.ts');
  });

  it('sends the plan back when the user answers with something other than go, and checks again', async () => {
    const { h, start, toBuild } = await twoSlots();
    const first = await start('Add login', ['src/auth/login.ts']);
    await toBuild(first.id);
    const second = await start('Add logout', ['src/auth/login.ts']);
    expect((await h.run(second.id)).park?.kind).toBe('parallel_overlap');
    const again = await h.answer(second.id, 'keep out of login.ts');
    expect(again).toMatchObject({ phase: 'plan', feedback: 'keep out of login.ts' });
    expect((await h.run(second.id)).park?.kind).toBe('parallel_overlap');
  });

  it('can be cancelled, leaving the other job alone', async () => {
    const { h, start, toBuild } = await twoSlots();
    const first = await start('Add login', ['src/auth/login.ts']);
    await toBuild(first.id);
    const second = await start('Add logout', ['src/auth/login.ts']);
    await h.run(second.id);
    expect((await h.cancel(second.id)).phase).toBe('cancelled');
    expect((await h.jobs.read(first.id)).phase).toBe('build');
  });

  it('does nothing when the plans share no files', async () => {
    const { h, start, toBuild } = await twoSlots();
    const building = await start('Add login', ['src/auth/login.ts']);
    await toBuild(building.id);
    const disjoint = await start('Add billing', ['src/billing.ts', 'src/auth-notes.md']);
    expect((await h.run(disjoint.id)).phase).toBe('done');
  });

  it('does nothing while the other job is still planning', async () => {
    const { h, start } = await twoSlots();
    const planning = await start('Add search', ['src/search.ts']);
    const alsoSearch = await start('Add search filters', ['src/search.ts']);
    const run = await h.run(alsoSearch.id);
    expect(run.phase).toBe('done');
    expect((await h.jobs.read(planning.id)).phase).toBe('plan');
  });

  it('counts a plan held for the user as past planning', async () => {
    const { h, start } = await twoSlots();
    const held = await start('Add login', ['src/auth/login.ts'], { planFirst: true });
    expect((await h.run(held.id)).park?.kind).toBe('plan_hold');
    const second = await start('Add logout', ['src/auth/login.ts']);
    expect((await h.run(second.id)).park).toMatchObject({ kind: 'parallel_overlap' });
  });

  it('does nothing for plans that name no files', async () => {
    const fx = await twoSlots();
    const first = await fx.h.create({ repo: fx.repo, title: 'A', runner: 'stub', workMode: 'worktree' });
    const second = await fx.h.create({ repo: fx.repo, title: 'B', runner: 'stub', workMode: 'worktree' });
    await fx.toBuild(first.id);
    expect((await fx.h.run(second.id)).phase).toBe('done');
  });
});
