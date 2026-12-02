import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createStubRunner, openHarness } from '@openclaw-mind/harness';
import { describe, expect, it } from 'vitest';
import { runJob, type JobOptions } from '../src/commands/job.js';
import { rolesDir } from '../src/paths.js';
import { runWatch } from '../src/commands/watch.js';

const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', ...args], { cwd, encoding: 'utf8' }).trim();

async function setup() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'mind-cli-job-')));
  const repo = join(root, 'repo');
  await mkdir(repo);
  git(repo, 'init', '-q', '-b', 'main');
  await writeFile(join(repo, 'a.txt'), 'a\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'init');
  const home = join(root, 'home');
  const out: string[] = [];
  const make = (h: string) => openHarness({ home: h, rolesDir, runners: { stub: createStubRunner(), claude: createStubRunner() } });
  const base: JobOptions = { home, action: undefined, args: [], repo, title: undefined, type: undefined, project: undefined, tags: undefined, planFirst: false, runner: 'stub', issue: undefined, base: undefined, olderThan: undefined, apply: false };
  const job = (o: Partial<JobOptions>): Promise<number> => runJob({ ...base, ...o }, (l) => out.push(l), make);
  const idOf = (): string => /Created job (\S+)/.exec(out.join('\n'))?.[1] ?? '';
  return { root, repo, home, out, job, idOf, make };
}

describe('mind job', () => {
  it('creates, runs to the end and reports status', async () => {
    const { job, out, idOf, home } = await setup();
    expect(await job({ action: 'new', title: 'Add a thing', tags: 'x,y' })).toBe(0);
    const id = idOf();
    expect(out.join('\n')).toContain('Starting in plan');
    out.length = 0;
    expect(await job({ action: 'run', args: [id] })).toBe(0);
    expect(out).toEqual(expect.arrayContaining([`${id}: plan -> plan_review`, `${id}: plan_review -> build`, `${id}: review -> done`, `${id}: done`]));
    out.length = 0;
    await job({ action: 'status', args: [id] });
    const detail = out.join('\n');
    expect(detail).toContain('DONE');
    expect(detail).toContain('agent builder');
    expect(detail).toContain(join(home, 'state', 'jobs', id));
    out.length = 0;
    await job({ action: 'status' });
    expect(out[0]).toContain(id);
  });

  it('exits 3 when it needs the user, shows what is missing, and continues after an answer', async () => {
    const { job, out, idOf, home } = await setup();
    await job({ action: 'new', title: 'Needs help' });
    const id = idOf();
    await writeFile(join(home, 'state', 'jobs', id, 'stub.json'), JSON.stringify({ behavior: { planner: { omit: ['Goal'] } } }));
    out.length = 0;
    expect(await job({ action: 'run', args: [id] })).toBe(3);
    expect(out.join('\n')).toContain('missing: plan.md: section "Goal"');
    expect(out.join('\n')).toContain(`mind job answer ${id}`);
    await writeFile(join(home, 'state', 'jobs', id, 'stub.json'), '{}');
    expect(await job({ action: 'answer', args: [id, 'add', 'a', 'goal'] })).toBe(0);
    expect(await job({ action: 'run', args: [id] })).toBe(0);
    expect(await readFile(join(home, 'state', 'jobs', id, 'notes.md'), 'utf8')).toContain('review -> done');
  });

  it('exits 2 for a missing verdict and 4 for a timeout', async () => {
    const a = await setup();
    await a.job({ action: 'new', title: 'No verdict' });
    await writeFile(join(a.home, 'state', 'jobs', a.idOf(), 'stub.json'), JSON.stringify({ behavior: { 'plan-reviewer': { omit: ['verdict'] } } }));
    expect(await a.job({ action: 'run', args: [a.idOf()] })).toBe(2);
    const b = await setup();
    await b.job({ action: 'new', title: 'Slow' });
    await writeFile(join(b.home, 'state', 'jobs', b.idOf(), 'stub.json'), JSON.stringify({ behavior: { planner: { stall: true } } }));
    await writeFile(join(b.home, 'harness.json'), JSON.stringify({ phaseTimeoutMinutes: 0.0005 }));
    expect(await b.job({ action: 'run', args: [b.idOf()] })).toBe(4);
  });

  it('queues a second job in the project and says so', async () => {
    const { job, out, idOf } = await setup();
    await job({ action: 'new', title: 'First' });
    out.length = 0;
    await job({ action: 'new', title: 'Second' });
    expect(out.join('\n')).toContain('Queued behind another repo job');
    const second = idOf();
    out.length = 0;
    expect(await job({ action: 'run', args: [second] })).toBe(0);
    expect(out.join('\n')).toContain('queued (waiting for a free slot)');
  });

  it('holds a plan-first job and builds on approval', async () => {
    const { job, out, idOf } = await setup();
    await job({ action: 'new', title: 'Careful', planFirst: true });
    const id = idOf();
    expect(await job({ action: 'run', args: [id] })).toBe(3);
    expect(out.join('\n')).toContain('plan_hold');
    await job({ action: 'answer', args: [id, 'lgtm'] });
    expect(await job({ action: 'run', args: [id] })).toBe(0);
  });

  it('cancels a job', async () => {
    const { job, out, idOf } = await setup();
    await job({ action: 'new', title: 'Drop it' });
    const id = idOf();
    out.length = 0;
    await job({ action: 'cancel', args: [id] });
    expect(out[0]).toMatch(/: cancelled$/);
  });

  it('prunes with a dry run first', async () => {
    const { job, out, idOf } = await setup();
    await job({ action: 'new', title: 'Old news' });
    await job({ action: 'run', args: [idOf()] });
    out.length = 0;
    expect(await job({ action: 'prune', olderThan: '0' })).toBe(0);
    expect(out.join('\n')).toMatch(/Would remove 4 worktree\(s\) of .* Branches stay\./);
    expect(out.join('\n')).toContain('Dry run. Add --apply');
    out.length = 0;
    await job({ action: 'prune', olderThan: '0', apply: true });
    expect(out[0]).toMatch(/^Removed 4 worktree/);
    expect(await job({ action: 'prune' })).toBe(2);
  });

  it('rejects bad flags and unknown jobs with a clear message', async () => {
    const { job } = await setup();
    await expect(job({ action: 'new', title: 'x', type: 'weird' })).rejects.toThrow(/--type must be one of feature, review, cleanup/);
    await expect(job({ action: 'new', title: 'x', runner: 'ghost' })).rejects.toThrow(/--runner must be one of stub, claude/);
    await expect(job({ action: 'status', args: ['nope'] })).rejects.toThrow(/no job nope/);
    await expect(job({ action: 'run' })).rejects.toThrow(/needs a job id/);
    expect(await job({ action: 'new', repo: undefined })).toBe(2);
    expect(await job({ action: 'bogus' })).toBe(2);
  });
});

describe('mind watch', () => {
  it('sweeps once, prints the report and exits 0', async () => {
    const { root, repo, home, out, make } = await setup();
    const h = make(home);
    await h.create({ repo, title: 'Watched', runner: 'stub' });
    expect(await runWatch({ home, once: true }, (l) => out.push(l), make)).toBe(0);
    expect(out.join('\n')).toContain('MIND watcher sweep at');
    expect(out.join('\n')).toContain('1 active');
    expect(await readFile(join(home, 'state', 'watcher', 'last-report.txt'), 'utf8')).toContain('Watched');
    expect(root).toBeDefined();
  });
});
