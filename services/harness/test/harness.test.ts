import { openAgents } from '@openclaw-mind/agents';
import { openMemory } from '@openclaw-mind/memory';
import { MAX_PLAN_ROUNDS, type Job } from '@openclaw-mind/contracts';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { exitCodeFor } from '../src/harness.js';
import { fixture, git, harnessFor, jobFile, writeStub, slots } from './helpers.js';

const TOKEN = 'ZEBRA-LESSON-7731';

async function start(opts: { title?: string; type?: 'feature' | 'review' | 'cleanup'; tags?: string[]; planFirst?: boolean; stub?: Record<string, unknown>; project?: string; workMode?: 'direct' | 'worktree' } = {}) {
  const fx = await fixture();
  const h = harnessFor(fx.home);
  const job = await h.create({ repo: fx.repo, title: opts.title ?? 'Add a thing', runner: 'stub', ...(opts.type === undefined ? {} : { type: opts.type }), ...(opts.tags === undefined ? {} : { tags: opts.tags }), ...(opts.planFirst === undefined ? {} : { planFirst: opts.planFirst }), ...(opts.project === undefined ? {} : { project: opts.project }), ...(opts.workMode === undefined ? {} : { workMode: opts.workMode }) });
  if (opts.stub !== undefined) await writeStub(fx.home, job.id, opts.stub);
  return { ...fx, h, job };
}

const phases = (j: Job): string[] => j.history.map((x) => `${x.from}>${x.to}`);

describe('a feature job through the stub runner', () => {
  it('runs plan, plan review, build and review to done, checking each deliverable', async () => {
    const { h, home, job } = await start();
    expect(job.phase).toBe('plan');
    const done = await h.run(job.id);
    expect(done.phase).toBe('done');
    expect(phases(done)).toEqual(['intake>plan', 'plan>plan_review', 'plan_review>build', 'build>review', 'review>done'].map((x) => x));
    expect(await readdir(join(home, 'state', 'jobs', job.id))).toEqual(expect.arrayContaining(['job.json', 'notes.md', 'plan.md', 'plan-review.md', 'review.md', 'agents', 'logs']));
    expect(done.agents.map((a) => `${a.id}:${a.status}`)).toEqual(['planner:done', 'plan-reviewer:done', 'builder:done', 'reviewer:done']);
    expect(exitCodeFor(done)).toBe(0);
  });

  it('gives each agent its own worktree on a branch mind/<job>/<role>, kept after the job', async () => {
    const { h, repo, job, home } = await start({ workMode: 'worktree' });
    const done = await h.run(job.id);
    const branches = git(repo, 'branch', '--list', `mind/${job.id}/*`).split('\n').map((b) => b.replace(/^[+* ]+/, ''));
    expect(branches).toEqual([`mind/${job.id}/builder`, `mind/${job.id}/plan-reviewer`, `mind/${job.id}/planner`, `mind/${job.id}/reviewer`]);
    expect(git(repo, 'log', '--format=%s', `${done.baseRef}..mind/${job.id}/builder`)).toContain('stub: Add a thing');
    const reviewer = done.agents.find((a) => a.id === 'reviewer');
    expect(reviewer?.worktree).toContain(join(home, 'projects'));
    // the reviewer's checkout starts from the builder's commit, so it can run the code it reviews
    expect(git(reviewer?.worktree ?? '', 'log', '--format=%s', '-1')).toContain('stub:');
  });

  it('writes the timeline and one ledger entry per agent, with outcomes', async () => {
    const { h, home, job } = await start();
    await h.run(job.id);
    const notes = await jobFile(home, job.id, 'notes.md');
    expect(notes).toContain('plan -> plan_review (outputs_ok)');
    expect(notes).toContain('review -> done (verdict)');
    expect(notes).toContain('ledger: 4 entries written');
    const { entries } = await openMemory(home).ledger.read();
    expect(entries.map((e) => [e.role, e.outcome, e.kind])).toEqual([
      ['planner', 'completed', 'phase'],
      ['plan-reviewer', 'completed', 'phase'],
      ['builder', 'completed', 'phase'],
      ['reviewer', 'completed', 'phase'],
    ]);
    expect(entries.every((e) => e.job === job.id && e.type === 'feature' && e.planRounds === 1)).toBe(true);
  });

  it('puts the planted lesson in every role\'s saved prompt and layers in the documented order', async () => {
    const { h, home, job } = await start({ tags: ['ui'] });
    await openMemory(home).lessons.learn(`Always ${TOKEN}.`);
    await h.run(job.id);
    const exec = await start({ type: 'cleanup', title: 'Tidy imports' });
    await openMemory(exec.home).lessons.learn(`Always ${TOKEN}.`);
    await exec.h.run(exec.job.id);
    const prompts = [
      ...(await readdir(join(home, 'state', 'jobs', job.id, 'agents'))).map((f) => join(home, 'state', 'jobs', job.id, 'agents', f)),
      ...(await readdir(join(exec.home, 'state', 'jobs', exec.job.id, 'agents'))).map((f) => join(exec.home, 'state', 'jobs', exec.job.id, 'agents', f)),
    ].filter((f) => f.endsWith('.prompt.md'));
    const names = prompts.map((p) => p.split('/').pop());
    expect(names).toEqual(expect.arrayContaining(['planner.prompt.md', 'plan-reviewer.prompt.md', 'builder.prompt.md', 'test-author.prompt.md', 'reviewer.prompt.md', 'executor.prompt.md']));
    for (const file of prompts) {
      const text = await readFile(file, 'utf8');
      expect(text, file).toContain(TOKEN);
      const at = ['# 1. Role', '# 2. Persona', '# 3. Job context', "# 4. Earlier helpers' output", '# 5. Team protocol', '# 6. Safety rules', '# 7. Lessons from the user', '# 8. Prior experience'].map((m) => text.indexOf(m));
      expect(at.every((i) => i >= 0), file).toBe(true);
      expect([...at].sort((a, b) => a - b), file).toEqual(at);
      expect(text.includes('# 9. Hiring history'), file).toBe(file.endsWith('planner.prompt.md'));
    }
  });

  it('runs the test phase for a job tagged ui', async () => {
    const { h, job } = await start({ tags: ['ui'] });
    const done = await h.run(job.id);
    expect(phases(done)).toContain('build>test');
    expect(done.agents.map((a) => a.id)).toContain('test-author');
  });
});

