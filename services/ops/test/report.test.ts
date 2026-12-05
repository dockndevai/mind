import { createDispatcher, createFakeNotifier, formatForUser } from '@openclaw-mind/notify';
import type { UserEvent } from '@openclaw-mind/contracts';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildReport, lastScheduleOutcomes, newTriageItems, opsTick, planMorningReport, readHealth, runChecks, type Delivery } from '../src/index.js';
import { addJob, agent, fakeProbes, fixture, job } from './fake.js';

const day = (d: number, h: number, m = 0): Date => new Date(2026, 11, d, h, m);
const iso = (d: Date): string => d.toISOString();
const put = async (file: string, text: string): Promise<void> => {
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, text);
};

describe('the morning report plan', () => {
  it('is due once per local date at or after the report hour, and again the next day', async () => {
    const f = await fixture();
    expect(await planMorningReport(f.home, day(5, 7, 59), 8)).toBeUndefined();
    const plan = await planMorningReport(f.home, day(5, 8, 5), 8);
    expect(plan?.event).toMatchObject({ type: 'ops_report', date: '2026-12-05' });
    await plan?.commit();
    expect(await planMorningReport(f.home, day(5, 9), 8)).toBeUndefined();
    expect(await planMorningReport(f.home, day(5, 23), 8)).toBeUndefined();
    expect((await planMorningReport(f.home, day(6, 8, 1), 8))?.event).toMatchObject({ date: '2026-12-06' });
  });

  it('is off when reportHour is null, and stays due until it is committed', async () => {
    const f = await fixture();
    expect(await planMorningReport(f.home, day(5, 12), null)).toBeUndefined();
    expect(await planMorningReport(f.home, day(5, 12), 8)).toBeDefined();
    expect(await planMorningReport(f.home, day(5, 12), 8)).toBeDefined();
  });
});

describe('the morning report through the watcher turn', () => {
  const setup = async () => {
    const f = await fixture();
    const notifier = createFakeNotifier();
    const results: Delivery[] = [];
    const tick = (now: Date, failFirst = false) => {
      const dispatcher = createDispatcher({ home: f.home, notifier: failFirst ? createFakeNotifier({ failures: 99 }) : notifier, now: () => now });
      return opsTick(f.ctx({ now }), async (e: UserEvent) => {
        const r = (await dispatcher.notify(e)).delivery;
        results.push(r);
        return r;
      });
    };
    return { f, notifier, tick, results };
  };
  const reports = (sent: string[]): string[] => sent.filter((t) => /^(⚠️ )?(Morning:|All quiet overnight:)/.test(t));

  it('sends once a day however many sweeps run, with every optional source missing', async () => {
    const { notifier, tick } = await setup();
    await tick(day(5, 8, 1));
    await tick(day(5, 8, 2));
    await tick(day(5, 14));
    expect(reports(notifier.sent)).toHaveLength(1);
    await tick(day(6, 8, 30));
    expect(reports(notifier.sent)).toHaveLength(2);
  });

  it('is not sent before the hour', async () => {
    const { notifier, tick } = await setup();
    await tick(day(5, 7, 30));
    expect(reports(notifier.sent)).toEqual([]);
  });

  it('is tried again on the next sweep when the send failed, and not lost', async () => {
    const { notifier, tick } = await setup();
    await tick(day(5, 8, 1), true);
    expect(reports(notifier.sent)).toEqual([]);
    await tick(day(5, 8, 2));
    expect(reports(notifier.sent)).toHaveLength(1);
  });

  it('is committed without sending when nobody can be told', async () => {
    const f = await fixture();
    const first = await opsTick(f.ctx({ now: day(5, 9) }));
    expect(first.reported).toBe(false);
    expect(await planMorningReport(f.home, day(5, 10), 8)).toBeUndefined();
  });
});

