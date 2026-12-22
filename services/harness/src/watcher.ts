import { isActive, type Job, type RunRecord, type UserEvent, type WatcherConfig } from '@openclaw-mind/contracts';
import { failingRoles, openMemory, readJsonFile, writeJsonAtomic, type Failing } from '@openclaw-mind/memory';
import { mkdir, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { bootedAt } from './awake.js';
import { dailySummaryStateSchema, planDailySummary } from './daily-summary.js';
import { digestStateSchema, planDigest } from './digest.js';
import { currentEvents } from './events.js';
import { paths, readHarnessConfig } from './files.js';
import type { Harness } from './harness.js';
import { openSchedules, type ScheduleLaunchers } from './schedules.js';
import { isStopped } from './stop.js';

/** What the sweep saw about one job's agents. Gathered by the adapter, so `detect` stays pure. */
export interface Observation {
  job: Job;
  /** Whether each running agent's pid answers. */
  alive: Record<string, boolean>;
  /** Milliseconds since the epoch of each running agent's last sign of life: its log, or its start. */
  lastActivity: Record<string, number>;
}

export interface Finding {
  /** A job id, or `role:<name>`. */
  subject: string;
  kind: string;
  message: string;
  job?: string;
  /** For `dead_agent`: the agent to mark lost. */
  agentId?: string;
}

const minutes = (ms: number): number => Math.floor(ms / 60_000);

/** When the job entered its present phase. */
export const phaseSince = (job: Job): number => Date.parse(job.history.findLast((h) => h.to === job.phase)?.at ?? job.createdAt);

/**
 * ARCHITECTURE: The watcher. Every check the sweep makes, as a function of what it observed and the clock.
 * Stalls need an active phase: a job parked for the user or waiting in the queue is not stalled.
 */
export function detect(input: { observations: readonly Observation[]; failing: readonly Failing[]; now: number; config: WatcherConfig }): Finding[] {
  const { now, config } = input;
  const out: Finding[] = [];
  for (const { job, alive, lastActivity } of input.observations) {
    if (!isActive(job.phase) || job.phase === 'intake') continue;
    const stalled = minutes(now - phaseSince(job));
    const where = `job ${job.id} (${job.title}) has been in ${job.phase} for ${stalled} minutes`;
    if (stalled >= config.stallWarnMinutes) out.push({ subject: job.id, kind: 'stall_warn', message: where, job: job.id });
    if (stalled >= config.stallEscalateMinutes) out.push({ subject: job.id, kind: 'stall_escalate', message: `${where}. It needs a person to look at it.`, job: job.id });
    for (const a of job.agents.filter((x) => x.status === 'running' && x.pid !== undefined)) {
      const quiet = now - (lastActivity[a.id] ?? Date.parse(a.startedAt ?? job.updatedAt));
      if (alive[a.id] === false && quiet >= config.deadPidGraceMinutes * 60_000) {
        out.push({ subject: job.id, kind: `dead_agent:${a.id}`, message: `${a.id} on job ${job.id} is gone: its process ${a.pid} no longer runs and its log has been quiet for ${minutes(quiet)} minutes`, job: job.id, agentId: a.id });
      }
    }
  }
  for (const f of input.failing) {
    out.push({ subject: `role:${f.name}`, kind: 'failing_role', message: `role ${f.name} failed ${f.failed} of its last ${f.total} jobs (${Math.round(f.rate * 100)}%)` });
  }
  return out;
}

/** Whether a process exists. EPERM means it exists but belongs to someone else. */
export function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

export interface SweepReport {
  at: string;
  /** Alerts raised by this sweep. */
  raised: Finding[];
  /** The kill switch is thrown: the sweep detected nothing, recovered nothing and launched nothing. */
  stopped: boolean;
  /** Jobs the sweep started from the queue. */
  promoted: string[];
  /** Agents the sweep marked lost. */
  lost: string[];
  /** Jobs the sweep resumed after their agents died, as `job/agent`. */
  recovered: string[];
  /** Jobs whose worktrees the sweep removed because the job ended more than `pruneWorktreesAfterDays` ago. */
  pruned: string[];
  /** Jobs the sweep started a runner for: promoted from the queue, or working with nobody running them. */
  launched: string[];
  /** Scheduled runs the sweep fired or skipped (ARCHITECTURE: Schedules). */
  scheduled: RunRecord[];
  /**
   * What the user should hear about after this sweep: jobs parked for them, jobs that just ended, and the stall
   * and dead-agent alerts that are open. It is everything current, not only what is new, so the caller sends each
   * through the dispatcher, which sends an event once. A digest is there only when one is due, and is the one thing
   * that is not current state: the sweep records it as sent, so a digest whose send fails is not retried before the next is due.
   */
  events: UserEvent[];
  text: string;
}

/** The watcher's detecting half (ADR-0012): code, no tokens, nothing to argue with. */
export function openWatcher(opts: {
  home: string;
  harness: Harness;
  now?: () => Date;
  isAlive?: (pid: number) => boolean;
  /** Seconds the machine has been up. Tests say; defaults to the system's. */
  uptimeSeconds?: () => number;
  /**
   * Starts the process that runs a job (`mind job run <id>`, detached), the same way a job started from chat is run.
   * Without it the sweep promotes jobs and leaves running them to someone else.
   */
  launch?: (jobId: string) => void | Promise<void>;
  /**
   * How a due schedule starts its agent turn or command, detached. Without it the sweep fires no schedules.
   * A job a schedule creates is started by `launch` in the same sweep, so these need no job launcher.
   */
  schedules?: Omit<ScheduleLaunchers, 'job'>;
  /** Whether the machine is awake for more than a moment. While it is not, due schedules wait: the first sweep after it wakes fires the latest slot. */
  awake?: () => Promise<boolean>;
}) {
  const { home, harness } = opts;
  const now = opts.now ?? ((): Date => new Date());
  const isAlive = opts.isAlive ?? pidAlive;
  const p = paths(home);

  async function observe(job: Job): Promise<Observation> {
    const alive: Record<string, boolean> = {};
    const lastActivity: Record<string, number> = {};
    const booted = bootedAt(now().getTime(), opts.uptimeSeconds?.());
    for (const a of job.agents.filter((x) => x.status === 'running' && x.pid !== undefined)) {
      // A pid from before the last boot is dead, even when a new process has the number.
      alive[a.id] = isAlive(a.pid as number) && Date.parse(a.startedAt ?? job.updatedAt) >= booted;
      const log = await stat(join(p.jobDir(job.id), 'logs', `${a.id}.log`)).then((s) => s.mtimeMs, () => 0);
      lastActivity[a.id] = Math.max(log, Date.parse(a.startedAt ?? job.updatedAt));
    }
    return { job, alive, lastActivity };
  }

  async function sweep(at: Date = now()): Promise<SweepReport> {
    const harnessConfig = await readHarnessConfig(home);
    const config = harnessConfig.watcher;
    const { jobs: all } = await harness.jobs.list();
    const { entries } = await openMemory(home).ledger.read();
    // A job on a remote worker is the worker's to watch. Its alerts and its end arrive in the worker's reports (ADR-0019).
    const stopped = await isStopped(home);
    // While stopped nothing runs on purpose, so there is no stall to find, no dead agent to recover and no runner to start.
    const live = stopped ? [] : all.filter((j) => j.worker === undefined && isActive(j.phase) && j.phase !== 'intake');
    const found = detect({ observations: await Promise.all(live.map(observe)), failing: failingRoles(entries), now: at.getTime(), config });

    // A job whose agents died is resumed, up to the limit. Only what cannot be resumed is marked lost and alerted.
    const recovered: string[] = [];
    const resumed = new Set<Finding>();
    const parkNotes = new Map<string, string>();
    const dead = found.filter((x) => x.agentId !== undefined && x.job !== undefined);
    for (const jobId of new Set(dead.map((f) => f.job as string))) {
      const mine = dead.filter((f) => f.job === jobId);
      const result = await harness.recover(jobId, { agentIds: mine.map((f) => f.agentId as string) });
      if (result.outcome === 'resumed') {
        for (const f of mine) {
          resumed.add(f);
          recovered.push(`${jobId}/${f.agentId}`);
        }
      } else if (result.outcome === 'exhausted') parkNotes.set(jobId, result.note);
    }
    const lost: string[] = [];
    for (const f of dead.filter((x) => !resumed.has(x))) {
      const note = parkNotes.get(f.job as string);
      await harness.commit(f.job as string, { type: 'agent_lost', agentId: f.agentId as string, ...(note === undefined ? {} : { note }) });
      lost.push(`${f.job}/${f.agentId}`);
    }
    const raised: Finding[] = [];
    for (const f of found.filter((x) => !resumed.has(x))) if (await harness.alerts.raise({ subject: f.subject, kind: f.kind, message: f.message, ...(f.job === undefined ? {} : { job: f.job }) })) raised.push(f);

    const open = await harness.alerts.active();
    const present = new Set(found.map((f) => `${f.subject}\u0000${f.kind}`));
    const phaseOf = new Map(all.map((j) => [j.id, j.phase]));
    for (const a of open) {
      const phase = phaseOf.get(a.subject);
      const ended = phase === 'done' || phase === 'cancelled';
      // A stall or a failing role clears when the condition ends. Everything else waits for the job to end.
      const conditional = a.kind.startsWith('stall_') || a.kind === 'failing_role';
      if (ended || (conditional && !present.has(`${a.subject}\u0000${a.kind}`))) await harness.alerts.clear(a.subject, [a.kind]);
    }

    // A request answered while no process was watching still moves its job on.
    await harness.resumeApproved();

    const promoted: string[] = [];
    for (const project of new Set(all.filter((j) => j.worker === undefined && (j.phase === 'queued' || j.phase === 'intake')).map((j) => j.project))) promoted.push(...(await harness.promote(project)));

    // Due schedules, before the launch pass below so a job one creates starts in this sweep. A schedule that fails never fails the sweep.
    const scheduled: RunRecord[] = [];
    const scheduleEvents: UserEvent[] = [];
    let scheduleFailed: string | undefined;
    if (opts.schedules !== undefined && (opts.awake === undefined || (await opts.awake()))) {
      try {
        const r = await openSchedules({ home, harness, launch: opts.schedules, now: () => at }).sweep(at);
        scheduled.push(...r.fired);
        scheduleEvents.push(...r.events);
      } catch (e) {
        scheduleFailed = e instanceof Error ? e.message : String(e);
      }
    }

    const launched: string[] = [];
    if (opts.launch !== undefined && !stopped) {
      for (const job of (await harness.jobs.list()).jobs) {
        if (job.worker !== undefined || !isActive(job.phase) || job.phase === 'intake' || job.agents.some((a) => a.status === 'running') || (await harness.runnerOf(job.id)) !== undefined) continue;
        await opts.launch(job.id);
        launched.push(job.id);
      }
    }

    // Worktrees of jobs that ended long ago. Branches and job directories stay, and a running or parked job is never touched.
    const pruned: string[] = [];
    let pruneFailed: string | undefined;
    try {
      pruned.push(...(await harness.prune({ olderThanDays: harnessConfig.pruneWorktreesAfterDays, apply: true })).map((x) => x.job));
    } catch (e) {
      pruneFailed = e instanceof Error ? e.message : String(e);
    }

    const after = (await harness.jobs.list()).jobs;
    const stillOpen = await harness.alerts.active();
    const text = renderReport({ at, stopped, jobs: after, raised, promoted, lost, recovered, launched, pruned, pruneFailed, scheduled, scheduleFailed, open: stillOpen });
    await mkdir(dirname(p.report), { recursive: true });
    await writeFile(p.report, text);
    const events = [...(await currentEvents(home, after, stillOpen, at)), ...scheduleEvents];
    // The digest keeps the user posted while work runs. `quiet` leaves it out, and its clock stands still.
    if (harnessConfig.notify.progress === 'checkpoints') {
      const digest = await planDigest({ home, jobs: after, last: (await readJsonFile(p.digest, digestStateSchema.nullable(), null)) ?? undefined, now: at, config: harnessConfig.notify });
      if (digest !== undefined) {
        events.push(...digest.events);
        await writeJsonAtomic(p.digest, digest.state);
      }
    }
    // Once a local day, at or after `dailySummaryHour`, what was spent. Independent of `notify.progress`: it is the user's cost view, not a progress report.
    const summary = planDailySummary({ jobs: after, last: (await readJsonFile(p.dailySummary, dailySummaryStateSchema.nullable(), null)) ?? undefined, now: at, config: harnessConfig.budgets });
    if (summary !== undefined) {
      events.push(...summary.events);
      await writeJsonAtomic(p.dailySummary, summary.state);
    }
    return { at: at.toISOString(), stopped, raised, promoted, lost, recovered, pruned, launched, scheduled, events, text };
  }

  return { sweep };
}
export type Watcher = ReturnType<typeof openWatcher>;

function renderReport(r: { at: Date; stopped: boolean; jobs: readonly Job[]; raised: readonly Finding[]; promoted: readonly string[]; lost: readonly string[]; recovered: readonly string[]; launched: readonly string[]; pruned: readonly string[]; pruneFailed: string | undefined; scheduled: readonly RunRecord[]; scheduleFailed: string | undefined; open: readonly { subject: string; kind: string; message: string }[] }): string {
  const count = (f: (j: Job) => boolean): number => r.jobs.filter(f).length;
  const lines = [
    `MIND watcher sweep at ${r.at.toISOString()}`,
    `Jobs: ${count((j) => isActive(j.phase))} active, ${count((j) => j.phase === 'queued')} queued, ${count((j) => j.phase === 'need_human')} waiting for you`,
  ];
  if (r.stopped) lines.splice(1, 0, 'MIND IS STOPPED: nothing starts, recovers or resumes until "mind resume".');
  for (const j of r.jobs.filter((x) => isActive(x.phase))) lines.push(`  ${j.id} ${j.phase}: ${j.title} (${minutes(r.at.getTime() - phaseSince(j))} minutes in phase)`);
  for (const j of r.jobs.filter((x) => x.phase === 'need_human')) lines.push(`  ${j.id} needs you: ${j.park?.reason ?? 'unknown'}`);
  if (r.promoted.length > 0) lines.push('', `Started from the queue: ${r.promoted.join(', ')}`);
  if (r.launched.length > 0) lines.push('', `Started a runner for: ${r.launched.join(', ')}`);
  if (r.recovered.length > 0) lines.push('', `Resumed after the agent died: ${r.recovered.join(', ')}`);
  if (r.lost.length > 0) lines.push('', `Marked lost: ${r.lost.join(', ')}`);
  if (r.pruned.length > 0) lines.push('', `Removed the worktrees of finished jobs: ${r.pruned.join(', ')}`);
  if (r.pruneFailed !== undefined) lines.push('', `Could not remove old worktrees: ${r.pruneFailed}`);
  if (r.scheduled.length > 0) lines.push('', 'Scheduled runs:', ...r.scheduled.map((x) => `  ${x.scheduleId} (${x.slot}): ${x.outcome}, ${x.detail}`));
  if (r.scheduleFailed !== undefined) lines.push('', `Could not check the schedules: ${r.scheduleFailed}`);
  lines.push('', r.raised.length === 0 ? 'No new alerts.' : 'New alerts:', ...r.raised.map((a) => `  [${a.kind}] ${a.message}`));
  const known = r.open.filter((o) => !r.raised.some((n) => n.subject === o.subject && n.kind === o.kind));
  if (known.length > 0) lines.push('', 'Still open:', ...known.map((a) => `  [${a.kind}] ${a.message}`));
  return `${lines.join('\n')}\n`;
}
