import { openPolicy, exactBashRule } from '@openclaw-mind/policy';
import type { UserEvent } from '@openclaw-mind/contracts';
import { formatForUser } from '../../notify/src/format.js';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createStubRunner, exitCodeFor, openHarness, type AgentRun, type AgentRunner } from '../src/index.js';
import { clock, fixture, jobFile, rolesDir, writeStub } from './helpers.js';

const COMMAND = 'pnpm add left-pad';

/** The stub, remembering every run it was asked to start. */
function capturing(): { runner: AgentRunner; runs: AgentRun[] } {
  const stub = createStubRunner();
  const runs: AgentRun[] = [];
  return { runs, runner: { id: 'stub', start: (run) => (runs.push(run), stub.start(run)) } };
}

async function setup(stub: Record<string, unknown>, opts: { tags?: string[]; now?: () => Date } = {}) {
  const fx = await fixture();
  const cap = capturing();
  const events: UserEvent[] = [];
  const h = openHarness({ home: fx.home, rolesDir, runners: { stub: cap.runner, claude: cap.runner }, onEvent: (e) => void events.push(e), ...(opts.now === undefined ? {} : { now: opts.now }) });
  const job = await h.create({ repo: fx.repo, title: 'Add a thing', runner: 'stub', project: 'p', ...(opts.tags === undefined ? {} : { tags: opts.tags }) });
  await writeStub(fx.home, job.id, stub);
  return { ...fx, h, job, runs: cap.runs, events, policy: openPolicy(fx.home, opts.now === undefined ? {} : { now: opts.now }) };
}

const needs = (command = COMMAND) => ({ behavior: { builder: { needs: command } } });
const buildRuns = (runs: AgentRun[]): AgentRun[] => runs.filter((r) => r.agentId === 'builder');