describe('the orchestrator that started a job', () => {
  it('is recorded on the job when given, and left unset otherwise', async () => {
    const { home, repo } = await fixture();
    const h = harnessFor(home);
    const started = await h.create({ repo, title: 'From chat', runner: 'stub', orchestrator: 'bruce' });
    expect(started.orchestrator).toBe('bruce');
    expect((await h.jobs.read(started.id)).orchestrator).toBe('bruce');
    const direct = await h.create({ repo, title: 'From the command line', runner: 'stub', project: 'other' });
    expect(direct.orchestrator).toBeUndefined();
  });
});

describe('model tiers', () => {
  it('runs the reviewer on a different model from the builder', async () => {
    const { h, home, job } = await start();
    await writeFile(join(home, 'tiers.json'), JSON.stringify({ high: 'sonnet', mid: 'sonnet', low: 'sonnet' }));
    const done = await h.run(job.id);
    const builder = done.agents.find((a) => a.id === 'builder');
    const reviewer = done.agents.find((a) => a.id === 'reviewer');
    expect(builder?.model).toBe('sonnet');
    expect(reviewer?.model).not.toBe('sonnet');
    expect(reviewer?.modelNote).toMatch(/which the builder ran on/);
    expect(await jobFile(home, job.id, 'notes.md')).toContain('reviewer:');
  });
});

