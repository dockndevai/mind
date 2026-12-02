import { budgetsConfigSchema } from '@openclaw-mind/contracts';
import { describe, expect, it } from 'vitest';
import { jobBreach, jobSpent } from '../src/budgets.js';
import { agent } from './helpers.js';

const config = budgetsConfigSchema.parse({});

describe('whole-job budgets', () => {
  it('have defaults a job does not reach by accident', () => {
    expect(config).toEqual({ jobCostUsd: 20, jobTurns: 400, jobMinutes: 240 });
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
});
