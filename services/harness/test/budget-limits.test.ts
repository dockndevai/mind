import type { Job, UserEvent } from '@openclaw-mind/contracts';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { openWatcher, planDailySummary, readBudgetReport } from '../src/index.js';
import { agent, fixture, harnessFor, job, writeStub } from './helpers.js';

const usage = { usage: { costUsd: 0.3, inputTokens: 100, outputTokens: 10 } };
const HOUR = 3_600_000;

/** A clock that moves when told to, starting at local noon so "today" holds whatever the timezone. */
function localClock(start = new Date(2026, 11, 2, 12, 0)) {
  let t = start.getTime();
  return { now: (): Date => new Date(t), advance: (hours: number): void => void (t += hours * HOUR) };
}

async function setup(budgets: Record<string, unknown>) {
  const fx = await fixture();
  const events: UserEvent[] = [];
  const c = localClock();
  await mkdir(fx.home, { recursive: true });
  await writeFile(join(fx.home, 'harness.json'), JSON.stringify({ budgets: { overEstimateMinUsd: 0, ...budgets } }));
  const h = harnessFor(fx.home, c.now, (e) => void events.push(e));
  const start = async (title: string, project = 'p'): Promise<Job> => {
    const j = await h.create({ repo: fx.repo, title, runner: 'stub', project, workMode: 'worktree' });
    await writeStub(fx.home, j.id, usage);
    return j;
  };
  const withEstimate = async (id: string, costUsd: number, basis: 'project' | 'defaults' = 'project'): Promise<void> => {
    const file = join(fx.home, 'state', 'jobs', id, 'job.json');
    const raw = JSON.parse(await readFile(file, 'utf8')) as Job;
    await writeFile(file, JSON.stringify({ ...raw, estimate: { costUsd, minutes: 30, tokens: 1000, basis } }));
  };
  return { ...fx, h, c, events, start, withEstimate };
}

describe('the over-estimate budget', () => {
  it('parks a job that has spent its estimate times the factor, saying what was spent and the estimate', async () => {
    const { h, start, withEstimate, events } = await setup({ overEstimateFactor: 1.5 });
    const j = await start('Add a thing');
    await withEstimate(j.id, 0.2);
    const parked = await h.run(j.id);
    expect(parked).toMatchObject({ phase: 'need_human', park: { kind: 'budget_exceeded', budget: { name: 'over_estimate', limit: 0.3 } } });
    expect(parked.park?.budget?.spent).toBeCloseTo(0.3);
    expect(parked.park?.reason).toBe('the job has spent $0.30, over its $0.30 cap (1.5x its $0.20 estimate)');
    expect(events.find((e) => e.type === 'parked')).toMatchObject({ kind: 'budget_exceeded', reason: expect.stringContaining('$0.20 estimate') });
  });

  it('carries on at the raised cap once the user approves, and not before', async () => {
    const { h, start, withEstimate } = await setup({ overEstimateFactor: 1.5 });
    const j = await start('Add a thing');
    await withEstimate(j.id, 0.2);
    await h.run(j.id);
    await expect(h.answer(j.id, 'cheaper please')).rejects.toThrow(/approve/);
    await h.answer(j.id, 'approve');
    const next = await h.run(j.id);
    expect(next.agents.length).toBeGreaterThan(1);
    if (next.phase === 'need_human') expect(next.park?.budget).toMatchObject({ name: 'over_estimate', limit: 0.6 });
    else expect(next.phase).toBe('done');
  });

  it('never checks a job whose estimate is from defaults, a job with none, or when the factor is 0', async () => {
    const defaults = await setup({ overEstimateFactor: 0.01 });
    const a = await defaults.start('No history');
    expect((await defaults.h.jobs.read(a.id)).estimate?.basis).toBe('defaults');
    expect((await defaults.h.run(a.id)).phase).toBe('done');

    const off = await setup({ overEstimateFactor: 0 });
    const b = await off.start('Factor off');
    await off.withEstimate(b.id, 0.01);
    expect((await off.h.run(b.id)).phase).toBe('done');
  });

  it('is stored on the job when it is created, from finished jobs', async () => {
    const { h, start } = await setup({});
    const first = await start('First');
    await h.run(first.id);
    const second = await start('Second');
    expect((await h.jobs.read(second.id)).estimate).toMatchObject({ basis: 'type', costUsd: expect.closeTo(1.2, 5) });
  });
});

