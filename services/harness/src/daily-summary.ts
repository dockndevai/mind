import { isTerminal, jobCost, type BudgetsConfig, type DailySummaryJob, type Job, type UserEvent } from '@openclaw-mind/contracts';
import { z } from 'zod';
import { localDate, localDayStart, localWeekStart, spentAt, spendSince } from './spend.js';

/** `state/watcher/daily-summary.json`: the local date the last summary was sent for. */
export const dailySummaryStateSchema = z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) });
export type DailySummaryState = z.infer<typeof dailySummaryStateSchema>;

const usd = (n: number): number => Math.round(n * 100) / 100;

/** What one job spent at or after `sinceMs`. */
const spentSinceMs = (job: Job, sinceMs: number): number => job.agents.reduce((n, a) => (Date.parse(spentAt(job, a)) >= sinceMs ? n + (a.costUsd ?? 0) : n), 0);

/**
 * ARCHITECTURE: Budgets. The day's spend summary, due once per local date at or after `dailySummaryHour`. Returns the
 * event to send and the state to remember, or nothing when it is off, not yet the hour, already sent for this date, or
 * there is nothing to say (no spend today and no job parked on a budget; the date is still recorded).
 */
export function planDailySummary(input: { jobs: readonly Job[]; last: DailySummaryState | undefined; now: Date; config: Pick<BudgetsConfig, 'dailySummaryHour' | 'dailyCostUsd'> }): { events: UserEvent[]; state: DailySummaryState } | undefined {
  const { now, config } = input;
  const hour = config.dailySummaryHour;
  const date = localDate(now);
  if (hour === null || now.getHours() < hour || input.last?.date === date) return undefined;
  const state = { date };
  const dayStart = localDayStart(now).getTime();
  const todayUsd = spendSince(input.jobs, dayStart);
  const rows = input.jobs
    .map((j): DailySummaryJob => ({ job: j.id, title: j.title, todayUsd: usd(spentSinceMs(j, dayStart)), totalUsd: usd(jobCost(j).costUsd), ...(j.planned !== undefined ? { estimateUsd: usd(j.planned.costUsd.high) } : j.estimate === undefined || j.estimate.basis === 'defaults' ? {} : { estimateUsd: usd(j.estimate.costUsd) }) }))
    .filter((r) => r.todayUsd > 0)
    .sort((a, b) => b.todayUsd - a.todayUsd);
  const parked = input.jobs.filter((j) => !isTerminal(j.phase) && j.phase === 'need_human' && j.park?.kind === 'budget_exceeded');
  const speaker = rows[0]?.job ?? parked[0]?.id;
  if (speaker === undefined) return { events: [], state };
  const event: UserEvent = {
    type: 'daily_summary',
    job: speaker,
    date,
    todayUsd: usd(todayUsd),
    capUsd: config.dailyCostUsd,
    weekUsd: usd(spendSince(input.jobs, localWeekStart(now).getTime())),
    jobs: rows,
    parkedOnBudget: parked.map((j) => ({ job: j.id, title: j.title, reason: j.park?.reason ?? 'a budget ran out' })),
    at: now.toISOString(),
  };
  return { events: [event], state };
}