describe('deliverable checks park the job', () => {
  it('parks with the exact missing section, and a retry after an answer succeeds', async () => {
    const { h, home, job } = await start({ stub: { behavior: { planner: { omit: ['Acceptance'] } } } });
    const parked = await h.run(job.id);
    expect(parked).toMatchObject({ phase: 'need_human', park: { from: 'plan', kind: 'missing_outputs', missing: ['plan.md: section "Acceptance"'] } });
    expect(exitCodeFor(parked)).toBe(3);
    expect(parked.agents[0]?.status).toBe('failed');
    await writeStub(home, job.id, {});
    const answered = await h.answer(job.id, 'please include acceptance');
    expect(answered).toMatchObject({ phase: 'plan', feedback: 'please include acceptance' });
    const done = await h.run(job.id);
    expect(done.phase).toBe('done');
    expect(done.agents.find((a) => a.id === 'planner')).toMatchObject({ status: 'done', attempts: 2 });
    expect(await readdir(join(home, 'state', 'jobs', job.id))).toContain('plan.round1.md');
  });

  it('exits 2 when the plan reviewer or the reviewer writes no verdict line', async () => {
    const a = await start({ stub: { behavior: { 'plan-reviewer': { omit: ['verdict'] } } } });
    const planReview = await a.h.run(a.job.id);
    expect(planReview).toMatchObject({ phase: 'need_human', park: { from: 'plan_review', kind: 'no_verdict' } });
    expect(exitCodeFor(planReview)).toBe(2);
    const b = await start({ stub: { behavior: { reviewer: { omit: ['verdict'] } } } });
    const review = await b.h.run(b.job.id);
    expect(review).toMatchObject({ phase: 'need_human', park: { from: 'review', kind: 'no_verdict' } });
    expect(exitCodeFor(review)).toBe(2);
  });
});

describe('plan review loop', () => {
  it('returns a failed plan to the planner with the critique attached, then passes', async () => {
    const { h, home, job } = await start({ stub: { planReviewVerdicts: ['fail', 'pass'] } });
    const done = await h.run(job.id);
    expect(done.phase).toBe('done');
    expect(phases(done)).toEqual(['intake>plan', 'plan>plan_review', 'plan_review>plan', 'plan>plan_review', 'plan_review>build', 'build>review', 'review>done']);
    expect(done).toMatchObject({ planRounds: 2, planRejections: 1 });
    const files = await readdir(join(home, 'state', 'jobs', job.id));
    expect(files).toEqual(expect.arrayContaining(['plan.round1.md', 'plan-review.round1.md']));
    const prompt = await jobFile(home, job.id, 'agents/planner.prompt.md');
    expect(prompt).toContain('Feedback to address:');
    expect(prompt).toContain('acceptance criteria are not testable');
    expect(prompt).toContain('plan-review.round1.md');
    const { entries } = await openMemory(home).ledger.read();
    expect(entries.find((e) => e.role === 'planner')?.outcome).toBe('plan_rejected');
    expect(entries.find((e) => e.role === 'plan-reviewer')?.outcome).toBe('completed');
  });

  it(`gives up after ${MAX_PLAN_ROUNDS} failed rounds and parks for the user`, async () => {
    const { h, job } = await start({ stub: { planReviewVerdicts: ['fail', 'fail', 'fail', 'pass'] } });
    const parked = await h.run(job.id);
    expect(parked).toMatchObject({ phase: 'need_human', planRounds: MAX_PLAN_ROUNDS, park: { from: 'plan_review', kind: 'rounds_exhausted' } });
    expect(phases(parked).filter((x) => x === 'plan_review>plan')).toHaveLength(MAX_PLAN_ROUNDS - 1);
    expect(exitCodeFor(parked)).toBe(3);
    // the user's guidance gives the plan a fresh budget
    const resumed = await h.answer(job.id, 'use the simplest approach');
    expect(resumed).toMatchObject({ phase: 'plan', planRounds: 0, feedback: 'use the simplest approach' });
  });

  it('parks on a need-human verdict', async () => {
    const { h, job } = await start({ stub: { planReviewVerdicts: ['need-human'] } });
    expect(await h.run(job.id)).toMatchObject({ phase: 'need_human', park: { kind: 'verdict_need_human' } });
  });
});

