import type { UserEvent } from '@openclaw-mind/contracts';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createStubRunner, isStopped, openHarness, openWatcher, readStop, resumeAll, stopAll, triggerReflection, type AgentRun, type AgentRunner } from '../src/index.js';
import { agent, clock, fixture, rolesDir, writeStub } from './helpers.js';

const SESSION = '22222222-2222-4222-8222-222222222222';

/** The stub, remembering every run it was asked to start. */
function capturing(): { runner: AgentRunner; runs: AgentRun[] } {
  const stub = createStubRunner();
  const runs: AgentRun[] = [];
  return { runs, runner: { id: 'stub', start: (run) => (runs.push(run), stub.start(run)) } };
}

async function setup(over: { isAlive?: (pid: number) => boolean; killGroup?: (pid: number, signal: NodeJS.Signals) => void } = {}) {
  const fx = await fixture();
  const c = clock();
  const cap = capturing();
  const events: UserEvent[] = [];
  const onEvent = (e: UserEvent): void => void events.push(e);
  const h = openHarness({ home: fx.home, rolesDir, now: c.now, runners: { stub: cap.runner, claude: cap.runner }, stopGraceMs: 60, ...over });
  const stall = async (): Promise<ReturnType<typeof h.create>> => {
    const job = await h.create({ repo: fx.repo, title: 'Add a thing', runner: 'stub', project: 'p' });
    await writeStub(fx.home, job.id, { behavior: { planner: { stall: true } } });
    return job;
  };
  const waitRunning = async (id: string): Promise<void> => {
    for (let i = 0; i < 200; i++) {
      if ((await h.jobs.read(id)).agents.some((a) => a.status === 'running')) return;
      await new Promise((r) => setTimeout(r, 25));
    }
    throw new Error('the agent never started');
  };
  return { ...fx, c, h, runs: cap.runs, events, onEvent, stall, waitRunning };
}

describe('mind stop all', () => {
  it('stops a live agent, parks the job `stopped` with its session kept, and loses nothing', async () => {
    const { h, home, stall, waitRunning, events, onEvent } = await setup();
    const job = await stall();
    const running = h.run(job.id);
    await waitRunning(job.id);
    const before = await h.jobs.read(job.id);
    const sessionId = before.agents[0]?.sessionId;

    const result = await stopAll({ home, harness: h, by: 'persona', reason: 'going to bed', onEvent });
    expect(result).toMatchObject({ alreadyStopped: false, halted: [{ job: job.id, phase: 'plan' }], queued: 0 });
    expect(await readStop(home)).toMatchObject({ by: 'persona', reason: 'going to bed' });

    const parked = await running;
    expect(parked).toMatchObject({ phase: 'need_human', park: { kind: 'stopped', from: 'plan', session: { agentId: 'planner', sessionId } } });
    expect(parked.agents[0]).toMatchObject({ id: 'planner', status: 'stopped', sessionId });
    expect(parked.phase).not.toBe('cancelled');
    // The worktree and branch are still there.
    expect((await stat(parked.agents[0]?.worktree as string)).isDirectory()).toBe(true);
    // One notice, not one per job.
    expect(events).toEqual([expect.objectContaining({ type: 'stopped', by: 'persona', reason: 'going to bed', halted: [{ job: job.id, title: 'Add a thing', phase: 'plan' }] })]);
  });

  it('signals the agent process group, then SIGKILLs one that ignores SIGTERM', async () => {
    const calls: [number, string][] = [];
    const stubborn = { value: true };
    const { h, home, stall } = await setup({ isAlive: (pid) => pid === 4242 && stubborn.value, killGroup: (pid, signal) => void calls.push([pid, signal]) });
    const job = await stall();
    await h.commit(job.id, { type: 'slot', granted: true });
    await mkdir(join(home, 'state', 'jobs', job.id, 'logs'), { recursive: true });
    await h.commit(job.id, { type: 'agent_started', agent: agent({ pid: 4242, sessionId: SESSION, startedAt: '2026-12-02T09:00:00.000Z' }) });
    const result = await stopAll({ home, harness: h, by: 'user-cli' });
    expect(result.halted).toHaveLength(1);
    expect(calls).toEqual([[4242, 'SIGTERM'], [4242, 'SIGKILL']]);
    expect(await h.jobs.read(job.id)).toMatchObject({ phase: 'need_human', park: { kind: 'stopped' } });

    // An agent that dies on SIGTERM is not killed again.
    calls.length = 0;
    stubborn.value = false;
    await resumeAll({ home, harness: h });
    await h.commit(job.id, { type: 'agent_started', agent: agent({ pid: 4242, sessionId: SESSION, startedAt: '2026-12-02T09:05:00.000Z' }) });
    await stopAll({ home, harness: h, by: 'user-cli' });
    expect(calls).toEqual([[4242, 'SIGTERM']]);
  });

  it('is idempotent: a second stop is a no-op report with no second notice', async () => {
    const { h, home, stall, waitRunning, events, onEvent } = await setup();
    const job = await stall();
    const running = h.run(job.id);
    await waitRunning(job.id);
    const first = await stopAll({ home, harness: h, by: 'user-cli', onEvent });
    await running;
    const second = await stopAll({ home, harness: h, by: 'persona', reason: 'again', onEvent });
    expect(second).toMatchObject({ alreadyStopped: true, halted: [] });
    expect(second.state).toEqual(first.state);
    expect(events.filter((e) => e.type === 'stopped')).toHaveLength(1);
  });

  it('starts nothing while stopped: no phase, no admission, no recovery, no approval resume, no reflection', async () => {
    const { h, home, repo, c, runs } = await setup();
    const alive = { value: true };
    const launched: string[] = [];
    const w = openWatcher({ home, harness: h, now: c.now, isAlive: () => alive.value, launch: (id) => void launched.push(id) });
    // A job whose agent has died, and a job nobody has started.
    const dying = await h.create({ repo, title: 'Dying', runner: 'stub', project: 'p' });
    await h.commit(dying.id, { type: 'agent_started', agent: agent({ pid: 4242, sessionId: SESSION, startedAt: c.now().toISOString() }) });
    await stopAll({ home, harness: h, by: 'user-cli' });
    alive.value = false;
    c.advance(30);
    const waiting = await h.create({ repo, title: 'Waiting', runner: 'stub', project: 'p', baseRef: 'HEAD' });
    expect(waiting.phase).toBe('queued');

    expect(await isStopped(home)).toBe(true);
    const swept = await w.sweep();
    expect(swept).toMatchObject({ stopped: true, recovered: [], lost: [], raised: [], promoted: [], launched: [] });
    expect(swept.text).toContain('MIND IS STOPPED');
    expect(launched).toEqual([]);
    expect((await h.jobs.read(waiting.id)).phase).toBe('queued');
    expect((await h.run(waiting.id)).phase).toBe('queued');
    expect(await h.recover(dying.id, { manual: true })).toMatchObject({ outcome: 'declined' });
    expect(await h.resumeApproved()).toEqual([]);
    expect(await triggerReflection(home, () => void launched.push('reflect'), c.now())).toBe(false);
    expect(runs).toEqual([]);
    // Answering a stopped job is refused with the way out.
    await expect(h.answer(dying.id, 'go')).rejects.toThrow(/mind resume/);
  });
});

