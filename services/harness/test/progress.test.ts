import { buildManifest, openBus } from '@openclaw-mind/agents';
import { ESTIMATE_DEFAULTS, harnessConfigSchema, type Job, type UserEvent } from '@openclaw-mind/contracts';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { estimateJob, latestProgress, median, openWatcher, percentile, workedMs } from '../src/index.js';
import { agent, clock, fixture, harnessFor, job, writeStub, slots } from './helpers.js';

const MIN = 60_000;
const iso = (ms: number): string => new Date(ms).toISOString();
const T0 = Date.UTC(2026, 11, 1, 9, 0);

/** A finished job that agents worked on for `minutes`, optionally with `parked` minutes waiting for the user in the middle. */
function finished(over: { id: string; minutes: number; parked?: number; project?: string; repo?: string; type?: Job['type']; costUsd?: number; tokens?: number; endedAt?: number }): Job {
  const parked = over.parked ?? 0;
  const half = Math.floor(over.minutes / 2);
  const end = T0 + (over.minutes + parked) * MIN;
  const history: Job['history'] =
    parked === 0
      ? [{ at: iso(T0), from: 'intake', to: 'plan', event: 'slot' }, { at: iso(end), from: 'plan', to: 'done', event: 'verdict' }]
      : [
          { at: iso(T0), from: 'intake', to: 'plan', event: 'slot' },
          { at: iso(T0 + half * MIN), from: 'plan', to: 'need_human', event: 'question' },
          { at: iso(T0 + (half + parked) * MIN), from: 'need_human', to: 'build', event: 'human_answer' },
          { at: iso(end), from: 'build', to: 'done', event: 'verdict' },
        ];
  return job({
    id: over.id,
    type: over.type ?? 'feature',
    project: over.project ?? 'p',
    repo: over.repo ?? '/r',
    phase: 'done',
    createdAt: iso(T0),
    updatedAt: iso(over.endedAt ?? end),
    history,
    agents: over.costUsd === undefined ? [] : [agent({ costUsd: over.costUsd, inputTokens: (over.tokens ?? 0) * 0.9, outputTokens: (over.tokens ?? 0) * 0.1 })],
  });
}

describe('estimateJob', () => {
  it('has no history to go on, so it gives the type\'s defaults and says so', () => {
    const e = estimateJob([], { type: 'review' });
    expect(e).toEqual({ type: 'review', basis: 'defaults', basedOn: 0, ...ESTIMATE_DEFAULTS.review });
    expect(estimateJob([finished({ id: 'a', minutes: 10, type: 'feature' })], { type: 'cleanup' }).basis).toBe('defaults');
  });

  it('takes the median and 80th percentile of working time, the median cost and tokens, and counts what it is based on', () => {
    const jobs = [10, 20, 30, 40, 100].map((m, i) => finished({ id: `j${i}`, minutes: m, costUsd: m / 10, tokens: m * 10_000 }));
    expect(estimateJob(jobs, { type: 'feature' })).toEqual({
      type: 'feature',
      basis: 'type',
      basedOn: 5,
      minutes: { median: 30, p80: 40 },
      costUsd: { median: 3 },
      tokens: { median: 300_000 },
    });
  });

  it('counts only the time agents worked, not time parked for the user', () => {
    const j = finished({ id: 'a', minutes: 40, parked: 500 });
    expect(workedMs(j) / MIN).toBe(40);
    expect(estimateJob([j], { type: 'feature' }).minutes).toEqual({ median: 40, p80: 40 });
  });

  it('uses only finished jobs of the type, newest ten', () => {
    const old = Array.from({ length: 5 }, (_, i) => finished({ id: `old${i}`, minutes: 500, endedAt: T0 + i * MIN }));
    const recent = Array.from({ length: 10 }, (_, i) => finished({ id: `new${i}`, minutes: 20, endedAt: T0 + (100 + i) * MIN }));
    const cancelled = { ...finished({ id: 'c', minutes: 999 }), phase: 'cancelled' as const };
    const other = finished({ id: 'o', minutes: 777, type: 'cleanup' });
    const e = estimateJob([...old, ...recent, cancelled, other], { type: 'feature' });
    expect(e).toMatchObject({ basedOn: 10, minutes: { median: 20, p80: 20 } });
  });

  it('prefers jobs of the same project or repository when there are enough, and widens to the type when there are not', () => {
    const mine = [10, 12, 14].map((m, i) => finished({ id: `m${i}`, minutes: m, project: 'mine' }));
    const sameRepo = finished({ id: 'r', minutes: 16, project: 'elsewhere', repo: '/mine' });
    const others = [100, 120, 140].map((m, i) => finished({ id: `x${i}`, minutes: m, project: 'other' }));
    expect(estimateJob([...mine, ...others], { type: 'feature', project: 'mine' })).toMatchObject({ basis: 'project', basedOn: 3, minutes: { median: 12 } });
    expect(estimateJob([...mine.slice(0, 2), sameRepo, ...others], { type: 'feature', project: 'mine', repo: '/mine' })).toMatchObject({ basis: 'project', basedOn: 3 });
    expect(estimateJob([...mine.slice(0, 2), ...others], { type: 'feature', project: 'mine' })).toMatchObject({ basis: 'type', basedOn: 5 });
  });

  it('falls back to the default cost and tokens when no finished job reported any', () => {
    const e = estimateJob([finished({ id: 'a', minutes: 30 })], { type: 'feature' });
    expect(e).toMatchObject({ basedOn: 1, minutes: { median: 30 }, costUsd: ESTIMATE_DEFAULTS.feature.costUsd, tokens: ESTIMATE_DEFAULTS.feature.tokens });
  });

  it('takes the mean of the two middle values for an even count, and the value at rank ceil(0.8 n) for the 80th percentile', () => {
    expect(median([4, 1, 3, 2])).toBe(2.5);
    expect(median([])).toBe(0);
    expect(percentile([1, 2, 3, 4, 5], 0.8)).toBe(4);
    expect(percentile([7], 0.8)).toBe(7);
  });
});

