import type { UserEvent } from '@openclaw-mind/contracts';
import { mkdir, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createStubRunner, holdAwake, openHarness, openWatcher, type AgentRun, type AgentRunner } from '../src/index.js';
import { agent, clock, fixture, rolesDir } from './helpers.js';

const SESSION = '11111111-1111-4111-8111-111111111111';
const INIT_LINE = `${JSON.stringify({ type: 'system', subtype: 'init', model: 'claude-opus-5-5', session_id: SESSION })}\n`;

/** The stub, remembering every run it was asked to start. */
function capturing(): { runner: AgentRunner; runs: AgentRun[] } {
  const stub = createStubRunner();
  const runs: AgentRun[] = [];
  return { runs, runner: { id: 'stub', start: (run) => (runs.push(run), stub.start(run)) } };
}

/** A job whose planner started and then lost its process, as when the Mac restarts. */
async function setup(config: Record<string, unknown> = {}, over: { initLog?: boolean; uptimeSeconds?: number } = {}) {
  const fx = await fixture();
  await mkdir(fx.home, { recursive: true });
  await writeFile(join(fx.home, 'harness.json'), JSON.stringify({ recovery: config }));
  const c = clock();
  const cap = capturing();
  const alive = { value: true };
  const events: UserEvent[] = [];
  // The test process is alive whatever the test says about the agent.
  const isAlive = (pid: number): boolean => pid === process.pid || alive.value;
  const h = openHarness({ home: fx.home, rolesDir, now: c.now, runners: { stub: cap.runner, claude: cap.runner }, isAlive, ...(over.uptimeSeconds === undefined ? {} : { uptimeSeconds: () => over.uptimeSeconds as number }) });
  const launched: string[] = [];
  const w = openWatcher({ home: fx.home, harness: h, now: c.now, isAlive, launch: (id) => void launched.push(id), ...(over.uptimeSeconds === undefined ? {} : { uptimeSeconds: () => over.uptimeSeconds as number }) });
  const job = await h.create({ repo: fx.repo, title: 'Add a thing', runner: 'stub' });
  const start = async (): Promise<void> => {
    await h.commit(job.id, { type: 'agent_started', agent: agent({ pid: 4242, sessionId: SESSION, startedAt: c.now().toISOString() }) });
    if (over.initLog !== false) {
      await mkdir(join(fx.home, 'state', 'jobs', job.id, 'logs'), { recursive: true });
      const log = join(fx.home, 'state', 'jobs', job.id, 'logs', 'planner.log');
      await writeFile(log, INIT_LINE);
      // The log was last written when the agent started, by the test's clock.
      await utimes(log, c.now(), c.now());
    }
  };
  await start();
  return { ...fx, c, h, w, job, alive, launched, runs: cap.runs, events, start };
}