describe('mind resume', () => {
  it('re-queues stopped jobs at the phase they left and resumes the same session', async () => {
    const { h, home, stall, waitRunning, runs, events, onEvent } = await setup();
    const job = await stall();
    const running = h.run(job.id);
    await waitRunning(job.id);
    const sessionId = (await h.jobs.read(job.id)).agents[0]?.sessionId;
    await stopAll({ home, harness: h, by: 'user-cli' });
    await running;
    // The stall was only for the first run.
    await writeStub(home, job.id, {});
    const launched: string[] = [];

    const result = await resumeAll({ home, harness: h, onEvent, launch: (id) => void launched.push(id) });
    expect(result).toEqual({ wasStopped: true, resumed: [{ job: job.id, title: 'Add a thing', phase: 'plan' }] });
    expect(await isStopped(home)).toBe(false);
    expect(launched).toEqual([job.id]);
    expect(await h.jobs.read(job.id)).toMatchObject({ phase: 'plan', resume: { agentId: 'planner', sessionId } });
    expect(events).toEqual([expect.objectContaining({ type: 'resumed', resumed: [expect.objectContaining({ job: job.id })] })]);

    const done = await h.run(job.id);
    expect(done.phase).toBe('done');
    expect(runs.filter((r) => r.agentId === 'planner').map((r) => r.session)).toEqual([expect.objectContaining({ resume: false }), { id: sessionId, resume: true }]);
    expect(runs.find((r) => r.session.resume)?.continuation).toContain('stopped on purpose');
  });

  it('is idempotent, and lets a job that waited in the queue start', async () => {
    const { h, home, repo, onEvent, events } = await setup();
    await stopAll({ home, harness: h, by: 'user-cli' });
    const queued = await h.create({ repo, title: 'Queued', runner: 'stub', project: 'p' });
    expect(queued.phase).toBe('queued');
    expect((await resumeAll({ home, harness: h, onEvent })).wasStopped).toBe(true);
    await h.promote('p');
    expect((await h.jobs.read(queued.id)).phase).toBe('plan');
    const again = await resumeAll({ home, harness: h, onEvent });
    expect(again).toEqual({ wasStopped: false, resumed: [] });
    expect(events.filter((e) => e.type === 'resumed')).toHaveLength(1);
    expect(await readFile(join(home, 'state', 'jobs', queued.id, 'notes.md'), 'utf8')).toContain('queued');
    await writeFile(join(home, 'state', 'stop.json'), '{ not json');
    expect(await isStopped(home)).toBe(true);
  });
});
