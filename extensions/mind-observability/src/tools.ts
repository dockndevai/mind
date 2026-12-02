import { isActive, jobCost, type AgentRecord, type Job } from '@openclaw-mind/contracts';
import { openAlerts, openJobs } from '@openclaw-mind/harness';
import { z } from 'zod';

/** Parses a tool's input at the boundary. The message names every bad field so the model can fix its call. */
export function parseInput<S extends z.ZodType>(schema: S, input: unknown): z.output<S> {
  const parsed = schema.safeParse(input);
  if (parsed.success) return parsed.data;
  throw new Error(`Invalid input: ${parsed.error.issues.map((i) => `${i.path.join('.') || '(input)'}: ${i.message}`).join('; ')}`);
}

export const GROUPS = ['job', 'agent', 'day'] as const;
export const costInput = z
  .object({ by: z.enum(GROUPS).optional(), sinceDays: z.number().int().min(1).max(365).optional(), job: z.string().trim().min(1).max(128).optional() })
  .strict();
export const noInput = z.object({}).strict();

const DAY_MS = 86_400_000;
const words = (s: string): string => s.replace(/[-_]+/g, ' ');
const usd = (n: number): number => Math.round(n * 10_000) / 10_000;

export interface CostRow {
  key: string;
  label?: string;
  costUsd: number;
  inputTokens: number;
  outputTokens: number;
}

/** When an agent's spend happened: when it ended, else when it started, else when its job last changed. */
const spentAt = (job: Job, a: AgentRecord): string => a.endedAt ?? a.startedAt ?? job.updatedAt;

/**
 * Cost and tokens, grouped by job, by agent or by UTC day. Spend is dated by the agent that made it, so a job that
 * ran across two days splits across both. Agents that reported nothing add nothing.
 */
export function costReport(jobs: readonly Job[], opts: { by: (typeof GROUPS)[number]; sinceMs?: number; job?: string }) {
  const rows = new Map<string, CostRow>();
  for (const job of jobs) {
    if (opts.job !== undefined && job.id !== opts.job) continue;
    for (const a of job.agents) {
      const at = spentAt(job, a);
      if (opts.sinceMs !== undefined && Date.parse(at) < opts.sinceMs) continue;
      const spend = { costUsd: a.costUsd ?? 0, inputTokens: a.inputTokens ?? 0, outputTokens: a.outputTokens ?? 0 };
      if (spend.costUsd === 0 && spend.inputTokens === 0 && spend.outputTokens === 0) continue;
      const key = opts.by === 'job' ? job.id : opts.by === 'agent' ? a.id : at.slice(0, 10);
      const row = rows.get(key) ?? { key, ...(opts.by === 'job' ? { label: job.title } : {}), costUsd: 0, inputTokens: 0, outputTokens: 0 };
      row.costUsd += spend.costUsd;
      row.inputTokens += spend.inputTokens;
      row.outputTokens += spend.outputTokens;
      rows.set(key, row);
    }
  }
  const sorted = [...rows.values()].sort((x, y) => (opts.by === 'day' ? x.key.localeCompare(y.key) : y.costUsd - x.costUsd));
  const total = sorted.reduce((s, r) => ({ costUsd: s.costUsd + r.costUsd, inputTokens: s.inputTokens + r.inputTokens, outputTokens: s.outputTokens + r.outputTokens }), { costUsd: 0, inputTokens: 0, outputTokens: 0 });
  return { rows: sorted.map((r) => ({ ...r, costUsd: usd(r.costUsd) })), total: { ...total, costUsd: usd(total.costUsd) } };
}

export async function cost(home: string, input: unknown, now: () => number = Date.now) {
  const { by = 'job', sinceDays, job } = parseInput(costInput, input);
  const { jobs } = await openJobs(home).list();
  if (job !== undefined && !jobs.some((j) => j.id === job)) throw new Error(`No job ${job}.`);
  const report = costReport(jobs, { by, ...(sinceDays === undefined ? {} : { sinceMs: now() - sinceDays * DAY_MS }), ...(job === undefined ? {} : { job }) });
  const scope = [job === undefined ? 'all jobs' : `job ${job}`, sinceDays === undefined ? 'all time' : `last ${sinceDays} day${sinceDays === 1 ? '' : 's'}`].join(', ');
  return {
    by,
    ...report,
    message:
      report.rows.length === 0
        ? `No spend recorded (${scope}).`
        : `$${report.total.costUsd.toFixed(2)} across ${report.rows.length} ${by}${report.rows.length === 1 ? '' : 's'} (${scope}), ${report.total.inputTokens} input and ${report.total.outputTokens} output tokens.`,
  };
}

/** What each live agent is doing, which jobs wait on the user, and what is queued. Read from job records alone. */
export function nowReport(jobs: readonly Job[], alerts: readonly { subject: string; kind: string; message: string }[], nowMs: number) {
  const working = jobs
    .filter((j) => isActive(j.phase) && j.phase !== 'intake')
    .flatMap((j) => {
      const spent = jobCost(j).costUsd;
      return j.agents
        .filter((a) => a.status === 'running')
        .map((a) => ({
          job: j.id,
          jobTitle: j.title,
          agent: a.id,
          role: words(a.role),
          phase: words(a.phase),
          minutes: Math.max(0, Math.round((nowMs - Date.parse(a.startedAt ?? j.updatedAt)) / 60_000)),
          ...(spent > 0 ? { jobCostUsd: usd(spent) } : {}),
        }));
    });
  const waiting = jobs.filter((j) => j.phase === 'need_human').map((j) => ({ job: j.id, jobTitle: j.title, reason: j.park?.reason ?? 'unknown' }));
  const queued = jobs.filter((j) => j.phase === 'queued').map((j) => ({ job: j.id, jobTitle: j.title, project: j.project }));
  const lines = [
    ...working.map((w) => `${w.agent} (${w.role}) is in ${w.phase} on "${w.jobTitle}" (${w.job}), ${w.minutes} min.`),
    ...waiting.map((w) => `Job ${w.job} "${w.jobTitle}" waits for the user: ${w.reason}`),
  ];
  return {
    working,
    waitingForUser: waiting,
    queued,
    alerts: alerts.map((a) => ({ subject: a.subject, kind: a.kind, message: a.message })),
    message: lines.length === 0 ? `Nobody is working right now. ${queued.length} queued.` : `${lines.join(' ')} ${queued.length} queued.`,
  };
}

export async function whoIsDoingWhat(home: string, input: unknown, now: () => number = Date.now) {
  parseInput(noInput, input);
  const [{ jobs }, alerts] = await Promise.all([openJobs(home).list(), openAlerts(home).active()]);
  return nowReport(jobs, alerts, now());
}
