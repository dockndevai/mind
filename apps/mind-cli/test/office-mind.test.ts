import { parseOfficeSnapshot, type AgentRecord, type Job } from '@openclaw-mind/contracts';
import { describe, expect, it } from 'vitest';
import { mergeSources, mapJobs } from '../src/office/sources/mind.js';
import { sourceRegistry } from '../src/office/sources/index.js';
import type { OfficeSource } from '../src/office/source.js';
import { OfficeSourceUnavailable } from '../src/office/source.js';
import { FakeOpenClaw } from './fake-openclaw.js';

const T0 = Date.parse('2026-12-02T10:00:00.000Z');
const iso = (offsetSeconds: number): string => new Date(T0 + offsetSeconds * 1000).toISOString();

const agent = (over: Partial<AgentRecord>): AgentRecord => ({
  id: 'planner', role: 'planner', kind: 'phase', phase: 'plan', tier: 'high', model: 'm', scope: 'phase', skills: [], skillsUsed: [], resident: false, status: 'running', attempts: 1, branch: 'b', worktree: '/w', startedAt: iso(0), ...over,
});
const job = (over: Partial<Job>): Job => ({
  id: 'j1', type: 'feature', project: 'p', title: 'Add export', tags: [], phase: 'plan', planRounds: 0, planRejections: 0, planFirst: false, runner: 'stub', repo: '/r', baseRef: 'abc', createdAt: iso(0), updatedAt: iso(0), agents: [], history: [], ...over,
});

describe('mapJobs', () => {
  it('shows a running agent as working, with its job on the whiteboard', () => {
    const snap = mapJobs([job({ agents: [agent({})] })], T0 + 5000);
    expect(snap.source).toBe('mind');
    expect(snap.agents).toEqual([{ id: 'j1/planner', name: 'Planner', role: 'Planner', kind: 'resident', status: 'working', activity: 'planner in plan: Add export', jobId: 'j1', since: iso(0) }]);
    expect(snap.jobs).toEqual([{ id: 'j1', title: 'Add export', phase: 'plan' }]);
    expect(parseOfficeSnapshot(snap).ok).toBe(true);
  });

  it('seats a temporary hire as a hire, and a stood-by helper as idle', () => {
    const hire = agent({ id: 'hire-e2e-scout', role: 'helper', kind: 'helper', phase: 'build' });
    const standing = agent({ id: 'hire-docs', role: 'helper', kind: 'helper', phase: 'build', status: 'standing', endedAt: iso(3) });
    const snap = mapJobs([job({ phase: 'build', agents: [hire, standing] })], T0 + 5000);
    expect(snap.agents).toMatchObject([{ name: 'E2e scout', kind: 'hire', role: 'Temporary hire', status: 'working' }, { name: 'Docs', kind: 'hire', status: 'idle' }]);
  });

  it('lets an agent that just finished linger as done, then leave', () => {
    const done = agent({ status: 'done', endedAt: iso(10) });
    expect(mapJobs([job({ agents: [done] })], T0 + 11_000).agents).toMatchObject([{ status: 'done' }]);
    expect(mapJobs([job({ agents: [done] })], T0 + 20_000).agents).toEqual([]);
  });

  it('shows the agent a parked job waits on as waiting for the user, with the reason', () => {
    const j = job({ phase: 'need_human', park: { from: 'build', kind: 'agent_question', reason: 'Which database?', missing: [], asker: 'builder' }, agents: [agent({ id: 'builder', role: 'builder', phase: 'build', status: 'done', endedAt: iso(1) })] });
    const snap = mapJobs([j], T0 + 600_000);
    expect(snap.agents).toMatchObject([{ id: 'j1/builder', status: 'waiting-human', activity: 'Which database?' }]);
    expect(snap.jobs[0]?.phase).toBe('needs you');
  });

  it('puts what a job has cost so far on the whiteboard, and nothing for a job that has cost nothing', () => {
    const spent = job({ id: 'a', agents: [agent({ costUsd: 0.25 }), agent({ id: 'reviewer', role: 'reviewer', costUsd: 0.5 })] });
    const snap = mapJobs([spent, job({ id: 'b', title: 'Free' })], T0 + 1000);
    expect(snap.jobs).toEqual([
      { id: 'a', title: 'Add export', phase: 'plan', costUsd: 0.75 },
      { id: 'b', title: 'Free', phase: 'plan' },
    ]);
    expect(parseOfficeSnapshot(snap).ok).toBe(true);
  });

  it('keeps ended jobs and queued jobs out of the office, listing only queued and live jobs on the board', () => {
    const snap = mapJobs([job({ id: 'a', phase: 'done', agents: [agent({ status: 'done', endedAt: iso(1) })] }), job({ id: 'b', phase: 'queued' }), job({ id: 'c', phase: 'cancelled' })], T0 + 1000);
    expect(snap.agents).toEqual([]);
    expect(snap.jobs).toEqual([{ id: 'b', title: 'Add export', phase: 'queued' }]);
  });

  it('shows two agents of one role on different jobs as different people', () => {
    const snap = mapJobs([job({ id: 'a', agents: [agent({})] }), job({ id: 'b', agents: [agent({})] })], T0);
    expect(snap.agents.map((a) => a.id)).toEqual(['a/planner', 'b/planner']);
  });
});

describe('mergeSources', () => {
  const src = (id: 'mind' | 'openclaw', read: OfficeSource['read'], intervalMs = 1000): OfficeSource => ({ id, intervalMs, read });
  const own = mapJobs([job({ agents: [agent({})] })], T0);
  const other = { ...own, source: 'openclaw' as const, agents: [{ id: 'main', name: 'Banner', kind: 'resident' as const, status: 'idle' as const, since: iso(0) }], jobs: [] };

  it('adds OpenClaw agents after the job agents under the mind source id', async () => {
    const merged = mergeSources(src('mind', async () => own), src('openclaw', async () => other, 3000));
    const snap = await merged.read();
    expect(merged.id).toBe('mind');
    expect(merged.intervalMs).toBe(1000);
    expect(snap.source).toBe('mind');
    expect(snap.agents.map((a) => a.id)).toEqual(['j1/planner', 'main']);
    expect(snap.jobs).toEqual(own.jobs);
  });

  it('still shows the jobs when OpenClaw is down, and is unavailable when MIND jobs cannot be read', async () => {
    const down = src('openclaw', async () => {
      throw new OfficeSourceUnavailable('gateway down');
    });
    expect((await mergeSources(src('mind', async () => own), down).read()).agents.map((a) => a.id)).toEqual(['j1/planner']);
    const broken = src('mind', async () => {
      throw new OfficeSourceUnavailable('cannot read jobs');
    });
    await expect(mergeSources(broken, src('openclaw', async () => other)).read()).rejects.toThrow('cannot read jobs');
  });

  it('is registered next to openclaw and demo, and can leave OpenClaw out', async () => {
    const fake = new FakeOpenClaw();
    expect(Object.keys(sourceRegistry).sort()).toEqual(['demo', 'mind', 'openclaw']);
    const s = sourceRegistry.mind({ openclaw: fake, home: '/nonexistent-mind-home', withOpenclaw: false });
    expect(s.id).toBe('mind');
    expect((await s.read()).agents).toEqual([]);
  });
});
