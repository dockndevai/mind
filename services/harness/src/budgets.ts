import { jobCost, type AgentRecord, type BudgetName, type BudgetsConfig, type Job } from '@openclaw-mind/contracts';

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
 * What approving the job's held plan lets the whole job spend: what it has spent so far plus the top of the plan's own
 * range, in whole dollars, and never less than the over-estimate floor. Undefined when the plan gave no estimate.
 */
export function planLimitUsd(job: Pick<Job, 'agents' | 'planned'>, config: Pick<BudgetsConfig, 'overEstimateMinUsd'>): number | undefined {
  return job.planned === undefined ? undefined : Math.ceil(Math.max(jobCost(job).costUsd + job.planned.costUsd.high, config.overEstimateMinUsd));
}

/** The dollars the whole job may spend before it parks, whichever ceiling comes first. */
export function costLimitUsd(job: Pick<Job, 'approvedUsd' | 'estimate' | 'budgetRaises'>, config: BudgetsConfig): number {
  if (job.approvedUsd !== undefined) return job.approvedUsd * budgetScale(job);
  return Math.min(config.jobCostUsd * budgetScale(job), overEstimateLimit(job, config) ?? Infinity);
}

/**
 * The dollars one run may spend. Under an approved plan no run may pass what is left of the approval. The phase's own
 * agent may use all of it, so a long build is not stopped at the default for every run. Helpers run side by side, so each
 * also keeps to the default.
 */
export function runLimitUsd(job: Pick<Job, 'agents' | 'approvedUsd' | 'estimate' | 'budgetRaises'>, kind: AgentRecord['kind'], config: { budgets: BudgetsConfig; maxBudgetUsdPerAgent: number }): number {
  const usual = config.maxBudgetUsdPerAgent * budgetScale(job);
  if (job.approvedUsd === undefined) return usual;
  const left = Math.max(0.01, costLimitUsd(job, config.budgets) - jobCost(job).costUsd);
  return kind === 'phase' ? left : Math.min(usual, left);
}

/** The most the job's own spend may reach relative to its estimate, or undefined when the check does not apply: it is off, the user approved an amount, or the job has no estimate worth comparing with. */
export function overEstimateLimit(job: Pick<Job, 'approvedUsd' | 'estimate' | 'budgetRaises'>, config: Pick<BudgetsConfig, 'overEstimateFactor' | 'overEstimateMinUsd'>): number | undefined {
  const e = job.estimate;
  if (job.approvedUsd !== undefined || e === undefined || e.basis === 'defaults' || e.costUsd <= 0 || config.overEstimateFactor <= 0) return undefined;
  return Math.round(Math.max(e.costUsd * config.overEstimateFactor, config.overEstimateMinUsd) * budgetScale(job) * 1e6) / 1e6;
}

/**
 * The first budget that is used up, or undefined. Checked before a phase starts, so a phase that is already running
 * is never cut off by it: a run's own spending is capped by `--max-budget-usd` and its time by the phase timeout.
 * `dailySpentUsd` is what every job spent today; the daily cap is shared, but each job's own approvals raise only its
 * own allowance.
 */
export function jobBreach(job: Pick<Job, 'agents' | 'approvedUsd' | 'budgetRaises' | 'estimate' | 'planned'>, config: BudgetsConfig, dailySpentUsd = 0): Breach | undefined {
  const scale = budgetScale(job);
  const spent = jobSpent(job);
  const approved = job.approvedUsd !== undefined;
  // Turns only stand in for money, so an amount the user approved takes their place. Time stays a limit of its own.
  const limits = {
    job_cost: (job.approvedUsd ?? config.jobCostUsd) * scale,
    job_turns: approved ? Infinity : config.jobTurns * scale,
    job_minutes: Math.max(config.jobMinutes, approved ? (job.planned?.minutes.high ?? 0) : 0) * scale,
  } as const;
  for (const budget of ['job_cost', 'job_turns', 'job_minutes'] as const) {
    if (spent[budget] >= limits[budget]) return { budget, limit: limits[budget], spent: spent[budget] };
  }
  const overEstimate = overEstimateLimit(job, config);
  if (overEstimate !== undefined && spent.job_cost >= overEstimate) return { budget: 'over_estimate', limit: overEstimate, spent: spent.job_cost };
  const daily = config.dailyCostUsd * scale;
  if (dailySpentUsd >= daily) return { budget: 'daily_cost', limit: daily, spent: dailySpentUsd };
  return undefined;
}
