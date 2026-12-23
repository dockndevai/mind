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

/** The most the job's own spend may reach relative to its estimate, or undefined when the check does not apply: it is off, or the job has no estimate worth comparing with. */
export function overEstimateLimit(job: Pick<Job, 'estimate' | 'budgetRaises'>, config: Pick<BudgetsConfig, 'overEstimateFactor' | 'overEstimateMinUsd'>): number | undefined {
  const e = job.estimate;
  if (e === undefined || e.basis === 'defaults' || e.costUsd <= 0 || config.overEstimateFactor <= 0) return undefined;
  return Math.round(Math.max(e.costUsd * config.overEstimateFactor, config.overEstimateMinUsd) * budgetScale(job) * 1e6) / 1e6;
}

/**
 * The first budget that is used up, or undefined. Checked before a phase starts, so a phase that is already running
 * is never cut off by it: a run's own spending is capped by `--max-budget-usd` and its time by the phase timeout.
 * `dailySpentUsd` is what every job spent today; the daily cap is shared, but each job's own approvals raise only its
 * own allowance.
 */
export function jobBreach(job: Pick<Job, 'agents' | 'budgetRaises' | 'estimate'>, config: BudgetsConfig, dailySpentUsd = 0): Breach | undefined {
  const scale = budgetScale(job);
  const spent = jobSpent(job);
  const limits = { job_cost: config.jobCostUsd * scale, job_turns: config.jobTurns * scale, job_minutes: config.jobMinutes * scale } as const;
  for (const budget of ['job_cost', 'job_turns', 'job_minutes'] as const) {
    if (spent[budget] >= limits[budget]) return { budget, limit: limits[budget], spent: spent[budget] };
  }
  const overEstimate = overEstimateLimit(job, config);
  if (overEstimate !== undefined && spent.job_cost >= overEstimate) return { budget: 'over_estimate', limit: overEstimate, spent: spent.job_cost };
  const daily = config.dailyCostUsd * scale;
  if (dailySpentUsd >= daily) return { budget: 'daily_cost', limit: daily, spent: dailySpentUsd };
  return undefined;
}
