import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { RunRecord, ScheduleCommandName } from '@openclaw-mind/contracts';
import { openJobs } from '../src/store.js';
import { openSchedules, schedulePaths } from '../src/schedules.js';
import { resumeAll, stopAll } from '../src/stop.js';
import { openWatcher } from '../src/watcher.js';
import { agent, fixture, harnessFor, job } from './helpers.js';

/** Local times, so the tests mean the same thing in any time zone. */
const at = (d: number, h = 0, m = 0): Date => new Date(2026, 11, d, h, m);

async function setup() {
  const fx = await fixture();
  const clock = { t: at(2, 8, 0) };
  const now = (): Date => clock.t;
  const calls = { job: [] as string[], agent: [] as string[], command: [] as { name: ScheduleCommandName; args: string[] }[] };
  const launch = {
    job: (id: string): void => void calls.job.push(id),
    agent: (id: string, slot: string): void => void calls.agent.push(`${id}@${slot}`),
    command: (name: ScheduleCommandName, args: string[]): void => void calls.command.push({ name, args }),
  };
  const harness = harnessFor(fx.home, now);
  const open = () => openSchedules({ home: fx.home, harness, launch, now });
  const jobAction = { kind: 'job' as const, jobType: 'cleanup' as const, repo: fx.repo, brief: 'Tidy up the repository.' };
  const runs = async (): Promise<RunRecord[]> => (await readFile(schedulePaths(fx.home).runs, 'utf8').catch(() => '')).trim().split('\n').filter(Boolean).map((l) => JSON.parse(l) as RunRecord);
  return { ...fx, clock, calls, harness, open, s: open(), jobAction, runs };
}

describe('firing a due slot', () => {
  it('runs each slot once however often it is swept', async () => {
    const t = await setup();
    const added = await t.s.add({ title: 'Nightly tidy', cadence: 'daily 09:00', action: t.jobAction }, { owner: 'bruce', createdBy: 'bruce' });
    t.clock.t = at(2, 8, 59);
    expect((await t.s.sweep()).fired).toEqual([]);
    t.clock.t = at(2, 9, 1);
    const first = await t.s.sweep();
    expect(first.fired).toHaveLength(1);
    expect(first.fired[0]).toMatchObject({ scheduleId: added.id, slot: at(2, 9).toISOString(), outcome: 'started' });
    for (const minute of [2, 30, 59]) {
      t.clock.t = at(2, 9, minute);
      expect((await t.s.sweep()).fired).toEqual([]);
    }
    const jobs = (await t.harness.jobs.list()).jobs;
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({ orchestrator: 'bruce', type: 'cleanup', repo: t.repo });
    expect(jobs[0]?.title).toBe('Nightly tidy (2026-12-02 09:00)');
    expect(await readFile(join(t.home, 'state', 'jobs', jobs[0]!.id, 'brief.md'), 'utf8')).toContain('Tidy up the repository.');
    expect(t.calls.job).toEqual([jobs[0]!.id]);
    expect(await t.runs()).toHaveLength(1);
    const [stored] = await t.s.list();
    expect(stored).toMatchObject({ lastRunAt: at(2, 9, 1).toISOString(), lastOutcome: expect.stringContaining('started job') });
  });

  it('runs a slot once when sweeps arrive at the same moment, even from separate openings', async () => {
    const t = await setup();
    await t.s.add({ title: 'Check', cadence: 'daily 09:00', action: { kind: 'command', name: 'ops-check' } }, { owner: 'bruce', createdBy: 'bruce' });
    t.clock.t = at(2, 9, 5);
    const results = await Promise.all([t.s.sweep(), t.open().sweep(), t.open().sweep(), t.s.sweep(), t.open().sweep()]);
    expect(results.flatMap((r) => r.fired)).toHaveLength(1);
    expect(t.calls.command).toEqual([{ name: 'ops-check', args: ['ops', 'check'] }]);
    expect(await t.runs()).toHaveLength(1);
  });

  it('fires only the latest missed slot after downtime', async () => {
    const t = await setup();
    await t.s.add({ title: 'Scan', cadence: 'daily 09:00', action: { kind: 'command', name: 'machine-scan' } }, { owner: 'bruce', createdBy: 'bruce' });
    t.clock.t = at(6, 14, 0);
    const r = await t.s.sweep();
    expect(r.fired.map((x) => x.slot)).toEqual([at(6, 9).toISOString()]);
    expect(t.calls.command).toHaveLength(1);
    t.clock.t = at(6, 14, 30);
    expect((await t.s.sweep()).fired).toEqual([]);
    t.clock.t = at(7, 9, 0);
    expect((await t.s.sweep()).fired.map((x) => x.slot)).toEqual([at(7, 9).toISOString()]);
  });

  it('counts an interval from the last slot, and catches up to the latest', async () => {
    const t = await setup();
    await t.s.add({ title: 'Often', cadence: 'every 30m', action: { kind: 'command', name: 'ops-check' } }, { owner: 'bruce', createdBy: 'bruce' });
    t.clock.t = at(2, 10, 20);
    expect((await t.s.sweep()).fired.map((x) => x.slot)).toEqual([at(2, 10, 0).toISOString()]);
    t.clock.t = at(2, 10, 29);
    expect((await t.s.sweep()).fired).toEqual([]);
    t.clock.t = at(2, 10, 31);
    expect((await t.s.sweep()).fired.map((x) => x.slot)).toEqual([at(2, 10, 30).toISOString()]);
  });

  it('does not run a paused schedule, nor the slots that passed while it was paused', async () => {
    const t = await setup();
    const { id } = await t.s.add({ title: 'Scan', cadence: 'daily 09:00', action: { kind: 'command', name: 'machine-scan' } }, { owner: 'bruce', createdBy: 'bruce' });
    await t.s.update(id, { enabled: false });
    t.clock.t = at(4, 10, 0);
    expect((await t.s.sweep()).fired).toEqual([]);
    expect((await t.s.list())[0]).not.toHaveProperty('nextRunAt');
    await t.s.update(id, { enabled: true });
    expect((await t.s.sweep()).fired).toEqual([]);
    expect(t.calls.command).toEqual([]);
    t.clock.t = at(5, 9, 1);
    expect((await t.s.sweep()).fired.map((x) => x.slot)).toEqual([at(5, 9).toISOString()]);
  });

  it('keeps a manual run apart from the schedule\'s own clock', async () => {
    const t = await setup();
    const { id } = await t.s.add({ title: 'Scan', cadence: 'daily 09:00', action: { kind: 'command', name: 'machine-scan' } }, { owner: 'bruce', createdBy: 'bruce' });
    t.clock.t = at(3, 9, 5);
    const manual = await t.s.runNow(id);
    expect(manual).toMatchObject({ outcome: 'started', manual: true });
    expect((await t.s.sweep()).fired.map((x) => x.slot)).toEqual([at(3, 9).toISOString()]);
    expect(t.calls.command).toHaveLength(2);
  });

  it('shows the next run as a future slot', async () => {
    const t = await setup();
    await t.s.add({ title: 'Weekly', cadence: 'weekly mon 09:00', action: { kind: 'command', name: 'reflect' } }, { owner: 'bruce', createdBy: 'bruce' });
    // 2026-12-02 is a Wednesday.
    expect((await t.s.list())[0]?.nextRunAt).toBe(at(7, 9).toISOString());
  });
});

