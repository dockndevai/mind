import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentRecord, Job } from '@openclaw-mind/contracts';
import { describe, expect, it } from 'vitest';
import { cost, costReport, nowReport, whoIsDoingWhat } from '../src/tools.js';

const agent = (over: Partial<AgentRecord> & Pick<AgentRecord, 'id'>): AgentRecord => ({
  role: over.id,
  kind: 'phase',
  phase: 'build',
  tier: 'mid',
  model: 'm',
  scope: 'phase',
  skills: [],
  skillsUsed: [],
  resident: false,
  status: 'done',
  attempts: 1,
  branch: 'b',
  worktree: 'w',
  ...over,
});
const job = (id: string, over: Partial<Job> = {}): Job => ({
  id,
  type: 'feature',
  project: 'shop',
  title: `Title of ${id}`,
  tags: [],
  phase: 'done',
  planRounds: 0,
  planRejections: 0,
  planFirst: false,
  runner: 'claude',
  repo: '/r',
  baseRef: 'abc',
  createdAt: '2026-12-01T08:00:00.000Z',
  updatedAt: '2026-12-01T09:00:00.000Z',
  agents: [],
  history: [],
  ...over,
});

const jobs = [
  job('j1', {
    agents: [
      agent({ id: 'planner', endedAt: '2026-11-30T10:00:00.000Z', costUsd: 0.5, inputTokens: 1000, outputTokens: 100 }),
      agent({ id: 'builder', endedAt: '2026-12-01T10:00:00.000Z', costUsd: 2, inputTokens: 5000, outputTokens: 800 }),
      agent({ id: 'reviewer', endedAt: '2026-12-01T11:00:00.000Z' }),
    ],
  }),
  job('j2', { agents: [agent({ id: 'builder', endedAt: '2026-12-01T12:00:00.000Z', costUsd: 1, inputTokens: 2000, outputTokens: 200 })] }),
];

describe('costReport', () => {
  it('groups by job, biggest first, and totals tokens', () => {
    const r = costReport(jobs, { by: 'job' });
    expect(r.rows.map((x) => [x.key, x.label, x.costUsd])).toEqual([['j1', 'Title of j1', 2.5], ['j2', 'Title of j2', 1]]);
    expect(r.total).toEqual({ costUsd: 3.5, inputTokens: 8000, outputTokens: 1100 });
  });

  it('groups by agent across jobs and skips agents that spent nothing', () => {
    const r = costReport(jobs, { by: 'agent' });
    expect(r.rows.map((x) => [x.key, x.costUsd])).toEqual([['builder', 3], ['planner', 0.5]]);
  });

  it('splits a job across the days its agents ran, oldest first', () => {
    const r = costReport(jobs, { by: 'day' });
    expect(r.rows.map((x) => [x.key, x.costUsd])).toEqual([['2026-11-30', 0.5], ['2026-12-01', 3]]);
  });

  it('limits to a period and to one job', () => {
    expect(costReport(jobs, { by: 'job', sinceMs: Date.parse('2026-12-01T00:00:00Z') }).total.costUsd).toBe(3);
    expect(costReport(jobs, { by: 'agent', job: 'j2' }).rows).toHaveLength(1);
  });
});

describe('nowReport', () => {
  const live = job('j3', {
    phase: 'build',
    agents: [agent({ id: 'builder', role: 'builder', status: 'running', startedAt: '2026-12-02T09:50:00.000Z', costUsd: 0.25 })],
  });
  const parked = job('j4', { phase: 'need_human', park: { from: 'plan', kind: 'plan_hold', reason: 'Approve the plan?', missing: [] } });
  const queued = job('j5', { phase: 'queued' });

  it('says who is doing what, who the user must answer, and what waits', () => {
    const r = nowReport([live, parked, queued, jobs[0] as Job], [{ subject: 'j3', kind: 'stall_30', message: 'No progress' }], Date.parse('2026-12-02T10:00:00Z'));
    expect(r.working).toEqual([{ job: 'j3', jobTitle: 'Title of j3', agent: 'builder', role: 'builder', phase: 'build', minutes: 10, jobCostUsd: 0.25 }]);
    expect(r.waitingForUser).toEqual([{ job: 'j4', jobTitle: 'Title of j4', reason: 'Approve the plan?' }]);
    expect(r.queued.map((q) => q.job)).toEqual(['j5']);
    expect(r.alerts).toHaveLength(1);
    expect(r.message).toContain('builder (builder) is in build on "Title of j3" (j3), 10 min.');
  });

  it('says nobody is working when nothing runs', () => {
    expect(nowReport([jobs[0] as Job], [], 0).message).toBe('Nobody is working right now. 0 queued.');
  });
});

describe('tools on an empty MIND home', () => {
  it('report no spend and nobody working, and reject unknown input', async () => {
    const home = await mkdtemp(join(tmpdir(), 'mind-obs-ext-'));
    expect((await cost(home, {})).message).toBe('No spend recorded (all jobs, all time).');
    expect((await whoIsDoingWhat(home, {})).working).toEqual([]);
    await expect(cost(home, { job: 'ghost' })).rejects.toThrow(/No job ghost/);
    await expect(cost(home, { by: 'week' })).rejects.toThrow(/Invalid input/);
  });
});
