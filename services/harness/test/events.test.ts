import { type UserEvent } from '@openclaw-mind/contracts';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { openWatcher } from '../src/watcher.js';
import { agent, clock, fixture, harnessFor, jobFile, writeStub } from './helpers.js';

/** A harness that records every event it announces. These tests are about what needs the user, so they run `quiet`. */
async function setup(opts: { recovery?: { autoResume: boolean }; stub?: Record<string, unknown>; planFirst?: boolean; type?: 'feature' | 'review' | 'cleanup'; sink?: (e: UserEvent) => void } = {}) {
  const fx = await fixture();
  await mkdir(fx.home, { recursive: true });
  await writeFile(join(fx.home, 'harness.json'), JSON.stringify({ notify: { progress: 'quiet' }, ...(opts.recovery === undefined ? {} : { recovery: opts.recovery }) }));
  const c = clock();
  const events: UserEvent[] = [];
  const h = harnessFor(fx.home, c.now, opts.sink ?? ((e) => void events.push(e)));
  const job = await h.create({ repo: fx.repo, title: 'Add a thing', runner: 'stub', ...(opts.planFirst === undefined ? {} : { planFirst: opts.planFirst }), ...(opts.type === undefined ? {} : { type: opts.type }) });
  if (opts.stub !== undefined) await writeStub(fx.home, job.id, opts.stub);
  return { ...fx, c, h, job, events };
}

describe('what the harness announces', () => {
  it('says one thing about a job that runs to the end: that it is done, with the outcome, branch and cost', async () => {
    const fx = await setup({ stub: { usage: { costUsd: 0.25, inputTokens: 1000, outputTokens: 100 } } });
    const { h, job, events } = fx;
    await h.run(job.id);
    expect(events).toEqual([
      { type: 'done', job: job.id, title: 'Add a thing', at: expect.any(String), outcome: 'The reviewer passed it.', branch: 'main', costUsd: 1, checkout: { path: fx.repo, branch: 'main', commits: 1 } },
    ]);
  });

  it('in quiet mode says nothing about phase changes, retries that succeed or warnings', async () => {
    const { h, job, events } = await setup({ stub: { planReviewVerdicts: ['fail', 'pass'] } });
    await h.run(job.id);
    expect(events.map((e) => e.type)).toEqual(['done']);
  });

  it('holds a plan-first job with one plan_hold, then one done once the user approves', async () => {
    const { h, job, events } = await setup({ planFirst: true });
    await h.run(job.id);
    expect(events.map((e) => e.type)).toEqual(['plan_hold']);
    await h.answer(job.id, 'lgtm');
    await h.run(job.id);
    expect(events.map((e) => e.type)).toEqual(['plan_hold', 'done']);
  });

  it('passes an agent\'s question on, with who asked', async () => {
    const { h, job, events } = await setup({ stub: { behavior: { builder: { ask: 'Formal or casual?' } } } });
    await h.run(job.id);
    expect(events).toEqual([expect.objectContaining({ type: 'question', asker: 'builder', question: 'Formal or casual?', job: job.id })]);
  });

  it('names what a phase left out when it parks the job', async () => {
    const { h, job, events } = await setup({ stub: { behavior: { planner: { omit: ['Goal'] } } } });
    await h.run(job.id);
    expect(events).toEqual([expect.objectContaining({ type: 'parked', kind: 'missing_outputs', from: 'plan', missing: ['plan.md: section "Goal"'] })]);
  });

  it('announces a failed agent as a parked job', async () => {
    const { h, job, events } = await setup({ stub: { behavior: { builder: { fail: true } } } });
    await h.run(job.id);
    expect(events).toEqual([expect.objectContaining({ type: 'parked', kind: 'agent_failed', from: 'build' })]);
  });

  it('announces a cancelled job once', async () => {
    const { h, job, events } = await setup();
    await h.cancel(job.id);
    expect(events).toEqual([expect.objectContaining({ type: 'cancelled', job: job.id })]);
  });

  it('reads the outcome of a cleanup job from what its executor wrote', async () => {
    const { h, job, events } = await setup({ type: 'cleanup' });
    await h.run(job.id);
    expect(events).toEqual([expect.objectContaining({ type: 'done', outcome: 'Done.', branch: 'main' })]);
  });

  it('keeps the job going when the sink throws, and writes that down', async () => {
    const { h, job, home } = await setup({
      sink: () => {
        throw new Error('the chat is down');
      },
    });
    const done = await h.run(job.id);
    expect(done.phase).toBe('done');
    expect(await jobFile(home, job.id, 'notes.md')).toContain('could not tell the user: the chat is down');
  });
});

describe('what the sweep reports as current', () => {
  const MIN = 1;
  async function sweeping(recovery?: { autoResume: boolean }) {
    const fx = await setup(recovery === undefined ? {} : { recovery });
    const alive = { value: true };
    const w = openWatcher({ home: fx.home, harness: fx.h, now: fx.c.now, isAlive: () => alive.value });
    return { ...fx, w, alive };
  }

  it('says nothing for a 30 minute warning and one stalled event for the 90 minute escalation', async () => {
    const { w, c, job } = await sweeping();
    c.advance(31 * MIN);
    expect((await w.sweep()).events).toEqual([]);
    c.advance(60 * MIN);
    const swept = await w.sweep();
    expect(swept.events).toEqual([expect.objectContaining({ type: 'stalled', job: job.id, phase: 'plan', minutes: 91 })]);
    // still open on the next sweep, with the same identity, so the dispatcher can tell it is the same one
    c.advance(MIN);
    expect((await w.sweep()).events).toEqual([expect.objectContaining({ type: 'stalled', at: swept.events[0] && 'at' in swept.events[0] ? swept.events[0].at : '' })]);
  });

  it('reports a dead agent once, not also as a parked job, and the hook stays quiet about it', async () => {
    const { w, c, h, job, alive, events } = await sweeping({ autoResume: false });
    await h.commit(job.id, { type: 'agent_started', agent: agent({ pid: 4242, startedAt: c.now().toISOString() }) });
    alive.value = false;
    c.advance(3 * MIN);
    const swept = await w.sweep();
    expect(swept.events).toEqual([expect.objectContaining({ type: 'dead_agent', agent: 'planner', job: job.id })]);
    expect(events).toEqual([]);
  });

  it('reports a parked job and a job that just ended, but not one that ended long ago', async () => {
    const { w, c, h, job, repo } = await sweeping();
    const other = await h.create({ repo, title: 'Other', runner: 'stub' });
    await h.cancel(other.id);
    await h.commit(job.id, { type: 'outputs_missing', missing: ['plan.md: Goal'] });
    const swept = await w.sweep();
    expect(swept.events.map((e) => e.type).sort()).toEqual(['cancelled', 'parked']);
    c.advance(61 * MIN);
    expect((await w.sweep()).events.map((e) => e.type)).toEqual(['parked']);
  });
});