describe('a tool call that needs approval', () => {
  it('parks the job, files a request, and tells the user once', async () => {
    const { h, job, policy, events } = await setup(needs());
    const parked = await h.run(job.id);
    expect(parked).toMatchObject({ phase: 'need_human', park: { kind: 'awaiting_approval', from: 'build' } });
    expect(exitCodeFor(parked)).toBe(3);
    const [waiting] = parked.park?.approvals ?? [];
    expect(waiting).toMatchObject({ command: COMMAND, status: 'pending' });
    const pending = await (await policy.approvals('p')).pending();
    expect(pending.map((a) => [a.id, a.jobId, a.actor, a.action])).toEqual([[waiting?.id, job.id, 'builder', COMMAND]]);
    expect(events.filter((e) => e.type === 'approval')).toEqual([expect.objectContaining({ type: 'approval', id: waiting?.id, job: job.id, role: 'builder' })]);
    expect(events.filter((e) => e.type === 'parked')).toEqual([]);
    expect(parked.agents.find((a) => a.id === 'builder')).toMatchObject({ status: 'stopped', sessionId: expect.any(String) });
  });

  it('asks nobody about Docker for a sandboxed agent, which could not reach it after a yes', async () => {
    const { h, job, policy, events, home } = await setup(needs('docker version'));
    await h.run(job.id);
    expect(events.filter((e) => e.type === 'approval')).toEqual([]);
    expect(await (await policy.approvals('p')).pending()).toEqual([]);
    expect(await jobFile(home, job.id, 'notes.md')).toContain('the sandbox keeps agents from Docker');
  });

  it('tells the resumed agent what the brief gained while it waited, and not what it already knew', async () => {
    let clock = Date.now();
    const { h, job, policy, runs } = await setup(needs(), { now: () => new Date((clock += 1000)) });
    await h.brief(job.id, 'OLD-NEWS');
    const parked = await h.run(job.id);
    await h.brief(job.id, 'The class listing is in api.txt.');
    await (await policy.approvals('p')).resolve(parked.park?.approvals?.[0]?.id as string, 'approve');
    await h.resumeApproved();
    await h.run(job.id);
    const second = buildRuns(runs)[1] as AgentRun;
    expect(second.continuation).toContain(`approved "${COMMAND}"`);
    expect(second.continuation).toContain('The class listing is in api.txt.');
    expect(second.continuation).not.toContain('OLD-NEWS');
  });

  it('runs the phase again on approval, resuming the agent session with the rule added for this job only', async () => {
    const { h, job, policy, runs, home } = await setup(needs());
    const parked = await h.run(job.id);
    const id = parked.park?.approvals?.[0]?.id as string;
    const sessionBefore = parked.agents.find((a) => a.id === 'builder')?.sessionId;
    await (await policy.approvals('p')).resolve(id, 'approve');
    expect(await h.resumeApproved()).toEqual([job.id]);
    const queuedAgain = await h.jobs.read(job.id);
    expect(queuedAgain).toMatchObject({ phase: 'build', grants: [COMMAND], resume: { agentId: 'builder', sessionId: sessionBefore } });
    const done = await h.run(job.id);
    expect(done.phase).toBe('done');
    const [first, second] = buildRuns(runs) as [AgentRun, AgentRun];
    expect(first.session.resume).toBe(false);
    expect(first.scope.allow).not.toContain(exactBashRule(COMMAND));
    expect(second.session).toEqual({ id: sessionBefore, resume: true });
    expect(second.continuation).toContain(`approved "${COMMAND}"`);
    expect(second.scope.allow).toContain(exactBashRule(COMMAND));
    expect(second.continuation).not.toContain('The brief gained');
    // The grant belongs to this job: the policy a new job gets has no trace of it.
    expect((await openPolicy(home).load('p')).rules.some((r) => r.match.args?.includes('left-pad'))).toBe(false);
    expect(await jobFile(home, job.id, 'agents/builder.prompt.md')).toContain('Add a thing');
    expect(done.agents.find((a) => a.id === 'builder')).toMatchObject({ status: 'done', attempts: 2 });
    expect(done.resume).toBeUndefined();
  });

  it('resumes the agent when the answer comes while the user is still being told, not judging the job by its old result', async () => {
    const fx = await fixture();
    const cap = capturing();
    const h = openHarness({
      home: fx.home,
      rolesDir,
      runners: { stub: cap.runner, claude: cap.runner },
      // The orchestrator answers inside the turn that delivers the notice.
      onEvent: async (e) => {
        if (e.type !== 'approval') return;
        await (await openPolicy(fx.home).approvals('p')).resolve(e.id, 'approve');
        await h.resumeApproved();
      },
    });
    const job = await h.create({ repo: fx.repo, title: 'Tidy up', type: 'cleanup', runner: 'stub', project: 'p' });
    await writeStub(fx.home, job.id, { behavior: { executor: { needs: COMMAND } } });
    const done = await h.run(job.id);
    expect(done.phase).toBe('done');
    expect(done.resume).toBeUndefined();
    const runs = cap.runs.filter((r) => r.agentId === 'executor');
    expect(runs.map((r) => r.session.resume)).toEqual([false, true]);
    expect(runs[1]?.scope.allow).toContain(exactBashRule(COMMAND));
  });

  it('on a deny resumes the agent with the refusal explained and nothing granted, and does not ask again', async () => {
    const { h, job, policy, runs } = await setup(needs());
    const parked = await h.run(job.id);
    await (await policy.approvals('p')).resolve(parked.park?.approvals?.[0]?.id as string, 'no, use plain code');
    await h.resumeApproved();
    const done = await h.run(job.id);
    expect(done.phase).toBe('done');
    const second = buildRuns(runs)[1] as AgentRun;
    expect(second.session.resume).toBe(true);
    expect(second.continuation).toContain(`declined "${COMMAND}"`);
    expect(second.continuation).toContain('Do not run it or work around the refusal');
    expect(second.scope.allow).not.toContain(exactBashRule(COMMAND));
    expect(done.grants ?? []).toEqual([]);
  });

  it('does not ask a second time about a command that was already answered', async () => {
    const { h, job, policy } = await setup({ behavior: { builder: { needs: COMMAND, denied: [COMMAND] } } });
    const parked = await h.run(job.id);
    const id = parked.park?.approvals?.[0]?.id as string;
    await (await policy.approvals('p')).resolve(id, 'deny');
    await h.resumeApproved();
    const done = await h.run(job.id);
    expect(done.phase).toBe('done');
    expect(await (await policy.approvals('p')).list()).toHaveLength(1);
  });

  it('counts an unanswered request as a no once it expires', async () => {
    const c = clock();
    const { h, job } = await setup(needs(), { now: c.now });
    await h.run(job.id);
    c.advance(61);
    expect(await h.resumeApproved()).toEqual([job.id]);
    const after = await h.jobs.read(job.id);
    expect(after.resume?.note).toContain('did not answer in time');
    expect(after.grants ?? []).toEqual([]);
  });

  it('is answered by "mind job answer" too, with the same words', async () => {
    const { h, job } = await setup(needs());
    await h.run(job.id);
    const answered = await h.answer(job.id, 'yes');
    expect(answered).toMatchObject({ phase: 'build', grants: [COMMAND] });
  });

  it('waits for every request before it resumes', async () => {
    const { h, job, policy, events } = await setup({ behavior: { builder: { needs: COMMAND, denied: ['npm install lodash'] } } });
    const parked = await h.run(job.id);
    const ids = (parked.park?.approvals ?? []).map((a) => a.id);
    expect(ids).toHaveLength(2);
    // One notice asks about both: a second one of the same kind would be held back, and the user would never see it.
    const asked = events.filter((e) => e.type === 'approval');
    expect(asked).toHaveLength(1);
    for (const command of [COMMAND, 'npm install lodash']) expect(formatForUser(asked[0] as UserEvent)).toContain(command);
    const approvals = await policy.approvals('p');
    await approvals.resolve(ids[0] as string, 'approve');
    expect(await h.resumeApproved()).toEqual([]);
    expect((await h.jobs.read(job.id)).park?.approvals?.map((a) => a.status)).toEqual(['approved', 'pending']);
    await approvals.resolve(ids[1] as string, 'approve');
    expect(await h.resumeApproved()).toEqual([job.id]);
    expect((await h.jobs.read(job.id)).grants).toEqual([COMMAND, 'npm install lodash']);
  });

  it('leaves what policy denies outright, or a person cannot approve, as a denial', async () => {
    const { h, job, policy } = await setup({ behavior: { builder: { denied: ['sudo ls', 'git push --force origin main', 'terraform apply', 'sh -c "pnpm add x"'] } } });
    const done = await h.run(job.id);
    expect(done.phase).toBe('done');
    expect(await (await policy.approvals('p')).list()).toEqual([]);
  });

  it('does not stop a planner that wrote its plan without the command it was refused', async () => {
    const { h, job, policy, events } = await setup({ behavior: { planner: { denied: ['jar tf lib.jar'] } } });
    const done = await h.run(job.id);
    expect(done.phase).toBe('done');
    expect(done.agents.find((a) => a.id === 'planner')).toMatchObject({ status: 'done', attempts: 1 });
    expect(await (await policy.approvals('p')).list()).toEqual([]);
    expect(events.filter((e) => e.type === 'approval')).toEqual([]);
    expect((await policy.audit.query({ jobId: job.id })).map((r) => r.action)).toContain('Bash: jar tf lib.jar');
  });

  it('still asks when a planner stopped at a refused command with no plan', async () => {
    const { h, job } = await setup({ behavior: { planner: { needs: 'jar tf lib.jar' } } });
    expect(await h.run(job.id)).toMatchObject({ phase: 'need_human', park: { kind: 'awaiting_approval', from: 'plan' } });
  });

  it('still asks when a builder finished but was refused a command', async () => {
    const { h, job } = await setup({ behavior: { builder: { denied: [COMMAND] } } });
    expect(await h.run(job.id)).toMatchObject({ phase: 'need_human', park: { kind: 'awaiting_approval', from: 'build' } });
  });

  it('cannot be approved into a read-only role writing', async () => {
    const { h, job, policy } = await setup({ behavior: { planner: { denied: [COMMAND] } } });
    const done = await h.run(job.id);
    expect(done.phase).toBe('done');
    expect(await (await policy.approvals('p')).list()).toEqual([]);
  });
});