/** A harness that records every event it announces, on a clock the test moves. Phases are advanced one at a time. */
async function setup(opts: { progress?: 'quiet' | 'checkpoints'; digestMinutes?: number; stub?: Record<string, unknown>; tags?: string[]; planFirst?: boolean; orchestrator?: string; project?: string } = {}) {
  const fx = await fixture();
  const c = clock();
  const events: UserEvent[] = [];
  await mkdir(fx.home, { recursive: true });
  await writeFile(join(fx.home, 'harness.json'), JSON.stringify({ notify: { ...(opts.progress === undefined ? {} : { progress: opts.progress }), digestMinutes: opts.digestMinutes ?? 30 } }));
  const h = harnessFor(fx.home, c.now, (e) => void events.push(e));
  const j = await h.create({ repo: fx.repo, title: 'Add a thing', runner: 'stub', ...(opts.tags === undefined ? {} : { tags: opts.tags }), ...(opts.planFirst === undefined ? {} : { planFirst: opts.planFirst }), ...(opts.orchestrator === undefined ? {} : { orchestrator: opts.orchestrator }), ...(opts.project === undefined ? {} : { project: opts.project }) });
  if (opts.stub !== undefined) await writeStub(fx.home, j.id, opts.stub);
  const w = openWatcher({ home: fx.home, harness: h, now: c.now, isAlive: () => true });
  return { ...fx, c, h, job: j, events, w };
}

const checkpoints = (events: readonly UserEvent[]) => events.flatMap((e) => (e.type === 'checkpoint' ? [`${e.from}>${e.to}: ${e.milestone}`] : []));
const digests = (events: readonly UserEvent[]) => events.flatMap((e) => (e.type === 'digest' ? [e] : []));

describe('checkpoints', () => {
  it('sends one at each phase change: the plan passed review, the build is done, then the end', async () => {
    const { h, c, job: j, events } = await setup({ stub: { usage: { costUsd: 0.25, inputTokens: 1000, outputTokens: 100 } } });
    for (const minutes of [5, 7, 20, 10]) {
      await h.advance(j.id);
      c.advance(minutes);
    }
    expect(events.map((e) => e.type)).toEqual(['checkpoint', 'checkpoint', 'done']);
    expect(checkpoints(events)).toEqual(['plan_review>build: The plan passed review.', 'build>review: The build is done.']);
    expect(events[0]).toMatchObject({ type: 'checkpoint', job: j.id, title: 'Add a thing', to: 'build', costUsd: 0.5, elapsedMinutes: 5 });
    expect(events[1]).toMatchObject({ elapsedMinutes: 12, costUsd: 0.75 });
  });

  it('adds testing when the job is tagged for it', async () => {
    const { j, events } = await run({ tags: ['ui'] });
    expect(checkpoints(events)).toEqual(['plan_review>build: The plan passed review.', 'build>test: The build is done.', 'test>review: Testing is done.']);
    expect(j.phase).toBe('done');
  });

  it('says so when plan review sends the plan back, and again when the revised plan passes', async () => {
    const { events } = await run({ stub: { planReviewVerdicts: ['fail', 'pass'] } });
    expect(checkpoints(events).slice(0, 2)).toEqual(['plan_review>plan: The plan did not pass review, so the planner is revising it.', 'plan_review>build: The plan passed review.']);
  });

  it('stays quiet about the same moves when notify.progress is quiet, and says nothing for a move out of a park', async () => {
    const { events } = await run({ progress: 'quiet' });
    expect(events.map((e) => e.type)).toEqual(['done']);
    const held = await setup({ planFirst: true });
    await held.h.run(held.job.id);
    held.events.length = 0;
    await held.h.answer(held.job.id, 'go');
    await held.h.run(held.job.id);
    expect(checkpoints(held.events)).toEqual(['build>review: The build is done.']);
  });

  it('is on by default, with a digest every thirty minutes', () => {
    expect(harnessConfigSchema.parse({}).notify).toEqual({ progress: 'checkpoints', digestMinutes: 10 });
  });
});

