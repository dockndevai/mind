import { budgetsConfigSchema } from '@openclaw-mind/contracts';
import { describe, expect, it } from 'vitest';
import { jobBreach, jobSpent } from '../src/budgets.js';
import { agent } from './helpers.js';

const config = budgetsConfigSchema.parse({});

describe('whole-job budgets', () => {
  it('have defaults a job does not reach by accident', () => {
    expect(config).toEqual({ jobCostUsd: 20, jobTurns: 400, jobMinutes: 240, overEstimateFactor: 1.5, overEstimateMinUsd: 5, dailyCostUsd: 30, dailySummaryHour: 21 });
  });

  it('adds up what every agent and attempt spent', () => {
    const agents = [agent({ costUsd: 1.5, turns: 10, runMs: 60_000 }), agent({ id: 'b', costUsd: 0.5, runMs: 120_000 })];
    expect(jobSpent({ agents })).toEqual({ job_cost: 2, job_turns: 10, job_minutes: 3 });
  });

  it('reports the first budget used up, at its raised ceiling', () => {
    const agents = [agent({ costUsd: 21, turns: 900, runMs: 0 })];
    expect(jobBreach({ agents }, config)).toEqual({ budget: 'job_cost', limit: 20, spent: 21 });
    expect(jobBreach({ agents, budgetRaises: 1 }, config)).toEqual({ budget: 'job_turns', limit: 800, spent: 900 });
  });

  it('holds a job to its estimate times the factor, and raises that with each approval', () => {
    const agents = [agent({ costUsd: 9, runMs: 0 })];
    const estimate = { costUsd: 6, minutes: 30, tokens: 1, basis: 'project' as const };
    expect(jobBreach({ agents, estimate }, config)).toEqual({ budget: 'over_estimate', limit: 9, spent: 9 });
    expect(jobBreach({ agents: [agent({ costUsd: 8.9 })], estimate }, config)).toBeUndefined();
    expect(jobBreach({ agents, estimate, budgetRaises: 1 }, config)).toBeUndefined();
  });

  it('does not stop a job over an estimate of cents until it has spent the minimum', () => {
    const estimate = { costUsd: 0.48, minutes: 4, tokens: 1, basis: 'type' as const };
    expect(jobBreach({ agents: [agent({ costUsd: 4.9 })], estimate }, config)).toBeUndefined();
    expect(jobBreach({ agents: [agent({ costUsd: 5 })], estimate }, config)).toEqual({ budget: 'over_estimate', limit: 5, spent: 5 });
    expect(jobBreach({ agents: [agent({ costUsd: 5 })], estimate, budgetRaises: 1 }, config)).toBeUndefined();
  });

  it('skips the estimate check for a job with no estimate, one from defaults, or a factor of 0', () => {
    const agents = [agent({ costUsd: 19 })];
    expect(jobBreach({ agents }, config)).toBeUndefined();
    expect(jobBreach({ agents, estimate: { costUsd: 1, minutes: 1, tokens: 1, basis: 'defaults' } }, config)).toBeUndefined();
    expect(jobBreach({ agents, estimate: { costUsd: 1, minutes: 1, tokens: 1, basis: 'type' } }, { ...config, overEstimateFactor: 0 })).toBeUndefined();
  });

  it('stops a job once all jobs have spent the daily cap, and each approval lifts only that job', () => {
    const job = { agents: [agent({ costUsd: 1 })] };
    expect(jobBreach(job, config, 29.99)).toBeUndefined();
    expect(jobBreach(job, config, 30)).toEqual({ budget: 'daily_cost', limit: 30, spent: 30 });
    expect(jobBreach({ ...job, budgetRaises: 1 }, config, 30)).toBeUndefined();
  });
});
