import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openJobs } from '@openclaw-mind/harness';
import type { AgentRecord, Job } from '@openclaw-mind/contracts';
import { describe, expect, it } from 'vitest';
import { budget } from '../src/tools.js';

const agent = (over: Partial<AgentRecord> & Pick<AgentRecord, 'id'>): AgentRecord => ({
  role: over.id, kind: 'phase', phase: 'build', tier: 'mid', model: 'm', scope: 'phase', skills: [], skillsUsed: [], resident: false, status: 'done', attempts: 1, branch: 'b', worktree: 'w', ...over,
});
const job = (id: string, over: Partial<Job> = {}): Job => ({
  id, type: 'feature', project: 'shop', title: `Title of ${id}`, tags: [], phase: 'build', planRounds: 0, planRejections: 0, planFirst: false, runner: 'claude', repo: '/r', baseRef: 'abc',
  createdAt: '2026-12-02T08:00:00.000Z', updatedAt: '2026-12-02T09:00:00.000Z', agents: [], history: [], ...over,
});

// Local noon, so "today" is unambiguous in any timezone.
const noon = new Date(2026, 11, 2, 12, 0);
const at = (h: number): string => new Date(2026, 11, 2, h, 0).toISOString();

describe('mind_budget', () => {
  it('reports today against the cap, each job against its estimate, and the limits', async () => {
    const home = await mkdtemp(join(tmpdir(), 'mind-budget-ext-'));
    await writeFile(join(home, 'harness.json'), JSON.stringify({ budgets: { dailyCostUsd: 10, overEstimateFactor: 2 } }));
    const jobs = openJobs(home);
    await jobs.create(job('a', { estimate: { costUsd: 4, minutes: 30, tokens: 1, basis: 'project' }, agents: [agent({ id: 'builder', endedAt: at(9), costUsd: 3 })] }));
    await jobs.create(job('b', { phase: 'need_human', budgetRaises: 1, estimate: { costUsd: 2, minutes: 30, tokens: 1, basis: 'type' }, park: { from: 'build', kind: 'budget_exceeded', reason: 'over it', missing: [] }, agents: [agent({ id: 'builder', endedAt: at(10), costUsd: 4.5 })] }));
    await jobs.create(job('c', { estimate: { costUsd: 5, minutes: 30, tokens: 1, basis: 'defaults' }, agents: [agent({ id: 'builder', endedAt: new Date(2026, 11, 1, 10).toISOString(), costUsd: 1 })] }));

    const r = await budget(home, {}, () => noon);
    expect(r.today).toEqual({ spentUsd: 7.5, capUsd: 10 });
    expect(r.week.spentUsd).toBe(8.5);
    expect(r.jobs.map((j) => j.job)).toEqual(['b', 'a', 'c']);
    expect(r.jobs[0]).toMatchObject({ spentUsd: 4.5, estimateUsd: 2, estimateCeilingUsd: 10, costCeilingUsd: 40, raises: 1, parked: 'over it' });
    expect(r.jobs[1]).toMatchObject({ estimateUsd: 4, estimateCeilingUsd: 8 });
    expect(r.jobs[2]).not.toHaveProperty('estimateUsd');
    expect(r.limits).toMatchObject({ dailyCostUsd: 10, overEstimateFactor: 2, jobCostUsd: 20, dailySummaryHour: 21 });
    expect(r.message).toContain('Today (2026-12-02): $7.50 of the $10.00 daily cap.');
    expect(r.message).toContain('Only the user\'s "approve" continues it.');
  });

  it('rejects input: it takes none, so nothing can ask it to change a limit', async () => {
    const home = await mkdtemp(join(tmpdir(), 'mind-budget-ext-'));
    await expect(budget(home, { dailyCostUsd: 1000 })).rejects.toThrow(/Invalid input/);
    expect((await budget(home, {}, () => noon)).jobs).toEqual([]);
  });
});