describe('a job whose agent died while the Mac slept or restarted', () => {
  it('is resumed once, in the same Claude session, with one notice and no dead-agent alert', async () => {
    const { h, w, c, job, alive, launched, runs } = await setup();
    alive.value = false;
    c.advance(3);
    const swept = await w.sweep();
    expect(swept.recovered).toEqual([`${job.id}/planner`]);
    expect(swept.lost).toEqual([]);
    expect(swept.raised).toEqual([]);
    expect(launched).toEqual([job.id]);
    expect(swept.events).toEqual([expect.objectContaining({ type: 'recovered', job: job.id, agent: 'planner', phase: 'plan', attempt: 1, max: 2 })]);
    const after = await h.jobs.read(job.id);
    expect(after).toMatchObject({ phase: 'plan', resume: { agentId: 'planner', sessionId: SESSION }, recoveries: [{ agentId: 'planner', phase: 'plan' }] });
    expect(after.agents[0]?.status).toBe('lost');

    // A later sweep finds nothing more to recover, and the notice is the same one.
    c.advance(5);
    const again = await w.sweep();
    expect(again.recovered).toEqual([]);
    expect((await h.jobs.read(job.id)).recoveries).toHaveLength(1);
    expect(again.events.filter((e) => e.type === 'recovered')).toEqual(swept.events);

    // The runner the watcher starts picks the session up where it stopped.
    await h.run(job.id);
    expect(runs[0]?.session).toEqual({ id: SESSION, resume: true });
    expect(runs[0]?.continuation).toContain('slept or restarted');
  });

  it('is found after a restart even when a new process now holds the old pid', async () => {
    // The agent started two hours ago, and the machine booted ten minutes ago.
    const { w, c, job, launched } = await setup({}, { uptimeSeconds: 10 * 60 });
    c.advance(120);
    const swept = await w.sweep();
    expect(swept.recovered).toEqual([`${job.id}/planner`]);
    expect(launched).toEqual([job.id]);
  });

  it('starts the agent over, not resumed, when its session never began', async () => {
    const { h, w, c, job, alive, runs } = await setup({}, { initLog: false });
    alive.value = false;
    c.advance(3);
    expect((await w.sweep()).recovered).toEqual([`${job.id}/planner`]);
    const after = await h.jobs.read(job.id);
    expect(after.resume).toBeUndefined();
    expect(after.recoveries).toHaveLength(1);
    await h.run(job.id);
    expect(runs[0]?.session.resume).toBe(false);
  });

  it('parks after the limit, says why, and the reply carries on in the same session', async () => {
    const { h, w, c, job, alive, start, launched } = await setup({ maxAutoResumes: 1 });
    alive.value = false;
    c.advance(3);
    expect((await w.sweep()).recovered).toHaveLength(1);
    // It runs again, and dies again.
    await start();
    c.advance(3);
    launched.length = 0;
    const swept = await w.sweep();
    expect(swept.recovered).toEqual([]);
    expect(swept.lost).toEqual([`${job.id}/planner`]);
    expect(launched).toEqual([]);
    expect(swept.raised.map((a) => a.kind)).toEqual(['dead_agent:planner']);
    const parked = await h.jobs.read(job.id);
    expect(parked).toMatchObject({ phase: 'need_human', park: { kind: 'agent_failed', lost: true, session: { sessionId: SESSION } } });
    expect(parked.park?.reason).toContain('already resumed this job 1 time');
    expect(parked.park?.reason).toContain('Reply');
    expect(parked.recoveries).toHaveLength(1);

    const answered = await h.answer(job.id, 'go');
    expect(answered).toMatchObject({ phase: 'plan', resume: { agentId: 'planner', sessionId: SESSION } });
  });

  it('never parks or recovers twice for the same loss, however many sweeps or callers', async () => {
    const { h, w, c, job, alive } = await setup();
    alive.value = false;
    c.advance(3);
    const [a, b] = await Promise.all([h.recover(job.id, { agentIds: ['planner'] }), h.recover(job.id, { agentIds: ['planner'] })]);
    expect([a.outcome, b.outcome].sort()).toEqual(['declined', 'resumed']);
    await w.sweep();
    await w.sweep();
    const after = await h.jobs.read(job.id);
    expect(after.recoveries).toHaveLength(1);
    expect(after.phase).toBe('plan');
  });

  it('starts no second runner while one holds the job', async () => {
    const { h, w, c, job, alive, launched, home } = await setup();
    alive.value = false;
    c.advance(3);
    // A live process holds the lease, as `mind job run` does.
    await writeFile(join(home, 'state', 'jobs', job.id, 'run.lock'), `${process.pid}\n`);
    expect(await h.recover(job.id, { agentIds: ['planner'] })).toMatchObject({ outcome: 'declined', why: expect.stringContaining(String(process.pid)) });
    const swept = await w.sweep();
    expect(swept.launched).toEqual([]);
    expect(launched).toEqual([]);
  });

  it('leaves a job alone when automatic resume is off, and marks the agent lost as before', async () => {
    const { h, w, c, job, alive } = await setup({ autoResume: false });
    alive.value = false;
    c.advance(3);
    const swept = await w.sweep();
    expect(swept.recovered).toEqual([]);
    expect(swept.lost).toEqual([`${job.id}/planner`]);
    expect((await h.jobs.read(job.id)).recoveries).toBeUndefined();
  });

  it('leaves cancelled, parked and finished jobs untouched', async () => {
    const { h, c, job, alive, repo, home } = await setup();
    alive.value = false;
    c.advance(3);
    await mkdir(join(home, 'projects', 'repo'), { recursive: true });
    await writeFile(join(home, 'projects', 'repo', 'project.json'), JSON.stringify({ maxActiveJobs: 5 }));
    const parked = await h.create({ repo, title: 'Parked', runner: 'stub', workMode: 'worktree' });
    await h.commit(parked.id, { type: 'outputs_missing', missing: ['plan.md: Goal'] });
    const cancelled = await h.create({ repo, title: 'Cancelled', runner: 'stub', workMode: 'worktree' });
    await h.cancel(cancelled.id);
    await h.cancel(job.id);
    for (const id of [job.id, parked.id, cancelled.id]) {
      const before = await h.jobs.read(id);
      expect(await h.recover(id, { manual: true })).toMatchObject({ outcome: 'declined' });
      expect(await h.jobs.read(id)).toEqual(before);
    }
  });

  it('is resumed by hand past the limit, and says when nothing was running at all', async () => {
    const { h, c, job, alive, start } = await setup({ maxAutoResumes: 0 });
    alive.value = false;
    c.advance(3);
    expect(await h.recover(job.id, { agentIds: ['planner'] })).toMatchObject({ outcome: 'exhausted' });
    expect(await h.recover(job.id, { manual: true })).toMatchObject({ outcome: 'resumed', attempt: 1, resumable: true });
    expect(await h.recover(job.id, { manual: true })).toEqual({ outcome: 'idle' });
    await start();
    alive.value = true;
    expect(await h.recover(job.id, { manual: true })).toMatchObject({ outcome: 'declined', why: expect.stringContaining('planner still runs') });
  });
});