async function run(opts: Parameters<typeof setup>[0] = {}) {
  const s = await setup(opts);
  const j = await s.h.run(s.job.id);
  return { ...s, j };
}

describe('the estimate in a plan hold', () => {
  it('says there is no history yet when nothing has finished', async () => {
    const { h, job: j, events } = await setup({ planFirst: true });
    await h.run(j.id);
    expect(events).toEqual([expect.objectContaining({ type: 'plan_hold', estimate: { type: 'feature', basis: 'defaults', basedOn: 0, ...ESTIMATE_DEFAULTS.feature } })]);
  });

  it('is built from the jobs that have finished, and not from the job itself', async () => {
    const first = await setup({ stub: { usage: { costUsd: 0.5, inputTokens: 10_000, outputTokens: 1_000 } } });
    await first.h.run(first.job.id);
    const second = await first.h.create({ repo: first.repo, title: 'Next thing', runner: 'stub', planFirst: true });
    first.events.length = 0;
    await first.h.run(second.id);
    const hold = first.events.find((e) => e.type === 'plan_hold');
    expect(hold).toMatchObject({ job: second.id, estimate: { basis: 'type', basedOn: 1, costUsd: { median: 2 }, tokens: { median: 44_000 } } });
  });

  it('is in the sweep\'s view of the hold too, so a missed message is sent with it', async () => {
    const { h, job: j, w } = await setup({ planFirst: true, progress: 'quiet' });
    await h.run(j.id);
    expect((await w.sweep()).events).toEqual([expect.objectContaining({ type: 'plan_hold', estimate: expect.objectContaining({ basis: 'defaults' }) })]);
  });
});

describe('progress lines', () => {
  it('keeps the newest line each agent posted, newest first', async () => {
    const { h, job: j, home } = await setup({ stub: { behavior: { builder: { progress: [{ text: 'parser written' }, { text: 'tests passing' }] } } } });
    expect(await latestProgress(home, j.id)).toEqual([]);
    await h.run(j.id);
    const lines = await latestProgress(home, j.id);
    expect(lines).toEqual([{ agent: 'builder', status: 'working', text: 'tests passing', at: expect.any(String), id: expect.any(String) }]);
  });

  it('keeps each agent\'s own newest, with a blocked line as it was posted', async () => {
    const { home, job: j, c } = await setup();
    const bus = openBus(home, j.id, c.now);
    await bus.createTeam(buildManifest(j.id, [{ id: 'builder', role: 'builder' }, { id: 'scout', role: 'helper' }], c.now()));
    await bus.send({ type: 'Progress', from: 'builder', to: 'harness', payload: { status: 'working', text: 'first' } });
    c.advance(1);
    await bus.send({ type: 'Progress', from: 'scout', to: 'harness', payload: { status: 'blocked', text: 'no network' } });
    c.advance(1);
    await bus.send({ type: 'Progress', from: 'builder', to: 'harness', payload: { status: 'working', text: 'second' } });
    expect((await latestProgress(home, j.id)).map((l) => [l.agent, l.status, l.text])).toEqual([['builder', 'working', 'second'], ['scout', 'blocked', 'no network']]);
  });

  it('ignores a planner\'s lines, which have no team to go to, and does not fail the job', async () => {
    const { h, job: j, home } = await setup({ stub: { behavior: { planner: { progress: [{ text: 'thinking' }] } } } });
    expect((await h.run(j.id)).phase).toBe('done');
    expect(await latestProgress(home, j.id)).toEqual([]);
  });
});

