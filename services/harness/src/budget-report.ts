import { isTerminal, type BudgetsConfig, type Job, type PlanEstimate } from '@openclaw-mind/contracts';
import { budgetScale, jobSpent, overEstimateLimit } from './budgets.js';
import { readHarnessConfig } from './files.js';
import { localDate, localDayStart, localWeekStart, spendSince } from './spend.js';
import { openJobs } from './store.js';

const usd = (n: number): number => Math.round(n * 100) / 100;
const money = (n: number): string => `$${n.toFixed(2)}`;

/** One job still in flight, with what it has spent against what holds it. */
export interface BudgetJobRow {
  job: string;
  title: string;
  phase: string;
  spentUsd: number;
  /** The estimate stored at creation, when it rests on history. */
  estimateUsd?: number;
  /** What the over-estimate check holds it to now (raises included), when the check applies. */
  estimateCeilingUsd?: number;
  /** What the job's own plan expects from the build on, when it says. */
  planned?: PlanEstimate;
  /** The whole-job cost ceiling now (raises included): what the user approved with the plan, or the configured one. */
  costCeilingUsd: number;
  turns: number;
  minutes: number;
  /** Times the user raised this job's ceilings. */
  raises: number;
  /** Set when the job waits for the user on a budget: the park's reason. */
  parked?: string;
}

/** What `mind_budget` and `mind budget` show. Read-only: nothing here changes a limit. */
export interface BudgetReport {
  date: string;
  today: { spentUsd: number; capUsd: number };
  week: { since: string; spentUsd: number };
  jobs: BudgetJobRow[];
  limits: BudgetsConfig & { maxBudgetUsdPerAgent: number };
  message: string;
}

/** The report for a moment, from job records and `harness.json` alone. */
export function budgetReport(jobs: readonly Job[], config: { budgets: BudgetsConfig; maxBudgetUsdPerAgent: number }, at: Date): BudgetReport {
  const b = config.budgets;
  const rows: BudgetJobRow[] = jobs
    .filter((j) => !isTerminal(j.phase))
    .map((j) => {
      const spent = jobSpent(j);
      const ceiling = overEstimateLimit(j, b);
      const onBudget = j.phase === 'need_human' && j.park?.kind === 'budget_exceeded';
      return {
        job: j.id,
        title: j.title,
        phase: j.phase,
        spentUsd: usd(spent.job_cost),
        ...(j.estimate === undefined || j.estimate.basis === 'defaults' ? {} : { estimateUsd: usd(j.estimate.costUsd) }),
        ...(ceiling === undefined ? {} : { estimateCeilingUsd: usd(ceiling) }),
        ...(j.planned === undefined ? {} : { planned: j.planned }),
        costCeilingUsd: usd((j.approvedUsd ?? b.jobCostUsd) * budgetScale(j)),
        turns: spent.job_turns,
        minutes: Math.round(spent.job_minutes),
        raises: j.budgetRaises ?? 0,
        ...(onBudget && j.park !== undefined ? { parked: j.park.reason } : {}),
      };
    })
    .sort((x, y) => y.spentUsd - x.spentUsd);
  const todayUsd = usd(spendSince(jobs, localDayStart(at).getTime()));
  const weekStart = localWeekStart(at);
  const weekUsd = usd(spendSince(jobs, weekStart.getTime()));
  const report: Omit<BudgetReport, 'message'> = {
    date: localDate(at),
    today: { spentUsd: todayUsd, capUsd: b.dailyCostUsd },
    week: { since: localDate(weekStart), spentUsd: weekUsd },
    jobs: rows,
    limits: { ...b, maxBudgetUsdPerAgent: config.maxBudgetUsdPerAgent },
  };
  return { ...report, message: renderBudgetReport(report) };
}

/** The report as lines a person reads, for the CLI and for the persona to relay. */
export function renderBudgetReport(r: Omit<BudgetReport, 'message'>): string {
  const l = r.limits;
  const lines = [
    `Today (${r.date}): ${money(r.today.spentUsd)} of the ${money(r.today.capUsd)} daily cap.`,
    `Week since ${r.week.since}: ${money(r.week.spentUsd)}.`,
    r.jobs.length === 0 ? 'No job is in flight.' : 'Jobs in flight:',
    ...r.jobs.map((j) => {
      const estimate = j.planned !== undefined ? `plan ${money(j.planned.costUsd.low)} to ${money(j.planned.costUsd.high)} from the build on${j.estimateCeilingUsd === undefined ? '' : `, over-estimate cap ${money(j.estimateCeilingUsd)}`}` : j.estimateUsd === undefined ? 'no estimate' : `estimate ${money(j.estimateUsd)}${j.estimateCeilingUsd === undefined ? '' : `, over-estimate cap ${money(j.estimateCeilingUsd)}`}`;
      return `  ${j.job} (${j.phase}): ${money(j.spentUsd)} spent, ${estimate}, job ceiling ${money(j.costCeilingUsd)}${j.raises > 0 ? ` (raised ${j.raises}x)` : ''}.${j.parked === undefined ? '' : ` Parked: ${j.parked}. Only the user's "approve" continues it.`}`;
    }),
    `Limits: job ${money(l.jobCostUsd)}, ${l.jobTurns} turns, ${l.jobMinutes} min; daily ${money(l.dailyCostUsd)}; ${l.overEstimateFactor === 0 ? 'no over-estimate cap' : `${l.overEstimateFactor}x the estimate (at least ${money(l.overEstimateMinUsd)})`}; per agent run ${money(l.maxBudgetUsdPerAgent)}; daily summary ${l.dailySummaryHour === null ? 'off' : `at ${String(l.dailySummaryHour).padStart(2, '0')}:00`}.`,
  ];
  return lines.join('\n');
}

/** Reads the jobs and config under a MIND home and reports. */
export async function readBudgetReport(home: string, at: Date = new Date()): Promise<BudgetReport> {
  const [{ jobs }, config] = await Promise.all([openJobs(home).list(), readHarnessConfig(home)]);
  return budgetReport(jobs, config, at);
}