describe('plan-first jobs', () => {
  it('hold after a passing review, with the plan written', async () => {
    const { h, home, job } = await start({ planFirst: true });
    expect(await h.run(job.id)).toMatchObject({ phase: 'need_human', park: { from: 'plan_review', kind: 'plan_hold' } });
    expect(await jobFile(home, job.id, 'plan.md')).toContain('## Goal');
  });

  it.each(['approve', 'LGTM', 'ok'])('build when the answer is "%s"', async (word) => {
    const { h, job } = await start({ planFirst: true });
    await h.run(job.id);
    expect((await h.answer(job.id, word)).phase).toBe('build');
    expect((await h.run(job.id)).phase).toBe('done');
  });

  it('re-plan on any other answer, and hold again', async () => {
    const { h, job } = await start({ planFirst: true });
    await h.run(job.id);
    expect(await h.answer(job.id, 'also handle empty input')).toMatchObject({ phase: 'plan', feedback: 'also handle empty input' });
    expect((await h.run(job.id)).phase).toBe('need_human');
  });
});

describe('hiring at build', () => {
  const stub = { helpers: [{ id: 'scout', skills: ['research'], feeds: 'builder' }, { id: 'scribe', skills: ['docs'] }] };

  it('fills seats, runs a feeds=builder helper to the end before the builder starts, and checks every helper left notes', async () => {
    const { h, home, job } = await start({ stub: { ...stub, delayMs: 30 } });
    const done = await h.run(job.id);
    expect(done.phase).toBe('done');
    const byId = Object.fromEntries(done.agents.map((a) => [a.id, a]));
    expect(Object.keys(byId)).toEqual(expect.arrayContaining(['hire-scout', 'hire-scribe', 'builder']));
    const scout = byId['hire-scout'];
    const builder = byId['builder'];
    const scribe = byId['hire-scribe'];
    expect(Date.parse(scout?.endedAt ?? '')).toBeLessThanOrEqual(Date.parse(builder?.startedAt ?? ''));
    expect(Date.parse(scribe?.startedAt ?? '')).toBeLessThanOrEqual(Date.parse(scout?.endedAt ?? '') + 1000 + 30);
    expect(await jobFile(home, job.id, 'helpers/hire-scout.md')).toContain('Helper output');
    const builderPrompt = await jobFile(home, job.id, 'agents/builder.prompt.md');
    expect(builderPrompt).toContain("# 4. Earlier helpers' output");
    expect(builderPrompt).toMatch(/## hire-scout/);
    const team = JSON.parse(await jobFile(home, job.id, 'a2a/team.json'));
    expect(team.lead).toBe('builder');
    expect(team.members.map((m: { id: string }) => m.id)).toEqual(['builder', 'hire-scout', 'hire-scribe', 'reviewer']);
    expect(await jobFile(home, job.id, 'agents/hire-scribe.prompt.md')).toContain('You are a temporary hire for job');
    const { entries } = await openMemory(home).ledger.read();
    expect(entries.filter((e) => e.kind === 'helper').map((e) => e.role).sort()).toEqual(['hire-scout', 'hire-scribe']);
  });

  it('starts a feeds=builder helper strictly before the builder by log order', async () => {
    const { h, job } = await start({ stub: { helpers: [{ id: 'scout', skills: ['research'], feeds: 'builder' }], delayMs: 60 } });
    const done = await h.run(job.id);
    const started = done.agents.filter((a) => a.phase === 'build').sort((a, b) => (a.startedAt ?? '').localeCompare(b.startedAt ?? '')).map((a) => a.id);
    expect(started).toEqual(['hire-scout', 'builder']);
  });

  it('prefers a resident whose skills cover the seat and files helper ledger entries under the resident id', async () => {
    const fx = await fixture();
    const h = harnessFor(fx.home);
    await openAgents(fx.home).roster.moveIn({ name: 'Rae', role: 'researcher', skills: ['research'], tier: 'mid' });
    const job = await h.create({ repo: fx.repo, title: 'Dig', runner: 'stub' });
    await writeStub(fx.home, job.id, { helpers: [{ id: 'scout', skills: ['research'] }] });
    const done = await h.run(job.id);
    expect(done.agents.find((a) => a.id === 'rae')).toMatchObject({ kind: 'helper', resident: true });
    const { entries } = await openMemory(fx.home).ledger.read();
    expect(entries.find((e) => e.kind === 'helper')).toMatchObject({ role: 'rae', outcome: 'completed' });
  });

  it('parks when a helper leaves no notes and names the file', async () => {
    const { h, job } = await start({ stub: { ...stub, behavior: { 'hire-scribe': { fail: true } } } });
    const parked = await h.run(job.id);
    expect(parked).toMatchObject({ phase: 'need_human', park: { from: 'build', kind: 'missing_outputs', missing: ['helpers/hire-scribe.md'] } });
    expect(parked.agents.find((a) => a.id === 'hire-scribe')?.status).toBe('failed');
    expect(parked.agents.find((a) => a.id === 'builder')?.status).toBe('done');
  });

  it('parks without running the builder when a feeding helper fails', async () => {
    const { h, job } = await start({ stub: { ...stub, behavior: { 'hire-scout': { fail: true } } } });
    const parked = await h.run(job.id);
    expect(parked.park).toMatchObject({ kind: 'missing_outputs', missing: ['helpers/hire-scout.md'] });
    expect(parked.agents.map((a) => a.id)).not.toContain('builder');
  });

  it('delivers PhaseChange to job-scoped helpers and Teardown at the end', async () => {
    const { h, home, job } = await start({ stub: { helpers: [{ id: 'keeper', skills: ['docs'], scope: 'job' }] } });
    const done = await h.run(job.id);
    expect(done.agents.find((a) => a.id === 'hire-keeper')?.status).toBe('standing');
    const inbox = (await jobFile(home, job.id, 'a2a/inbox/hire-keeper.jsonl')).trim().split('\n').map((l) => JSON.parse(l) as { type: string; payload: { phase?: string } });
    // Invoked in build, told the job moved on to review, invoked again for it, then released.
    expect(inbox.map((m) => m.type)).toEqual(['Assign', 'PhaseChange', 'Assign', 'Teardown']);
    expect(inbox[1]?.payload.phase).toBe('review');
  });
});

describe('job-scoped helpers', () => {
  const keeper = { helpers: [{ id: 'keeper', skills: ['docs'], scope: 'job' }, { id: 'scribe', skills: ['docs'] }] };

  it('are invoked again in every later phase the job visits, and their earlier notes are kept as a round', async () => {
    const { h, home, job } = await start({ tags: ['ui'], stub: keeper });
    const done = await h.run(job.id);
    expect(done.phase).toBe('done');
    // build, test and review for the job-scoped helper; build only for the phase-scoped one.
    expect(done.agents.find((a) => a.id === 'hire-keeper')).toMatchObject({ status: 'standing', attempts: 3, phase: 'review' });
    expect(done.agents.find((a) => a.id === 'hire-scribe')).toMatchObject({ attempts: 1, phase: 'build' });
    const files = await readdir(join(home, 'state', 'jobs', job.id, 'helpers'));
    expect(files).toEqual(expect.arrayContaining(['hire-keeper.md', 'hire-keeper.round1.md', 'hire-keeper.round2.md', 'hire-scribe.md']));
    expect(files).not.toContain('hire-scribe.round1.md');
  });

  it('start before the phase agent when they feed the builder, and only the fresh notes reach its prompt', async () => {
    const { h, home, job } = await start({ stub: { helpers: [{ id: 'keeper', skills: ['docs'], scope: 'job', feeds: 'builder' }] } });
    const done = await h.run(job.id);
    expect(done.phase).toBe('done');
    const prompt = await jobFile(home, job.id, 'agents/reviewer.prompt.md');
    expect(prompt.match(/## hire-keeper/g)).toHaveLength(1);
    const keeperEnd = done.agents.find((a) => a.id === 'hire-keeper')?.endedAt as string;
    const reviewerStart = done.agents.find((a) => a.id === 'reviewer')?.startedAt as string;
    expect(keeperEnd <= reviewerStart).toBe(true);
  });

  it('are not run again when the same phase is retried', async () => {
    const { h, job } = await start({ stub: { ...keeper, behavior: { reviewer: { fail: true } } }, workMode: 'worktree' });
    const parked = await h.run(job.id);
    expect(parked.park).toMatchObject({ kind: 'agent_failed', from: 'review' });
    const keeperRuns = parked.agents.find((a) => a.id === 'hire-keeper')?.attempts;
    expect(keeperRuns).toBe(2);
    await h.answer(job.id, 'go');
    await h.run(job.id);
    expect((await h.jobs.read(job.id)).agents.find((a) => a.id === 'hire-keeper')?.attempts).toBe(2);
  });
});

describe('one runner per job', () => {
  it('refuses a second process while the first is alive, takes over a dead one\'s lease, and releases its own', async () => {
    const { h, home, job } = await start();
    const lock = join(home, 'state', 'jobs', job.id, 'run.lock');
    await writeFile(lock, `${process.ppid}\n`);
    await expect(h.run(job.id)).rejects.toThrow(new RegExp(`already being run by process ${process.ppid}`));
    expect(await h.runnerOf(job.id)).toBe(process.ppid);
    await writeFile(lock, '2147483646\n');
    expect(await h.runnerOf(job.id)).toBeUndefined();
    expect((await h.run(job.id)).phase).toBe('done');
    expect(await readFile(lock, 'utf8').catch(() => 'gone')).toBe('gone');
  });
});

describe('failures', () => {
  it('parks with exit code 4 when an agent runs past the time limit, and with 3 when it exits non-zero', async () => {
    const t = await start({ stub: { behavior: { planner: { stall: true } } } });
    await writeFile(join(t.home, 'harness.json'), JSON.stringify({ phaseTimeoutMinutes: 0.0005 }));
    const timedOut = await t.h.run(t.job.id);
    expect(timedOut).toMatchObject({ phase: 'need_human', park: { kind: 'timeout' } });
    expect(exitCodeFor(timedOut)).toBe(4);
    const f = await start({ stub: { behavior: { planner: { fail: true } } } });
    const failed = await f.h.run(f.job.id);
    expect(failed.park).toMatchObject({ kind: 'agent_failed' });
    expect(exitCodeFor(failed)).toBe(3);
    const { entries } = await openMemory(f.home).ledger.read();
    expect(entries).toEqual([]);
    expect((await f.h.cancel(f.job.id)).phase).toBe('cancelled');
    const after = await openMemory(f.home).ledger.read();
    expect(after.entries.map((e) => [e.role, e.outcome])).toEqual([['planner', 'failed']]);
  });

  it('turns an agent question into a park and delivers the answer to its inbox', async () => {
    const { h, home, job } = await start({ stub: { behavior: { builder: { ask: 'which database?' } } } });
    const parked = await h.run(job.id);
    expect(parked).toMatchObject({ phase: 'need_human', park: { from: 'build', kind: 'agent_question', asker: 'builder', reason: 'which database?' } });
    await h.answer(job.id, 'sqlite');
    const inbox = (await jobFile(home, job.id, 'a2a/inbox/builder.jsonl')).trim().split('\n').map((l) => JSON.parse(l) as { type: string; payload: Record<string, string> });
    expect(inbox.map((m) => m.type)).toEqual(['Assign', 'HumanAnswer']);
    expect(inbox[1]?.payload['answer']).toBe('sqlite');
    const done = await h.run(job.id);
    expect(done.phase).toBe('done');
    expect(done.agents.find((a) => a.id === 'builder')?.attempts).toBe(2);
  });
});

describe('cancel', () => {
  it('ends a queued job without agents and frees nothing it never held', async () => {
    const { h, job, repo, home } = await start();
    await slots(home, 1);
    const second = await h.create({ repo, title: 'Second', runner: 'stub' });
    expect(second.phase).toBe('queued');
    const cancelled = await h.cancel(second.id);
    expect(cancelled.phase).toBe('cancelled');
    expect((await h.jobs.read(job.id)).phase).toBe('plan');
  });
});