describe('a job action', () => {
  it('is skipped while the previous job from the schedule is still active, and runs again once it ends', async () => {
    const t = await setup();
    await t.s.add({ title: 'Nightly tidy', cadence: 'daily 09:00', action: t.jobAction }, { owner: 'bruce', createdBy: 'bruce' });
    t.clock.t = at(2, 9, 1);
    const [first] = (await t.s.sweep()).fired;
    expect(first?.outcome).toBe('started');
    t.clock.t = at(3, 9, 1);
    const [second] = (await t.s.sweep()).fired;
    expect(second).toMatchObject({ outcome: 'skipped', detail: expect.stringContaining('skipped: previous still running') });
    expect(second?.jobId).toBeUndefined();
    expect((await t.harness.jobs.list()).jobs).toHaveLength(1);
    expect((await t.s.list())[0]?.lastOutcome).toContain('skipped: previous still running');

    await t.harness.cancel(first!.jobId!);
    t.clock.t = at(4, 9, 1);
    const [third] = (await t.s.sweep()).fired;
    expect(third).toMatchObject({ outcome: 'started', jobId: expect.any(String) });
    expect((await t.harness.jobs.list()).jobs).toHaveLength(2);
  });

  it('is recorded as failed, and the owner told, when the job cannot be created', async () => {
    const t = await setup();
    await t.s.add({ title: 'Broken', cadence: 'daily 09:00', action: { kind: 'job', jobType: 'feature', repo: join(t.root, 'missing'), brief: 'x' } }, { owner: 'bruce', createdBy: 'bruce' });
    t.clock.t = at(2, 9, 1);
    const r = await t.s.sweep();
    expect(r.fired[0]).toMatchObject({ outcome: 'failed', detail: expect.stringContaining('is not a directory') });
    expect(r.events).toEqual([expect.objectContaining({ type: 'schedule_notice', owner: 'bruce', news: 'failed' })]);
  });

  it('is skipped when its estimate is over the per-run limit', async () => {
    const t = await setup();
    await t.s.add({ title: 'Costly', cadence: 'daily 09:00', action: t.jobAction, maxCostUsdPerRun: 0.01 }, { owner: 'bruce', createdBy: 'bruce' });
    t.clock.t = at(2, 9, 1);
    const r = await t.s.sweep();
    expect(r.fired[0]).toMatchObject({ outcome: 'skipped', detail: expect.stringContaining('limit for one run') });
    expect((await t.harness.jobs.list()).jobs).toEqual([]);
  });
});

