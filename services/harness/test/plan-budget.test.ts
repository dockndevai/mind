import type { Job, UserEvent } from '@openclaw-mind/contracts';
import { budgetsConfigSchema } from '@openclaw-mind/contracts';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { costLimitUsd, jobBreach, runLimitUsd } from '../src/budgets.js';
import { budgetReport, expectedOf, parsePlanEstimate, planDailySummary, unpushedBranches } from '../src/index.js';
import { agent, fixture, git, harnessFor, job, writeStub } from './helpers.js';

const ESTIMATE = '- Cost: $8-12\n- Time: 1.5-3 h';
const config = budgetsConfigSchema.parse({});

/** A plan-first job run up to its held plan. Each stub agent costs $0.30, so planning and its review took $0.60. */
async function held(planEstimate?: string, budgets: Record<string, unknown> = {}) {
  const fx = await fixture();
  const events: UserEvent[] = [];
  await mkdir(fx.home, { recursive: true });
  await writeFile(join(fx.home, 'harness.json'), JSON.stringify({ budgets }));
  const h = harnessFor(fx.home, undefined, (e) => void events.push(e));
  const j = await h.create({ repo: fx.repo, title: 'Add a thing', runner: 'stub', planFirst: true });
  await writeStub(fx.home, j.id, { usage: { costUsd: 0.3, inputTokens: 1, outputTokens: 1 }, ...(planEstimate === undefined ? {} : { planEstimate }) });
  const parked = await h.run(j.id);
  expect(parked.park?.kind).toBe('plan_hold');
  return { ...fx, h, id: j.id, parked, events };
}

describe("the plan's own estimate", () => {
  it('reads the two lines, as ranges or single figures, in minutes', () => {
    expect(parsePlanEstimate(`## Estimate\n${ESTIMATE}\n`)).toEqual({ costUsd: { low: 8, high: 12 }, minutes: { low: 90, high: 180 } });
    expect(parsePlanEstimate('## Estimate\n\n- **Cost:** $18–$30\n- **Time:** 40 to 90 min\n\n| part | cost |\n')).toEqual({ costUsd: { low: 18, high: 30 }, minutes: { low: 40, high: 90 } });
    expect(parsePlanEstimate('## Estimate\n- Cost: $2.50\n- Time: 20 minutes')).toEqual({ costUsd: { low: 2.5, high: 2.5 }, minutes: { low: 20, high: 20 } });
  });

  it('reads nothing from a plan without both lines, a range that runs backwards, or figures elsewhere', () => {
    for (const plan of ['## Goal\nx', '## Estimate\n- Cost: $4-8', '## Estimate\n- Cost: $9-3\n- Time: 1 h', '## Estimate\n- Cost: $0\n- Time: 1 h', `## Goal\n${ESTIMATE}`, '## Estimate\n- Cost: $4-8 for part one, $20 for the rest\n- Time: 1 h']) {
      expect(parsePlanEstimate(plan), plan).toBeUndefined();
    }
  });
});

describe('approving a held plan', () => {
  it("offers the plan's figures and makes the amount a yes allows the job's limit", async () => {
    const { h, id, events } = await held(ESTIMATE);
    expect(events.find((e) => e.type === 'plan_hold')).toMatchObject({ offer: { planned: { costUsd: { low: 8, high: 12 } }, limitUsd: 13 } });
    const after = await h.answer(id, 'yes');
    expect(after.approvedUsd).toBe(13);
    expect(costLimitUsd(after, config)).toBe(13);
    expect((await h.run(id)).phase).toBe('done');
  });

  it('says when today has less room than the yes would allow', async () => {
    const { events } = await held(ESTIMATE, { dailyCostUsd: 10 });
    const hold = events.find((e) => e.type === 'plan_hold');
    expect(hold?.type === 'plan_hold' ? hold.offer?.dailyLeftUsd : undefined).toBeCloseTo(9.4);
  });

  it('takes a smaller amount the user named, and refuses more than the plan offered or less than is spent', async () => {
    const { h, id } = await held(ESTIMATE);
    await expect(h.answer(id, 'yes', { budgetUsd: 14 })).rejects.toThrow(/at most \$13/);
    await expect(h.answer(id, 'yes', { budgetUsd: 0.5 })).rejects.toThrow(/already spent \$0\.60/);
    await expect(h.answer(id, 'make it smaller', { budgetUsd: 5 })).rejects.toThrow(/held plan/);
    expect((await h.answer(id, 'yes', { budgetUsd: 6 })).approvedUsd).toBe(6);
  });

  it('sets the limit to the approved amount even when planning needed a budget raise', async () => {
    const { h, id, home } = await held(ESTIMATE);
    const file = join(home, 'state', 'jobs', id, 'job.json');
    await writeFile(file, JSON.stringify({ ...JSON.parse(await readFile(file, 'utf8')), budgetRaises: 1 }));
    expect(costLimitUsd(await h.answer(id, 'yes'), config)).toBe(13);
  });

  it('approves nothing when the answer is a change or the plan gives no estimate', async () => {
    const change = await held(ESTIMATE);
    expect((await change.h.answer(change.id, 'drop the cache')).approvedUsd).toBeUndefined();
    const silent = await held();
    expect(silent.events.find((e) => e.type === 'plan_hold')).not.toHaveProperty('offer');
    expect((await silent.h.answer(silent.id, 'yes')).approvedUsd).toBeUndefined();
  });
});