/** A job in its plan phase with a builder running on a team, as the sweep sees one at work. */
async function working(opts: Parameters<typeof setup>[0] = {}) {
  const s = await setup(opts);
  const bus = openBus(s.home, s.job.id, s.c.now);
  await bus.createTeam(buildManifest(s.job.id, [{ id: 'builder', role: 'builder' }], s.c.now()));
  await s.h.commit(s.job.id, { type: 'agent_started', agent: agent({ id: 'builder', role: 'builder', phase: 'build', pid: 4242, startedAt: s.c.now().toISOString() }) });
  return { ...s, bus };
}
const blockedEvents = (events: readonly UserEvent[]) => events.flatMap((e) => (e.type === 'blocked' ? [e] : []));

describe('a blocked agent', () => {
  it('raises a notice at the next sweep, with who and what, even in quiet mode', async () => {
    const { bus, w, c, job: j } = await working({ progress: 'quiet' });
    await bus.send({ type: 'Progress', from: 'builder', to: 'harness', payload: { status: 'working', text: 'halfway' } });
    expect(blockedEvents((await w.sweep()).events)).toEqual([]);
    c.advance(2);
    await bus.send({ type: 'Progress', from: 'builder', to: 'harness', payload: { status: 'blocked', text: 'the lockfile is out of date' } });
    expect(blockedEvents((await w.sweep()).events)).toEqual([{ type: 'blocked', agent: 'builder', text: 'the lockfile is out of date', job: j.id, title: 'Add a thing', at: c.now().toISOString() }]);
  });

  it('keeps the same identity on every sweep, and stops once the agent posts anything newer', async () => {
    const { bus, w, c } = await working();
    await bus.send({ type: 'Progress', from: 'builder', to: 'harness', payload: { status: 'blocked', text: 'stuck' } });
    const first = blockedEvents((await w.sweep()).events);
    c.advance(1);
    expect(blockedEvents((await w.sweep()).events)).toEqual(first);
    c.advance(1);
    await bus.send({ type: 'Progress', from: 'builder', to: 'harness', payload: { status: 'working', text: 'unblocked, carrying on' } });
    expect(blockedEvents((await w.sweep()).events)).toEqual([]);
  });

  it('is not news once the agent has stopped', async () => {
    const { bus, w, h, job: j } = await working();
    await bus.send({ type: 'Progress', from: 'builder', to: 'harness', payload: { status: 'blocked', text: 'stuck' } });
    expect(blockedEvents((await w.sweep()).events)).toHaveLength(1);
    await h.commit(j.id, { type: 'agent_exited', agentId: 'builder', code: 0 });
    expect(blockedEvents((await w.sweep()).events)).toEqual([]);
  });
});