describe('the daily cost cap', () => {
  it('skips job and agent runs, still runs commands, and tells the owner once for the day', async () => {
    const t = await setup();
    await mkdir(t.home, { recursive: true });
    await writeFile(join(t.home, 'harness.json'), JSON.stringify({ budgets: { dailyCostUsd: 5 } }));
    await openJobs(t.home).create(job({ id: 'spent', phase: 'done', updatedAt: at(2, 7).toISOString(), agents: [agent({ id: 'builder', status: 'done', costUsd: 6, endedAt: at(2, 7).toISOString() })] }));
    const mine = { owner: 'bruce', createdBy: 'bruce' };
    await t.s.add({ title: 'Tidy', cadence: 'daily 09:00', action: t.jobAction }, mine);
    await t.s.add({ title: 'Check-in', cadence: 'daily 09:00', action: { kind: 'agent', agentId: 'sam', prompt: 'Report.' } }, mine);
    await t.s.add({ title: 'Scan', cadence: 'daily 09:00', action: { kind: 'command', name: 'machine-scan' } }, mine);
    t.clock.t = at(2, 9, 1);
    const r = await t.s.sweep();
    expect(r.fired.map((x) => x.outcome).sort()).toEqual(['skipped', 'skipped', 'started']);
    expect(r.fired.filter((x) => x.outcome === 'skipped').every((x) => x.detail.includes('daily cost cap'))).toBe(true);
    expect(t.calls.agent).toEqual([]);
    expect(t.calls.job).toEqual([]);
    expect(t.calls.command).toHaveLength(1);
    expect((await t.harness.jobs.list()).jobs.map((j) => j.id)).toEqual(['spent']);
    expect(r.events).toHaveLength(1);
    expect(r.events[0]).toMatchObject({ type: 'schedule_notice', owner: 'bruce', key: 'cap:2026-12-02:bruce', news: 'capped' });

    // The next day starts a fresh budget.
    t.clock.t = at(3, 9, 1);
    const next = await t.s.sweep();
    expect(next.fired.every((x) => x.outcome === 'started')).toBe(true);
  });
});

describe('an agent or command action', () => {
  it('starts the agent turn detached with its slot, and the command with its fixed arguments', async () => {
    const t = await setup();
    const { id } = await t.s.add({ title: 'Check-in', cadence: 'daily 09:00', action: { kind: 'agent', agentId: 'sam', prompt: 'Report.' } }, { owner: 'bruce', createdBy: 'bruce' });
    await t.s.add({ title: 'Triage', cadence: 'daily 09:00', action: { kind: 'command', name: 'triage', repo: t.repo } }, { owner: 'bruce', createdBy: 'bruce' });
    t.clock.t = at(2, 9, 1);
    await t.s.sweep();
    expect(t.calls.agent).toEqual([`${id}@${at(2, 9).toISOString()}`]);
    expect(t.calls.command).toEqual([{ name: 'triage', args: ['triage', 'run', '--repo', t.repo] }]);
  });

  it('is recorded as failed when the launch throws', async () => {
    const t = await setup();
    const s = openSchedules({ home: t.home, harness: t.harness, now: () => t.clock.t, launch: { agent: () => { throw new Error('spawn failed'); }, command: () => undefined } });
    await s.add({ title: 'Check-in', cadence: 'daily 09:00', action: { kind: 'agent', agentId: 'sam', prompt: 'Report.' } }, { owner: 'bruce', createdBy: 'bruce' });
    t.clock.t = at(2, 9, 1);
    expect((await s.sweep()).fired[0]).toMatchObject({ outcome: 'failed', detail: 'spawn failed' });
  });
});