describe('a job under an approved amount', () => {
  const planned = { costUsd: { low: 18, high: 30 }, minutes: { low: 270, high: 450 } };
  const approved = (costUsd: number, over: Partial<Job> = {}): Job =>
    job({ agents: [agent({ costUsd, turns: 1500, runMs: 300 * 60_000 })], estimate: { costUsd: 0.69, minutes: 4, tokens: 1, basis: 'similar' }, planned, approvedUsd: 34, ...over });

  it('stops at that amount and not at the ceilings for a job nobody priced', () => {
    expect(jobBreach(approved(33), config)).toBeUndefined();
    expect(jobBreach(approved(34), config)).toEqual({ budget: 'job_cost', limit: 34, spent: 34 });
    expect(jobBreach(approved(34, { budgetRaises: 1 }), config)).toBeUndefined();
  });

  it("still stops at the daily cap, and past the plan's time", () => {
    expect(jobBreach(approved(10), config, 30)).toMatchObject({ budget: 'daily_cost' });
    expect(jobBreach({ ...approved(10), agents: [agent({ costUsd: 10, runMs: 451 * 60_000 })] }, config)).toMatchObject({ budget: 'job_minutes', limit: 450 });
  });

  it("lets the phase's own agent spend what is left, never more, and holds a helper to the default", () => {
    const cfg = { budgets: config, maxBudgetUsdPerAgent: 5 };
    expect(runLimitUsd(approved(10), 'phase', cfg)).toBe(24);
    expect(runLimitUsd(approved(33), 'phase', cfg)).toBe(1);
    expect(runLimitUsd(approved(33), 'helper', cfg)).toBe(1);
    expect(runLimitUsd(approved(10), 'helper', cfg)).toBe(5);
    expect(runLimitUsd({ ...approved(10), approvedUsd: undefined } as unknown as Job, 'phase', cfg)).toBe(5);
  });

  it("is expected to take what its plan says, not what small jobs took", () => {
    expect(expectedOf(approved(10))).toEqual({ expected: { minutes: 450, costUsd: 30, low: { minutes: 270, costUsd: 18 }, limitUsd: 34 } });
    const report = budgetReport([approved(10, { phase: 'build' })], { budgets: config, maxBudgetUsdPerAgent: 5 }, new Date());
    const spent = approved(10, { phase: 'done', agents: [agent({ costUsd: 10, endedAt: new Date(2026, 11, 2, 21).toISOString() })] });
    const summary = planDailySummary({ jobs: [spent], last: undefined, now: new Date(2026, 11, 2, 22), config });
    expect(summary?.events[0]).toMatchObject({ jobs: [{ totalUsd: 10, estimateUsd: 30 }] });
    expect(report.message).toContain('plan $18.00 to $30.00 from the build on, job ceiling $34.00');
  });
});

describe('what is not pushed', () => {
  it('counts commits that are on no remote branch, whatever branch carried them there', async () => {
    const fx = await fixture();
    expect(await unpushedBranches(fx.repo)).toBeUndefined();
    const remote = join(fx.root, 'remote.git');
    git(fx.root, 'init', '-q', '--bare', '-b', 'main', remote);
    git(fx.repo, 'remote', 'add', 'origin', remote);
    git(fx.repo, 'push', '-q', '-u', 'origin', 'main');
    git(fx.repo, 'commit', '-q', '--allow-empty', '-m', 'one');
    expect(await unpushedBranches(fx.repo)).toEqual([{ branch: 'main', commits: 1 }]);
    git(fx.repo, 'push', '-q', 'origin', 'main:feat/x');
    expect(await unpushedBranches(fx.repo)).toEqual([]);
    git(fx.repo, 'checkout', '-q', '-b', 'feat/x');
    git(fx.repo, 'commit', '-q', '--allow-empty', '-m', 'two');
    expect(await unpushedBranches(fx.repo)).toEqual([{ branch: 'feat/x', commits: 1 }]);
  });
});
