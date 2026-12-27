import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { AgentRecord, UserEvent } from '@openclaw-mind/contracts';
import { openMemory } from '@openclaw-mind/memory';
import { createStubRunner, openHarness, type AgentRun, type AgentRunner } from '../src/index.js';
import { fixture, git, harnessFor, jobFile, rolesDir, writeStub } from './helpers.js';

/** A MIND home and a checkout that tracks `origin/main` on a bare repository, plus a second clone that stands for someone else pushing. */
async function tracked() {
  const fx = await fixture();
  const remote = join(fx.root, 'remote.git');
  git(fx.root, 'init', '-q', '--bare', '-b', 'main', remote);
  git(fx.repo, 'remote', 'add', 'origin', remote);
  git(fx.repo, 'push', '-q', '-u', 'origin', 'main');
  const other = join(fx.root, 'other');
  git(fx.root, 'clone', '-q', remote, other);
  /** Someone else commits `file` and pushes it. */
  const pushFromElsewhere = async (file: string): Promise<string> => {
    await writeFile(join(other, file), `${file}\n`);
    git(other, 'add', '.');
    git(other, 'commit', '-q', '-m', `elsewhere: ${file}`);
    git(other, 'push', '-q', 'origin', 'main');
    return git(other, 'rev-parse', 'HEAD');
  };
  return { ...fx, remote, pushFromElsewhere };
}

const branches = (repo: string): string[] => git(repo, 'branch', '--list', '--format=%(refname:short)').split('\n').filter(Boolean);
const worktrees = (repo: string): number => git(repo, 'worktree', 'list', '--porcelain').split('\n').filter((l) => l.startsWith('worktree ')).length;
const at = (a: AgentRecord | undefined, key: 'startedAt' | 'endedAt'): number => Date.parse(a?.[key] ?? '');

describe('direct mode: the default for a local job', () => {
  it('runs every agent in the project\'s own checkout on its branch, commits there, and creates no branch or worktree', async () => {
    const fx = await fixture();
    const h = harnessFor(fx.home);
    const job = await h.create({ repo: fx.repo, title: 'Add a thing', runner: 'stub', tags: ['ui'] });
    expect(job.checkout).toEqual({ branch: 'main' });
    const done = await h.run(job.id);
    expect(done.phase).toBe('done');
    expect(done.agents.map((a) => a.role).sort()).toEqual(['builder', 'plan-reviewer', 'planner', 'reviewer', 'test-author']);
    for (const a of done.agents) expect(a, a.id).toMatchObject({ worktree: fx.repo, branch: 'main' });
    expect(git(fx.repo, 'log', '--format=%s', `${done.baseRef}..main`)).toContain('stub: Add a thing');
    expect(branches(fx.repo)).toEqual(['main']);
    expect(worktrees(fx.repo)).toBe(1);
    // With no upstream the job ends as it always has, and says where its commits are.
    expect(await jobFile(fx.home, job.id, 'notes.md')).toMatch(/commits? on main in .* stay where they are/);
  });

  it('follows workMode from harness.json, and a project\'s project.json over it', async () => {
    const fx = await fixture();
    const h = harnessFor(fx.home);
    await mkdir(fx.home, { recursive: true });
    await writeFile(join(fx.home, 'harness.json'), JSON.stringify({ workMode: 'worktree' }));
    expect((await h.create({ repo: fx.repo, title: 'A', runner: 'stub' })).checkout).toBeUndefined();
    await mkdir(join(fx.home, 'projects', 'mine'), { recursive: true });
    await writeFile(join(fx.home, 'projects', 'mine', 'project.json'), JSON.stringify({ workMode: 'direct' }));
    expect((await h.create({ repo: fx.repo, title: 'B', runner: 'stub', project: 'mine' })).checkout).toEqual({ branch: 'main' });
  });

  it('refuses a detached HEAD and a base other than what is checked out', async () => {
    const fx = await fixture();
    const h = harnessFor(fx.home);
    await writeFile(join(fx.repo, 'b.txt'), 'b\n');
    git(fx.repo, 'add', '.');
    git(fx.repo, 'commit', '-q', '-m', 'second');
    await expect(h.create({ repo: fx.repo, title: 'Old base', runner: 'stub', baseRef: 'HEAD~1' })).rejects.toThrow(/cannot start from HEAD~1/);
    git(fx.repo, 'checkout', '-q', '--detach');
    await expect(h.create({ repo: fx.repo, title: 'Detached', runner: 'stub' })).rejects.toThrow(/detached HEAD/);
  });

  it('runs helpers one at a time: the one that feeds the builder first, the rest after the builder', async () => {
    const fx = await fixture();
    const h = harnessFor(fx.home);
    const job = await h.create({ repo: fx.repo, title: 'Add a thing', runner: 'stub' });
    await writeStub(fx.home, job.id, { delayMs: 30, helpers: [{ id: 'scout', skills: ['research'], feeds: 'builder' }, { id: 'scribe', skills: ['docs'] }] });
    const done = await h.run(job.id);
    expect(done.phase).toBe('done');
    const [scout, builder, scribe] = ['hire-scout', 'builder', 'hire-scribe'].map((id) => done.agents.find((a) => a.id === id));
    expect(scribe?.worktree).toBe(fx.repo);
    expect(at(builder, 'startedAt')).toBeGreaterThanOrEqual(at(scout, 'endedAt'));
    expect(at(scribe, 'startedAt')).toBeGreaterThanOrEqual(at(builder, 'endedAt'));
  });
});