describe('the watcher sweep', () => {
  it('fires due schedules, launches the job a schedule created, and never fires a slot twice', async () => {
    const t = await setup();
    await t.s.add({ title: 'Nightly tidy', cadence: 'daily 09:00', action: t.jobAction }, { owner: 'bruce', createdBy: 'bruce' });
    await t.s.add({ title: 'Scan', cadence: 'daily 09:00', action: { kind: 'command', name: 'machine-scan' } }, { owner: 'bruce', createdBy: 'bruce' });
    const launched: string[] = [];
    const watcher = openWatcher({ home: t.home, harness: t.harness, now: () => t.clock.t, isAlive: () => true, launch: (id) => void launched.push(id), schedules: { agent: () => undefined, command: (name, args) => void t.calls.command.push({ name, args }) } });
    t.clock.t = at(2, 9, 1);
    const first = await watcher.sweep();
    expect(first.scheduled.map((r) => r.outcome)).toEqual(['started', 'started']);
    expect(first.launched).toHaveLength(1);
    expect(launched).toEqual(first.launched);
    expect(first.text).toContain('Scheduled runs:');
    t.clock.t = at(2, 9, 2);
    expect((await watcher.sweep()).scheduled).toEqual([]);
    expect(t.calls.command).toHaveLength(1);
  });

  it('waits while the Mac is only half awake, then fires the latest slot once', async () => {
    const t = await setup();
    await t.s.add({ title: 'Scan', cadence: 'every 30m 08:45-21:45', action: { kind: 'command', name: 'machine-scan' } }, { owner: 'bruce', createdBy: 'bruce' });
    let awake = false;
    const watcher = openWatcher({ home: t.home, harness: t.harness, now: () => t.clock.t, isAlive: () => true, awake: async () => awake, schedules: { agent: () => undefined, command: (name, args) => void t.calls.command.push({ name, args }) } });
    t.clock.t = at(2, 9, 20);
    expect((await watcher.sweep()).scheduled).toEqual([]);
    expect(await t.runs()).toEqual([]);
    awake = true;
    t.clock.t = at(2, 11, 20);
    expect((await watcher.sweep()).scheduled.map((r) => r.slot)).toEqual([at(2, 11, 15).toISOString()]);
  });

  it('leaves schedules alone when it is given no way to start them', async () => {
    const t = await setup();
    await t.s.add({ title: 'Scan', cadence: 'daily 09:00', action: { kind: 'command', name: 'machine-scan' } }, { owner: 'bruce', createdBy: 'bruce' });
    t.clock.t = at(2, 9, 1);
    const report = await openWatcher({ home: t.home, harness: t.harness, now: () => t.clock.t, isAlive: () => true }).sweep();
    expect(report.scheduled).toEqual([]);
    expect(await t.runs()).toEqual([]);
  });
});

describe('editing schedules', () => {
  it('validates input at the boundary', async () => {
    const t = await setup();
    const who = { owner: 'bruce', createdBy: 'bruce' };
    await expect(t.s.add({ title: 'x', cadence: 'every 5m', action: { kind: 'command', name: 'reflect' } }, who)).rejects.toThrow(/more often than every 15 minutes/);
    await expect(t.s.add({ title: 'x', cadence: 'daily 09:00', action: { kind: 'command', name: 'sh -c ls' } }, who)).rejects.toThrow(/Invalid schedule/);
    await expect(t.s.update('nope', { enabled: false })).rejects.toThrow(/There is no schedule nope/);
    const { id } = await t.s.add({ title: 'x', cadence: 'daily 09:00', action: { kind: 'command', name: 'reflect' } }, who);
    await expect(t.s.update(id, {})).rejects.toThrow(/give something to change/);
    expect((await t.s.update(id, { cadence: 'weekly fri 17:00', maxCostUsdPerRun: 2 })).cadence).toBe('weekly fri 17:00');
    expect((await t.s.update(id, { maxCostUsdPerRun: null })).maxCostUsdPerRun).toBeUndefined();
    expect((await t.s.remove(id)).id).toBe(id);
    expect(await t.s.list()).toEqual([]);
  });
});

describe('the kill switch', () => {
  it('holds every schedule while MIND is stopped, refuses a manual run, and fires only the latest missed slot after resume', async () => {
    const t = await setup();
    const added = await t.s.add({ title: 'Check', cadence: 'every 30m', action: { kind: 'command', name: 'ops-check' } }, { owner: 'bruce', createdBy: 'bruce' });
    await stopAll({ home: t.home, harness: t.harness, by: 'user-cli', now: () => t.clock.t });
    for (const h of [9, 10, 11]) {
      t.clock.t = at(2, h, 1);
      expect((await t.s.sweep()).fired).toEqual([]);
    }
    await expect(t.s.runNow(added.id)).rejects.toThrow(/stopped/);
    expect(t.calls.command).toEqual([]);
    await resumeAll({ home: t.home, harness: t.harness });
    expect((await t.s.sweep()).fired).toHaveLength(1);
    expect(t.calls.command).toHaveLength(1);
  });
});
