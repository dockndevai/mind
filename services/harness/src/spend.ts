import type { AgentRecord, Job } from '@openclaw-mind/contracts';

/** When an agent's spend happened: when it ended, else when it started, else when its job last changed. */
export const spentAt = (job: Pick<Job, 'updatedAt'>, a: Pick<AgentRecord, 'endedAt' | 'startedAt'>): string => a.endedAt ?? a.startedAt ?? job.updatedAt;

/** Dollars every agent of every job spent at or after `sinceMs`. The one reading of spend that budgets, the summary and the cost tool share. */
export function spendSince(jobs: readonly Pick<Job, 'agents' | 'updatedAt'>[], sinceMs: number): number {
  let total = 0;
  for (const job of jobs) for (const a of job.agents) if (Date.parse(spentAt(job, a)) >= sinceMs) total += a.costUsd ?? 0;
  return total;
}

/** Midnight at the start of `at`'s local calendar day. */
export const localDayStart = (at: Date): Date => new Date(at.getFullYear(), at.getMonth(), at.getDate());

/** Midnight at the start of the Monday of `at`'s local week. */
export const localWeekStart = (at: Date): Date => new Date(at.getFullYear(), at.getMonth(), at.getDate() - ((at.getDay() + 6) % 7));

/** `at`'s local calendar date as YYYY-MM-DD. */
export const localDate = (at: Date): string => `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, '0')}-${String(at.getDate()).padStart(2, '0')}`;