describe('budgets', () => {
  const home = async (h: string, budgets: Record<string, unknown>): Promise<void> => writeFile(join(h, 'harness.json'), JSON.stringify({ budgets }));
  const usage = { usage: { costUsd: 0.3, inputTokens: 100, outputTokens: 10 } };

  it('parks the job before a phase when the job has spent its cost budget, naming the budget', async () => {
    const { h, job, home: dir, events } = await setup(usage);
    await home(dir, { jobCostUsd: 0.5 });
    const parked = await h.run(job.id);
    expect(parked).toMatchObject({ phase: 'need_human', park: { kind: 'budget_exceeded', from: 'build', budget: { name: 'job_cost', limit: 0.5 } } });
    expect(parked.park?.budget?.spent).toBeCloseTo(0.6);
    expect(parked.park?.reason).toBe('the job cost budget ran out: $0.60 spent of $0.50 allowed');
    expect(events.filter((e) => e.type === 'parked')).toEqual([expect.objectContaining({ kind: 'budget_exceeded', reason: expect.stringContaining('job cost budget') })]);
    expect(exitCodeFor(parked)).toBe(3);
  });

  it('raises every ceiling by one multiple when the user approves, and refuses any other answer', async () => {
    const { h, job, home: dir } = await setup(usage);
    await home(dir, { jobCostUsd: 0.5 });
    await h.run(job.id);
    await expect(h.answer(job.id, 'make it cheaper')).rejects.toThrow(/approve to raise the budget/);
    await h.answer(job.id, 'approve');
    expect((await h.jobs.read(job.id)).budgetRaises).toBe(1);
    const done = await h.run(job.id);
    expect(done.phase).toBe('done');
  });

  it('counts turns and the time agents ran', async () => {
    const t = await setup({});
    await home(t.home, { jobTurns: 2 });
    const parked = await t.h.run(t.job.id);
    expect(parked.park).toMatchObject({ kind: 'budget_exceeded', budget: { name: 'job_turns', limit: 2, spent: 2 } });
    const m = await setup({});
    await home(m.home, { jobMinutes: 0.0001 });
    await writeStub(m.home, m.job.id, { delayMs: 30 });
    expect((await m.h.run(m.job.id)).park).toMatchObject({ kind: 'budget_exceeded', budget: { name: 'job_minutes' } });
  });

  it('parks when one run reaches its own spending cap and resumes the same session on approval', async () => {
    const { h, job, runs } = await setup({ ...usage, behavior: { builder: { hitBudget: true } } });
    const parked = await h.run(job.id);
    expect(parked.park).toMatchObject({ kind: 'budget_exceeded', from: 'build', budget: { name: 'agent_cost', limit: 5 }, session: { agentId: 'builder' } });
    expect(parked.park?.reason).toContain('per-agent cost budget');
    await h.answer(job.id, 'approve');
    const done = await h.run(job.id);
    expect(done.phase).toBe('done');
    const [first, second] = buildRuns(runs) as [AgentRun, AgentRun];
    expect(first.maxBudgetUsd).toBe(5);
    expect(second.maxBudgetUsd).toBe(10);
    expect(second.session).toEqual({ id: first.session.id, resume: true });
    expect(second.continuation).toContain('raised the budget');
  });
});