describe('direct mode: before the build', () => {
  it('parks on uncommitted changes, naming the checkout and how many files, and builds on top of them once told go', async () => {
    const fx = await fixture();
    const events: UserEvent[] = [];
    const h = harnessFor(fx.home, undefined, (e) => void events.push(e));
    const job = await h.create({ repo: fx.repo, title: 'Add a thing', runner: 'stub' });
    await writeFile(join(fx.repo, 'README.md'), 'changed by the user\n');
    await writeFile(join(fx.repo, 'notes.txt'), 'new\n');
    const parked = await h.run(job.id);
    expect(parked.park).toMatchObject({ kind: 'dirty_checkout', from: 'build' });
    expect(parked.park?.reason).toBe(`${fx.repo} has uncommitted changes in 2 files`);
    expect(parked.agents.some((a) => a.phase === 'build')).toBe(false);
    expect(events.filter((e) => e.type !== 'checkpoint')).toEqual([expect.objectContaining({ type: 'parked', kind: 'dirty_checkout' })]);
    // Anything but go checks again, and the changes are still there.
    await h.answer(job.id, 'not yet');
    expect((await h.run(job.id)).park?.kind).toBe('dirty_checkout');
    await h.answer(job.id, 'go');
    const done = await h.run(job.id);
    expect(done.phase).toBe('done');
    expect(done.checkout?.dirtyApproved).toBe(true);
    expect(await readFile(join(fx.repo, 'README.md'), 'utf8')).toBe('changed by the user\n');
  });

  it('builds once the user commits the changes and says go', async () => {
    const fx = await fixture();
    const h = harnessFor(fx.home);
    const job = await h.create({ repo: fx.repo, title: 'Add a thing', runner: 'stub' });
    await writeFile(join(fx.repo, 'README.md'), 'changed\n');
    expect((await h.run(job.id)).park?.kind).toBe('dirty_checkout');
    git(fx.repo, 'commit', '-q', '-am', 'mine');
    const mine = git(fx.repo, 'rev-parse', 'HEAD');
    await h.answer(job.id, 'go');
    const done = await h.run(job.id);
    expect(done.phase).toBe('done');
    // The job's work is counted from where the build started, so the user's own commit is not the job's.
    expect(done.baseRef).toBe(mine);
  });

  it('pulls with --ff-only first, and starts the build from what it pulled', async () => {
    const fx = await tracked();
    const h = harnessFor(fx.home);
    const job = await h.create({ repo: fx.repo, title: 'Add a thing', runner: 'stub' });
    const theirs = await fx.pushFromElsewhere('theirs.txt');
    const done = await h.run(job.id);
    expect(done.phase).toBe('need_human');
    expect(done.baseRef).toBe(theirs);
    expect(git(fx.repo, 'merge-base', '--is-ancestor', theirs, 'main')).toBe('');
    expect(await jobFile(fx.home, job.id, 'notes.md')).toMatch(/git pull --ff-only: main moved from/);
  });

  it('parks with git\'s reason when the pull cannot fast-forward, and tries again when answered', async () => {
    const fx = await tracked();
    const h = harnessFor(fx.home);
    const job = await h.create({ repo: fx.repo, title: 'Add a thing', runner: 'stub' });
    await fx.pushFromElsewhere('theirs.txt');
    await writeFile(join(fx.repo, 'mine.txt'), 'mine\n');
    git(fx.repo, 'add', '.');
    git(fx.repo, 'commit', '-q', '-m', 'mine');
    const parked = await h.run(job.id);
    expect(parked.park).toMatchObject({ kind: 'checkout_blocked', from: 'build' });
    expect(parked.park?.reason).toMatch(/^git pull --ff-only from origin\/main failed in /);
    git(fx.repo, 'pull', '-q', '--rebase');
    await h.answer(job.id, 'go');
    expect((await h.run(job.id)).park?.kind).toBe('push_approval');
  });
});