describe('what the report says', () => {
  it('lists only what is not ok in the health section, with how to fix it', async () => {
    const f = await fixture();
    await runChecks(f.ctx({ now: day(5, 8), probes: fakeProbes({ gatewayRunning: async () => false }) }));
    const report = await buildReport(f.home, day(5, 8, 5), await readHealth(f.home));
    expect(report.health?.problems).toEqual([expect.objectContaining({ title: 'OpenClaw Gateway', status: 'fail', fix: 'openclaw gateway start' })]);
    expect(formatForUser(report)).toContain('Fix: openclaw gateway start');
  });

  it('says everything passes, and says so when no check has run', async () => {
    const f = await fixture();
    expect(formatForUser(await buildReport(f.home, day(5, 8), undefined))).toContain('No health check has run yet');
    await runChecks(f.ctx({ now: day(5, 8) }));
    expect(formatForUser(await buildReport(f.home, day(5, 8), await readHealth(f.home)))).toMatch(/^All quiet overnight: (\d+)\/\1 checks green, \$0 spent\.$/);
  });

  it('counts yesterday\'s jobs, and spend yesterday and over the week before', async () => {
    const f = await fixture();
    const yesterday = (h: number): string => iso(day(4, h));
    await addJob(f.home, job('shipped', { phase: 'done', title: 'Add login', history: [{ at: yesterday(15), from: 'review', to: 'done', event: 'review_passed' }], agents: [agent({ id: 'builder', endedAt: yesterday(14), costUsd: 4 })] }));
    await addJob(f.home, job('broke', { phase: 'need_human', title: 'Fix cart', park: { from: 'build', kind: 'agent_failed', reason: 'it crashed', missing: [] }, history: [{ at: yesterday(16), from: 'build', to: 'need_human', event: 'agent_failed' }], agents: [agent({ id: 'builder', endedAt: yesterday(13), costUsd: 1.5 })] }));
    await addJob(f.home, job('earlier', { phase: 'done', history: [{ at: iso(day(1, 10)), from: 'review', to: 'done', event: 'review_passed' }], agents: [agent({ id: 'builder', endedAt: iso(day(1, 9)), costUsd: 2 })] }));
    await addJob(f.home, job('today', { agents: [agent({ id: 'builder', endedAt: iso(day(5, 7)), costUsd: 9 })] }));
    const report = await buildReport(f.home, day(5, 8, 5), undefined);
    expect(report.jobs).toEqual({ done: [{ job: 'shipped', title: 'Add login' }], cancelled: 0, failed: [{ job: 'broke', title: 'Fix cart', reason: 'it crashed' }] });
    expect(report.spend).toEqual({ yesterdayUsd: 5.5, capUsd: 30, weekUsd: 7.5 });
    const text = formatForUser(report);
    expect(text).toContain('$5.50 spent ($7.50 this week)');
    expect(text).toContain('Yesterday: 1 done ("Add login") and 1 failed.');
    expect(text).toContain('- "Fix cart": it crashed');
    expect(text).not.toContain('cancelled');
  });

  it('includes lessons added overnight from the reflections', async () => {
    const f = await fixture();
    await put(join(f.home, 'state', 'learning', 'reflections.jsonl'), `${JSON.stringify({ ts: iso(day(5, 3)), date: '2026-12-05', window: { since: iso(day(4, 3)), until: iso(day(5, 3)), days: 1 }, counts: { routes: 1, jobs: 1, decisions: 0 }, lessons: { kept: 2, updated: 1, added: 3, retired: 0, total: 6 }, proposals: 0, costUsd: 0.2, model: 'm', outcome: 'ok', orchestrators: ['banner'] })}\n`);
    const report = await buildReport(f.home, day(5, 8), undefined);
    expect(report.learned).toEqual({ added: 3, updated: 1, retired: 0 });
    expect(formatForUser(report)).toContain('Learned overnight: 3 new lessons and 1 updated.');
  });

  it('leaves out the sections whose state files do not exist, and builds without them', async () => {
    const f = await fixture();
    const report = await buildReport(f.home, day(5, 8), undefined);
    expect(report).toMatchObject({ waiting: { jobs: [], approvals: [], triage: [] }, schedules: [] });
    expect(report.learned).toBeUndefined();
    expect(formatForUser(report).split('\n')).toHaveLength(2);
  });

  it('reads triage items and schedule outcomes from the other branches\' files when they exist, in either shape', async () => {
    const f = await fixture();
    await put(join(f.home, 'state', 'triage', 'queue.json'), JSON.stringify({ items: [{ id: 't1', title: 'Invoice from ACME', status: 'new' }, { id: 't2', title: 'Old', status: 'done' }] }));
    await put(join(f.home, 'state', 'schedules', 'runs.jsonl'), `${JSON.stringify({ name: 'weekly-digest', outcome: 'ok', finishedAt: '2026-12-05T06:00:00.000Z' })}\nnot json\n${JSON.stringify({ schedule: 'backup', status: 'failed' })}\n`);
    const report = await buildReport(f.home, day(5, 8), undefined);
    expect(report.waiting.triage).toEqual(['Invoice from ACME']);
    expect(report.schedules).toEqual([{ name: 'backup', outcome: 'failed' }, { name: 'weekly-digest', outcome: 'ok' }]);
    const text = formatForUser(report);
    expect(text).toContain('1 triage item');
    expect(text).toContain('backup (failed)');
    expect(text).not.toContain('weekly-digest');
    await put(join(f.home, 'state', 'triage', 'queue.json'), JSON.stringify([{ summary: 'Call dentist', status: 'new' }]));
    expect(await newTriageItems(f.home)).toEqual(['Call dentist']);
  });

  it('ignores a triage queue or run log it cannot read', async () => {
    const f = await fixture();
    await put(join(f.home, 'state', 'triage', 'queue.json'), '{ broken');
    await put(join(f.home, 'state', 'schedules', 'runs.jsonl'), 'garbage\n[1,2]\n');
    expect(await newTriageItems(f.home)).toEqual([]);
    expect(await lastScheduleOutcomes(f.home)).toEqual([]);
    await expect(buildReport(f.home, day(5, 8), undefined)).resolves.toMatchObject({ type: 'ops_report' });
  });

  it('lists a job waiting on the user', async () => {
    const f = await fixture();
    await addJob(f.home, job('asks', { phase: 'need_human', title: 'Pick a db', park: { from: 'plan', kind: 'agent_question', reason: 'Postgres or SQLite?', missing: [] }, history: [{ at: iso(day(5, 1)), from: 'plan', to: 'need_human', event: 'agent_blocked' }] }));
    const report = await buildReport(f.home, day(5, 8), undefined);
    expect(report.waiting.jobs).toEqual([{ job: 'asks', title: 'Pick a db', reason: 'Postgres or SQLite?' }]);
    expect(formatForUser(report)).toContain('Waiting on you: "Pick a db" (Postgres or SQLite?).');
  });

  it('mentions what the steward fixed on its own overnight', async () => {
    const f = await fixture();
    const lock = join(f.home, 'state', 'jobs', 'gone', 'run.lock');
    await put(lock, '999999\n');
    const now = new Date();
    await runChecks(f.ctx({ now }));
    const report = await buildReport(f.home, now, await readHealth(f.home));
    expect(report.health?.autoFixed.some((d) => d.startsWith('Removed 1 stale lock'))).toBe(true);
    expect(formatForUser(report)).toContain('Fixed it myself: removed 1 stale lock');
  });
});
