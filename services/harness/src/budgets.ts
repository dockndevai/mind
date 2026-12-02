import { jobCost, type BudgetName, type BudgetsConfig, type Job } from '@openclaw-mind/contracts';

/** A budget the job has used up: its name, the ceiling that applies now, and what was spent. */
export interface Breach {
  budget: BudgetName;
  limit: number;
  spent: number;
}

/** A user who approves a stop raises every ceiling by one more multiple of the configured value. */
export const budgetScale = (job: Pick<Job, 'budgetRaises'>): number => 1 + (job.budgetRaises ?? 0);

/** What the job's agents have spent so far, in each budget's unit. */
export function jobSpent(job: Pick<Job, 'agents'>): Record<'job_cost' | 'job_turns' | 'job_minutes', number> {
  return {
    job_cost: jobCost(job).costUsd,
    job_turns: job.agents.reduce((n, a) => n + (a.turns ?? 0), 0),
    job_minutes: job.agents.reduce((n, a) => n + (a.runMs ?? 0), 0) / 60_000,
  };
}

/**
 * The first whole-job budget that is used up, or undefined. Checked before a phase starts, so a phase that is
 * already running is never cut off by it: a run's own spending is capped by `--max-budget-usd` and its time by the
 * phase timeout.
 */
export function jobBreach(job: Pick<Job, 'agents' | 'budgetRaises'>, config: BudgetsConfig): Breach | undefined {
  const scale = budgetScale(job);
  const spent = jobSpent(job);
  const limits = { job_cost: config.jobCostUsd * scale, job_turns: config.jobTurns * scale, job_minutes: config.jobMinutes * scale } as const;
  for (const budget of ['job_cost', 'job_turns', 'job_minutes'] as const) {
    if (spent[budget] >= limits[budget]) return { budget, limit: limits[budget], spent: spent[budget] };
  }
  return undefined;
}