describe('direct mode: one job per checkout', () => {
  it('gives a job that finds the checkout in use its own branch, from where the other started, and runs both', async () => {
    const fx = await fixture();
    const h = harnessFor(fx.home);
    const [first, second] = await Promise.all(['First', 'Second'].map((title) => h.create({ repo: fx.repo, title, runner: 'stub' })));
    expect([first?.phase, second?.phase]).toEqual(['plan', 'plan']);
    expect([first, second].filter((j) => j?.checkout !== undefined)).toHaveLength(1);
    git(fx.repo, 'commit', '-q', '--allow-empty', '-m', "the first job's work so far");
    const third = await h.create({ repo: fx.repo, title: 'Third', runner: 'stub' });
    expect(third.checkout).toBeUndefined();
    expect(third.baseRef).toBe(first?.baseRef);
    const done = await h.run(third.id);
    expect(done.phase).toBe('done');
    expect(done.agents.find((a) => a.id === 'builder')?.worktree).not.toBe(fx.repo);
    expect(git(fx.repo, 'branch', '--show-current').trim()).toBe('main');
  });

  it('goes back to the checkout once nobody uses it', async () => {
    const fx = await fixture();
    const h = harnessFor(fx.home);
    await h.run((await h.create({ repo: fx.repo, title: 'First', runner: 'stub' })).id);
    expect((await h.create({ repo: fx.repo, title: 'Second', runner: 'stub' })).checkout).toEqual({ branch: 'main' });
  });

  it('queues a second job until the first ends, even while the first is parked, when the project asks for direct mode by name', async () => {
    const fx = await fixture();
    const h = harnessFor(fx.home);
    await mkdir(join(fx.home, 'projects', 'repo'), { recursive: true });
    await writeFile(join(fx.home, 'projects', 'repo', 'project.json'), JSON.stringify({ maxActiveJobs: 3, workMode: 'direct' }));
    const first = await h.create({ repo: fx.repo, title: 'First', runner: 'stub', planFirst: true });
    const second = await h.create({ repo: fx.repo, title: 'Second', runner: 'stub' });
    expect([first.phase, second.phase]).toEqual(['plan', 'queued']);
    expect((await h.run(first.id)).park?.kind).toBe('plan_hold');
    expect((await h.jobs.read(second.id)).phase).toBe('queued');
    await h.answer(first.id, 'go');
    expect((await h.run(first.id)).phase).toBe('done');
    expect((await h.jobs.read(second.id)).phase).toBe('plan');
  });

  it('leaves a worktree-mode job on the same repository free to run alongside', async () => {
    const fx = await fixture();
    const h = harnessFor(fx.home);
    await mkdir(join(fx.home, 'projects', 'repo'), { recursive: true });
    await writeFile(join(fx.home, 'projects', 'repo', 'project.json'), JSON.stringify({ maxActiveJobs: 2 }));
    await h.create({ repo: fx.repo, title: 'Direct', runner: 'stub' });
    expect((await h.create({ repo: fx.repo, title: 'Isolated', runner: 'stub', workMode: 'worktree' })).phase).toBe('plan');
  });
});