describe('keeping the Mac awake', () => {
  const fake = () => {
    const calls: { command: string; args: string[]; options: unknown }[] = [];
    let unrefs = 0;
    const spawn = (command: string, args: string[], options: { detached: true; stdio: 'ignore' }) => {
      calls.push({ command, args, options });
      return { unref: (): void => void unrefs++, on: (): void => undefined };
    };
    return { calls, spawn, unrefs: () => unrefs };
  };

  it('holds caffeinate for the given pid on macOS, detached and idle-only', () => {
    const f = fake();
    expect(holdAwake(4321, { platform: 'darwin', spawn: f.spawn })).toBe(true);
    expect(f.calls).toEqual([{ command: 'caffeinate', args: ['-i', '-w', '4321'], options: { detached: true, stdio: 'ignore' } }]);
    expect(f.unrefs()).toBe(1);
  });

  it('does nothing on other platforms', () => {
    const f = fake();
    for (const platform of ['linux', 'win32'] as const) expect(holdAwake(1, { platform, spawn: f.spawn })).toBe(false);
    expect(f.calls).toEqual([]);
  });

  it('is asked for by a running claude job with its own pid, unless keepAwake is off', async () => {
    for (const [config, expected] of [[{}, [process.pid]], [{ keepAwake: false }, []]] as const) {
      const fx = await fixture();
      await mkdir(fx.home, { recursive: true });
      await writeFile(join(fx.home, 'harness.json'), JSON.stringify({ recovery: config }));
      const pids: number[] = [];
      const h = openHarness({ home: fx.home, rolesDir, runners: { stub: createStubRunner(), claude: createStubRunner() }, keepAwake: (pid) => void pids.push(pid) });
      const job = await h.create({ repo: fx.repo, title: 'Awake', runner: 'claude' });
      await h.run(job.id);
      expect(pids).toEqual(expected);
    }
  });

  it('is not asked for by a stub job', async () => {
    const fx = await fixture();
    const pids: number[] = [];
    const h = openHarness({ home: fx.home, rolesDir, runners: { stub: createStubRunner(), claude: createStubRunner() }, keepAwake: (pid) => void pids.push(pid) });
    await h.run((await h.create({ repo: fx.repo, title: 'Stub', runner: 'stub' })).id);
    expect(pids).toEqual([]);
  });
});