describe('the digest', () => {
  it('goes out when thirty minutes have passed, and says where each job is, what it has cost and whom it waits on', async () => {
    const { w, c, job: j, h } = await working();
    await h.commit(j.id, { type: 'agent_exited', agentId: 'builder', code: 0, costUsd: 0.4 });
    await h.commit(j.id, { type: 'agent_started', agent: agent({ id: 'builder', role: 'builder', phase: 'build', pid: 4242, startedAt: c.now().toISOString() }) });
    c.advance(29);
    expect(digests((await w.sweep()).events)).toEqual([]);
    c.advance(1);
    const swept = await w.sweep();
    expect(digests(swept.events)).toEqual([
      { type: 'digest', job: j.id, at: c.now().toISOString(), jobs: [{ job: j.id, title: 'Add a thing', phase: 'plan', elapsedMinutes: 30, costUsd: 0.4, expected: { minutes: j.estimate?.minutes, costUsd: j.estimate?.costUsd, guess: true }, waitingOn: 'builder', needsUser: false }] },
    ]);
  });

  it('includes the newest progress line of the job', async () => {
    const { w, c, bus } = await working();
    await bus.send({ type: 'Progress', from: 'builder', to: 'harness', payload: { status: 'working', text: 'parser written, starting tests' } });
    c.advance(30);
    expect(digests((await w.sweep()).events)[0]?.jobs[0]).toMatchObject({ progress: 'parser written, starting tests' });
  });

  it('says whom a parked or queued job waits on', async () => {
    const { w, c, h, repo, home } = await setup();
    await slots(home, 1);
    // Worktree mode, so the two jobs on one repository are not serialised behind each other's checkout.
    const parked = await h.create({ repo, title: 'Stuck', runner: 'stub', project: 'two', workMode: 'worktree' });
    await h.commit(parked.id, { type: 'outputs_missing', missing: ['plan.md: Goal'] });
    const queued = await h.create({ repo, title: 'Behind', runner: 'stub', workMode: 'worktree' });
    c.advance(30);
    const jobs = digests((await w.sweep()).events).flatMap((d) => d.jobs);
    expect(jobs.find((x) => x.job === parked.id)).toMatchObject({ waitingOn: 'you: missing: plan.md: Goal', needsUser: true });
    expect(jobs.find((x) => x.job === queued.id)).toMatchObject({ waitingOn: 'a free slot in project repo', needsUser: false });
  });

  it('skips a digest when nothing changed, until twice the interval has passed', async () => {
    const { w, c } = await setup();
    c.advance(30);
    expect(digests((await w.sweep()).events)).toHaveLength(1);
    c.advance(30);
    expect(digests((await w.sweep()).events)).toEqual([]);
    c.advance(29);
    expect(digests((await w.sweep()).events)).toEqual([]);
    c.advance(1);
    expect(digests((await w.sweep()).events)).toHaveLength(1);
  });

  it('goes out at every interval while an agent works, even when nothing changed', async () => {
    const { w, c } = await working({ digestMinutes: 10 });
    for (let i = 0; i < 3; i++) {
      c.advance(10);
      expect(digests((await w.sweep()).events)).toHaveLength(1);
    }
  });

  it('comes at most hourly while every job only waits and nothing changed', async () => {
    const { w, c } = await setup({ digestMinutes: 10 });
    c.advance(10);
    expect(digests((await w.sweep()).events)).toHaveLength(1);
    c.advance(59);
    expect(digests((await w.sweep()).events)).toEqual([]);
    c.advance(1);
    expect(digests((await w.sweep()).events)).toHaveLength(1);
  });

  it('goes out at the interval when something changed since the last, and not before', async () => {
    const { w, c, h, job: j } = await setup();
    c.advance(30);
    expect(digests((await w.sweep()).events)).toHaveLength(1);
    await h.commit(j.id, { type: 'outputs_ok' });
    c.advance(10);
    expect(digests((await w.sweep()).events)).toEqual([]);
    c.advance(20);
    const [d] = digests((await w.sweep()).events);
    expect(d?.jobs[0]).toMatchObject({ phase: 'plan_review', elapsedMinutes: 60 });
  });

  it('remembers the last one in the watcher\'s state, so a restarted watcher keeps the schedule', async () => {
    const { w, c, home, h } = await setup();
    c.advance(30);
    await w.sweep();
    const state = JSON.parse(await readFile(join(home, 'state', 'watcher', 'digest.json'), 'utf8')) as { at: string };
    expect(state.at).toBe(c.now().toISOString());
    const again = openWatcher({ home, harness: h, now: c.now, isAlive: () => true });
    c.advance(5);
    expect(digests((await again.sweep()).events)).toEqual([]);
  });

  it('follows digestMinutes from harness.json', async () => {
    const { w, c } = await setup({ digestMinutes: 10 });
    c.advance(9);
    expect(digests((await w.sweep()).events)).toEqual([]);
    c.advance(1);
    expect(digests((await w.sweep()).events)).toHaveLength(1);
  });

  it('is not sent in quiet mode, or when no job is running or parked, or for a job that has only just begun', async () => {
    const quiet = await setup({ progress: 'quiet' });
    quiet.c.advance(120);
    expect(digests((await quiet.w.sweep()).events)).toEqual([]);

    const { w, c, h, job: j, repo } = await setup();
    c.advance(30);
    expect(digests((await w.sweep()).events)).toHaveLength(1);
    await h.cancel(j.id);
    c.advance(600);
    expect(digests((await w.sweep()).events)).toEqual([]);
    await h.create({ repo, title: 'Fresh', runner: 'stub' });
    c.advance(1);
    expect(digests((await w.sweep()).events)).toEqual([]);
  });

  it('speaks once per orchestrator, each about its own jobs', async () => {
    const { w, c, h, repo, job: j } = await setup({ orchestrator: 'banner' });
    const other = await h.create({ repo, title: 'Triage', runner: 'stub', project: 'issues', orchestrator: 'bruce' });
    c.advance(30);
    const found = digests((await w.sweep()).events);
    const byJob = (rows: readonly (readonly [string, string[]])[]) => [...rows].sort((a, b) => a[0].localeCompare(b[0]));
    expect(byJob(found.map((d) => [d.job, d.jobs.map((x) => x.job)] as const))).toEqual(byJob([[j.id, [j.id]], [other.id, [other.id]]]));
  });
});