describe('direct mode: after the review', () => {
  async function finished() {
    const fx = await tracked();
    const events: UserEvent[] = [];
    const h = harnessFor(fx.home, undefined, (e) => void events.push(e));
    const job = await h.create({ repo: fx.repo, title: 'Add a thing', runner: 'stub' });
    const parked = await h.run(job.id);
    return { ...fx, h, job: parked, events };
  }

  it('waits for push or done, saying how many commits on which branch are ready', async () => {
    const { h, job, events } = await finished();
    expect(job.park).toMatchObject({ kind: 'push_approval', from: 'review', reason: '1 commit on main is ready to push to origin/main' });
    expect(events.at(-1)).toMatchObject({ type: 'parked', kind: 'push_approval' });
    await expect(h.answer(job.id, 'yes')).rejects.toThrow(/reply push to push the commits, or done/);
  });

  it('pushes to the upstream when told push, and records it', async () => {
    const { h, job, repo, remote, home, events } = await finished();
    const done = await h.answer(job.id, 'Push.');
    expect(done.phase).toBe('done');
    expect(git(remote, 'rev-parse', 'main')).toBe(git(repo, 'rev-parse', 'main'));
    expect(done.checkout?.push).toMatchObject({ ok: true, remote: 'origin', target: 'refs/heads/main', commits: 1 });
    expect(await jobFile(home, job.id, 'notes.md')).toContain('git push: 1 commit of main pushed to origin refs/heads/main');
    expect(events.at(-1)).toMatchObject({ type: 'done', checkout: { branch: 'main', commits: 1, pushedTo: 'origin/main' } });
    // Waiting for the push is the user's step, not the reviewer escalating.
    const { entries } = await openMemory(home).ledger.read();
    expect(entries.find((e) => e.role === 'reviewer')?.outcome).toBe('completed');
  });

  it('finishes without pushing when told done', async () => {
    const { h, job, repo, remote } = await finished();
    const before = git(remote, 'rev-parse', 'main');
    const done = await h.answer(job.id, 'done');
    expect(done.phase).toBe('done');
    expect(done.checkout?.push).toBeUndefined();
    expect(git(remote, 'rev-parse', 'main')).toBe(before);
    expect(git(repo, 'rev-list', '--count', 'origin/main..main')).toBe('1');
  });

  it('parks again with the reason when the push fails, never forcing it', async () => {
    const { h, job, repo, pushFromElsewhere, events } = await finished();
    const theirs = await pushFromElsewhere('theirs.txt');
    const again = await h.answer(job.id, 'push');
    expect(again.park?.kind).toBe('push_approval');
    expect(again.park?.reason).toMatch(/^the push to origin failed: /);
    expect(again.checkout?.push).toMatchObject({ ok: false });
    expect(events.at(-1)).toMatchObject({ type: 'parked', kind: 'push_approval' });
    expect(git(repo, 'ls-remote', 'origin', 'refs/heads/main').split('\t')[0]).toBe(theirs);
    expect((await h.answer(job.id, 'done')).phase).toBe('done');
  });

  it('keeps the commits when the job is cancelled', async () => {
    const { h, job, repo } = await finished();
    const head = git(repo, 'rev-parse', 'main');
    expect((await h.cancel(job.id)).phase).toBe('cancelled');
    expect(git(repo, 'rev-parse', 'main')).toBe(head);
  });
});

describe('direct mode: housekeeping', () => {
  it('is never pruned: the checkout is the user\'s', async () => {
    const fx = await fixture();
    const h = harnessFor(fx.home);
    const job = await h.create({ repo: fx.repo, title: 'Add a thing', runner: 'stub' });
    await h.run(job.id);
    expect(await h.prune({ olderThanDays: 0, apply: true })).toEqual([]);
    expect(git(fx.repo, 'status', '--porcelain')).toBe('');
    expect(branches(fx.repo)).toEqual(['main']);
  });

  it('lets an agent write the checkout and its branch ref, but not the repository\'s config or hooks', async () => {
    const fx = await fixture();
    const runs: AgentRun[] = [];
    const stub = createStubRunner();
    const capture: AgentRunner = { id: 'claude', start: (run) => (runs.push(run), stub.start(run)) };
    const h = openHarness({ home: fx.home, rolesDir, runners: { stub, claude: capture } });
    const job = await h.create({ repo: fx.repo, title: 'Add a thing', runner: 'claude' });
    await h.run(job.id);
    const builder = runs.find((r) => r.role === 'builder');
    expect(builder?.cwd).toBe(fx.repo);
    expect(builder?.scope.allow).toContain(`Edit(/${fx.repo}/**)`);
    expect(builder?.scope.deny).toEqual(expect.arrayContaining([`Edit(/${fx.repo}/.git)`, `Edit(/${fx.repo}/.git/**)`]));
    expect(builder?.sandbox?.allowWrite).toContain(join(fx.repo, '.git', 'refs', 'heads', 'main'));
    expect(builder?.sandbox?.denyWrite).toEqual(expect.arrayContaining([join(fx.repo, '.git', 'config'), join(fx.repo, '.git', 'hooks')]));
    expect(runs.find((r) => r.role === 'planner')?.scope.allow).not.toContain(`Edit(/${fx.repo}/**)`);
    // Whatever Maven settings this machine has are hidden from the shell and from the Read tool alike.
    for (const r of runs) for (const f of r.sandbox?.denyRead ?? ['no list']) expect(r.scope.deny).toContain(`Read(/${f})`);
    // A planner looks inside libraries but never builds.
    expect(runs.find((r) => r.role === 'planner')?.env?.['PATH'] ?? '').not.toContain('/maven/bin');
  });
});