describe('the daily cap', () => {
  it('parks every job once the day is spent, approving lifts only that job, and the next day starts clean', async () => {
    const { h, c, home, start, events } = await setup({ dailyCostUsd: 0.5 });
    const one = await start('First');
    const parked = await h.run(one.id);
    expect(parked.park).toMatchObject({ kind: 'budget_exceeded', budget: { name: 'daily_cost', limit: 0.5 } });
    expect(parked.park?.reason).toBe("today's spend across all jobs reached $0.60, at the $0.50 daily cap");
    expect(events.filter((e) => e.type === 'parked')).toHaveLength(1);

    // Another job is held too, before its first phase.
    const two = await start('Second', 'q');
    const held = await h.run(two.id);
    expect(held.park?.budget?.name).toBe('daily_cost');
    expect(held.agents).toHaveLength(0);

    // Approving the first lifts its own allowance to $1.00. The second still waits for its own approval.
    await h.answer(one.id, 'approve');
    const moved = await h.run(one.id);
    expect(moved.agents.length).toBeGreaterThan(parked.agents.length);
    expect((await h.jobs.read(two.id)).phase).toBe('need_human');

    // Tomorrow the sum starts again: a new job gets to run.
    c.advance(30);
    const three = await start('Third', 'r');
    const ran = await h.run(three.id);
    expect(ran.agents.length).toBeGreaterThan(0);
    expect((await readBudgetReport(home, c.now())).today.spentUsd).toBeCloseTo(ran.agents.reduce((n, a) => n + (a.costUsd ?? 0), 0));
  });
});

describe('the daily summary', () => {
  const spent = (id: string, hour: number, costUsd: number, over: Partial<Job> = {}): Job =>
    job({ id, title: `Title ${id}`, phase: 'build', agents: [agent({ id: 'builder', status: 'done', endedAt: new Date(2026, 11, 2, hour).toISOString(), costUsd })], ...over });
  const config = { dailySummaryHour: 21, dailyCostUsd: 30 };
  const jobs = [
    spent('a', 10, 4, { estimate: { costUsd: 6, minutes: 1, tokens: 1, basis: 'project' } }),
    spent('b', 11, 2, { phase: 'need_human', park: { from: 'build', kind: 'budget_exceeded', reason: 'over it', missing: [] } }),
    spent('old', 9, 5, { phase: 'done', agents: [agent({ id: 'builder', status: 'done', endedAt: new Date(2026, 11, 1, 12).toISOString(), costUsd: 5 })] }),
  ];

  it('says today, per job against its estimate, who waits on a budget, and the week', () => {
    // 2026-12-02 is a Wednesday, so the week began Monday the 30th of November.
    const plan = planDailySummary({ jobs, last: undefined, now: new Date(2026, 11, 2, 21, 5), config });
    expect(plan?.state).toEqual({ date: '2026-12-02' });
    expect(plan?.events).toEqual([
      {
        type: 'daily_summary', job: 'a', date: '2026-12-02', todayUsd: 6, capUsd: 30, weekUsd: 11, at: new Date(2026, 11, 2, 21, 5).toISOString(),
        jobs: [{ job: 'a', title: 'Title a', todayUsd: 4, totalUsd: 4, estimateUsd: 6 }, { job: 'b', title: 'Title b', todayUsd: 2, totalUsd: 2 }],
        parkedOnBudget: [{ job: 'b', title: 'Title b', reason: 'over it' }],
      },
    ]);
  });

  it('waits for the hour, goes once per date, is off with null, and stays silent on a quiet day', () => {
    expect(planDailySummary({ jobs, last: undefined, now: new Date(2026, 11, 2, 20, 59), config })).toBeUndefined();
    expect(planDailySummary({ jobs, last: { date: '2026-12-02' }, now: new Date(2026, 11, 2, 23, 0), config })).toBeUndefined();
    expect(planDailySummary({ jobs, last: { date: '2026-12-01' }, now: new Date(2026, 11, 2, 23, 0), config })?.events).toHaveLength(1);
    expect(planDailySummary({ jobs, last: undefined, now: new Date(2026, 11, 2, 22, 0), config: { ...config, dailySummaryHour: null } })).toBeUndefined();
    expect(planDailySummary({ jobs: [jobs[2] as Job], last: undefined, now: new Date(2026, 11, 2, 22, 0), config })).toEqual({ events: [], state: { date: '2026-12-02' } });
  });

  it('is sent once per local day by the watcher, whatever the number of sweeps', async () => {
    const fx = await fixture();
    const c = localClock(new Date(2026, 11, 2, 20, 30));
    const h = harnessFor(fx.home, c.now);
    for (const j of jobs.slice(0, 2)) await h.jobs.create(j);
    const w = openWatcher({ home: fx.home, harness: h, now: c.now, isAlive: () => true });
    const summaries = async (): Promise<number> => (await w.sweep()).events.filter((e) => e.type === 'daily_summary').length;
    expect(await summaries()).toBe(0);
    c.advance(1);
    expect(await summaries()).toBe(1);
    c.advance(0.5);
    expect(await summaries()).toBe(0);
    expect(JSON.parse(await readFile(join(fx.home, 'state', 'watcher', 'daily-summary.json'), 'utf8'))).toEqual({ date: '2026-12-02' });
    c.advance(24);
    expect(await summaries()).toBe(1);
  });
});
