import { openRoster, withLock } from '@openclaw-mind/agents';
import {
  CONFIG_FILE_NAME,
  commandArgs,
  isActive,
  isTerminal,
  latestDue,
  mindConfigSchema,
  newScheduleSchema,
  nextRun,
  parseCadence,
  runRecordSchema,
  scheduleUpdateSchema,
  schedulesFileSchema,
  MAX_SCHEDULES,
  type Cadence,
  type Job,
  type JobAction,
  type RunRecord,
  type Schedule,
  type ScheduleCommandName,
  type ScheduleNews,
  type UserEvent,
} from '@openclaw-mind/contracts';
import { appendJsonl, readJsonFile, readJsonl, writeJsonAtomic } from '@openclaw-mind/memory';
import { randomBytes } from 'node:crypto';
import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import { estimateNew } from './estimate.js';
import { readHarnessConfig } from './files.js';
import type { Harness } from './harness.js';
import { openProjects } from './projects.js';
import { localDate, localDayStart, spendSince } from './spend.js';
import { isStopped } from './stop.js';

/** Where schedules live under `<MIND home>` (ARCHITECTURE: Schedules). */
export const schedulePaths = (home: string) => ({
  /** The list of schedules. */
  file: join(home, 'state', 'schedules.json'),
  /** One line per fire. */
  runs: join(home, 'state', 'schedules', 'runs.jsonl'),
  /** Output of the detached processes a schedule starts. */
  logs: join(home, 'state', 'schedules', 'logs'),
});

/** The ids of the schedules in this home. */
export async function scheduleIds(home: string): Promise<string[]> {
  return (await readJsonFile(schedulePaths(home).file, schedulesFileSchema, [])).map((s) => s.id);
}

/**
 * Adds a schedule with a fixed id unless one with that id is there. Setup uses it for the schedules it owns, so a second
 * run changes nothing, and the clock of a schedule the user paused or retimed is left alone.
 */
export async function ensureSchedule(home: string, schedule: Schedule): Promise<void> {
  const file = schedulePaths(home).file;
  await withLock(file, async () => {
    const all = await readJsonFile(file, schedulesFileSchema, []);
    if (all.some((s) => s.id === schedule.id)) return;
    if (all.length >= MAX_SCHEDULES) throw new Error(`There are already ${MAX_SCHEDULES} schedules. Remove one first.`);
    await writeJsonAtomic(file, schedulesFileSchema.parse([...all, schedule]));
  });
}

/** Removes the schedule with this id, if there is one. */
export async function dropSchedule(home: string, id: string): Promise<void> {
  const file = schedulePaths(home).file;
  await withLock(file, async () => {
    const all = await readJsonFile(file, schedulesFileSchema, []);
    if (all.some((s) => s.id === id)) await writeJsonAtomic(file, all.filter((s) => s.id !== id));
  });
}

/**
 * How a due schedule starts its work. Every one only hands the work to a detached process and returns, so a sweep never
 * waits on a schedule. `job` is absent when the watcher's own launch pass starts the jobs it finds.
 */
export interface ScheduleLaunchers {
  job?: (jobId: string) => void | Promise<void>;
  /** Runs one turn of the schedule's agent and tells the owner the reply (`mind schedule exec`). */
  agent: (scheduleId: string, slot: string) => void | Promise<void>;
  /** Runs one of the fixed maintenance commands with these `mind` arguments. */
  command: (name: ScheduleCommandName, args: string[]) => void | Promise<void>;
}

export interface SchedulesDeps {
  home: string;
  harness: Pick<Harness, 'jobs' | 'create'>;
  launch: ScheduleLaunchers;
  now?: () => Date;
}

/** A schedule as a person sees it: with when it runs next and how its last run went. */
export interface ScheduleView extends Schedule {
  /** When it next runs, or undefined while it is paused. */
  nextRunAt?: string;
}

export interface SweepResult {
  /** What this sweep did, one record per due slot it handled. */
  fired: RunRecord[];
  /** What the owners should hear: a run that could not start, and the daily cap holding work back (once a day). */
  events: UserEvent[];
}

/** The ids MIND knows to be agents: the orchestrators of the home's config and the roster's residents. Undefined when the home has no readable config yet. */
export async function knownAgents(home: string): Promise<{ orchestrators: string[]; agents: string[] } | undefined> {
  const config = await readJsonFile(join(home, CONFIG_FILE_NAME), mindConfigSchema.nullable(), null).catch(() => null);
  if (config === null) return undefined;
  const orchestrators = config.orchestrators.map((o) => o.id);
  const residents = (await openRoster(home).list().catch(() => [])).map((r) => r.id);
  return { orchestrators, agents: [...new Set([...orchestrators, ...residents])] };
}

const dayAndTime = (d: Date): string => `${localDate(d)} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));
const cadenceOf = (s: Schedule): Cadence => {
  const r = parseCadence(s.cadence);
  if (!r.ok) throw new Error(`schedule ${s.id} has a cadence that no longer parses: ${r.error}`);
  return r.cadence;
};

type Fired = Pick<RunRecord, 'outcome' | 'detail' | 'jobId'> & { notify?: 'cap' | 'failure' };

/**
 * ARCHITECTURE: Schedules. Recurring work, fired by the watcher's sweep. Every change and every fire runs under one
 * lock, and a fire is recorded in `runs.jsonl` under its schedule and slot, so the same slot is never run twice
 * whichever process asks. After downtime only the latest missed slot runs.
 */
export function openSchedules(deps: SchedulesDeps) {
  const { home, harness, launch } = deps;
  const now = deps.now ?? ((): Date => new Date());
  const p = schedulePaths(home);

  const readAll = (): Promise<Schedule[]> => readJsonFile(p.file, schedulesFileSchema, []);
  const writeAll = (list: Schedule[]): Promise<void> => writeJsonAtomic(p.file, list);
  const readRuns = async (): Promise<RunRecord[]> => (await readJsonl(p.runs, runRecordSchema)).items;
  const locked = <T>(fn: () => Promise<T>): Promise<T> => withLock(p.file, fn);

  /** The newest slot the schedule's own clock has handled: the anchor the next due slot is counted from. */
  const lastSlot = (runs: readonly RunRecord[], id: string): Date | undefined =>
    runs
      .filter((r) => r.scheduleId === id && r.manual !== true)
      .map((r) => new Date(r.slot))
      .reduce<Date | undefined>((a, b) => (a === undefined || b > a ? b : a), undefined);

  const dueSlot = (s: Schedule, runs: readonly RunRecord[], at: Date): Date | undefined => latestDue(cadenceOf(s), lastSlot(runs, s.id) ?? new Date(s.createdAt), at);

  const view = (s: Schedule, at: Date, runs: readonly RunRecord[]): ScheduleView => {
    if (!s.enabled) return s;
    // After the slot that is due now, if one is; else after the last handled slot. Either way it is in the future.
    const next = nextRun(cadenceOf(s), dueSlot(s, runs, at) ?? lastSlot(runs, s.id) ?? new Date(s.createdAt));
    return { ...s, nextRunAt: next.toISOString() };
  };

  /** A job this schedule started that has not ended. A job parked for the user counts: it is still the previous run. */
  async function previousJobStillOpen(s: Schedule, runs: readonly RunRecord[]): Promise<Job | undefined> {
    const last = runs.filter((r) => r.scheduleId === s.id && r.jobId !== undefined).at(-1);
    if (last?.jobId === undefined) return undefined;
    const job = await harness.jobs.read(last.jobId).catch(() => undefined);
    return job === undefined || isTerminal(job.phase) ? undefined : job;
  }

  /** Whether today's spend has reached the daily cap. */
  async function capReached(jobs: readonly Job[], at: Date): Promise<{ spent: number; cap: number } | undefined> {
    const cap = (await readHarnessConfig(home)).budgets.dailyCostUsd;
    const spent = spendSince(jobs, localDayStart(at).getTime());
    return spent >= cap ? { spent, cap } : undefined;
  }

  async function startJob(s: Schedule, a: JobAction, slot: Date, at: Date, runs: readonly RunRecord[], jobs: readonly Job[]): Promise<Fired> {
    const open = await previousJobStillOpen(s, runs);
    if (open !== undefined) return { outcome: 'skipped', detail: `skipped: previous still running (job ${open.id}, ${open.phase.replace('_', ' ')})` };
    const hit = await capReached(jobs, at);
    if (hit !== undefined) return { outcome: 'skipped', detail: `skipped: the daily cost cap is reached ($${hit.spent.toFixed(2)} of $${hit.cap.toFixed(2)} today)`, notify: 'cap' };
    const entry = a.project === undefined ? undefined : await openProjects(home).read(a.project);
    if (a.project !== undefined && entry === undefined) return { outcome: 'failed', detail: `there is no project ${a.project}`, notify: 'failure' };
    const remote = entry?.worker !== undefined;
    const repo = a.repo ?? entry?.repos[0];
    if (!remote && repo === undefined) return { outcome: 'failed', detail: `project ${a.project} has no repository`, notify: 'failure' };
    if (!remote && repo !== undefined && !(await stat(repo).then((i) => i.isDirectory(), () => false))) return { outcome: 'failed', detail: `${repo} is not a directory on this machine`, notify: 'failure' };
    if (s.maxCostUsdPerRun !== undefined) {
      const estimate = await estimateNew(home, jobs, { type: a.jobType, ...(repo === undefined ? {} : { repo }), ...(a.project === undefined ? {} : { project: a.project }) });
      if (estimate.costUsd.median > s.maxCostUsdPerRun) return { outcome: 'skipped', detail: `skipped: a job like this costs about $${estimate.costUsd.median.toFixed(2)}, over the $${s.maxCostUsdPerRun.toFixed(2)} limit for one run`, notify: 'failure' };
    }
    try {
      const job = await harness.create({ repo: repo ?? '', ...(a.project === undefined ? {} : { project: a.project }), title: `${s.title} (${dayAndTime(slot)})`, type: a.jobType, runner: 'claude', orchestrator: s.owner, brief: a.brief });
      if (launch.job !== undefined && isActive(job.phase) && job.phase !== 'intake' && job.worker === undefined) await launch.job(job.id);
      return { outcome: 'started', detail: `started job ${job.id}`, jobId: job.id };
    } catch (e) {
      return { outcome: 'failed', detail: `could not create the job: ${messageOf(e)}`, notify: 'failure' };
    }
  }

  async function fireOne(s: Schedule, slot: Date, at: Date, runs: readonly RunRecord[], jobs: () => Promise<readonly Job[]>): Promise<Fired> {
    const a = s.action;
    try {
      switch (a.kind) {
        case 'job':
          return await startJob(s, a, slot, at, runs, await jobs());
        case 'agent': {
          const hit = await capReached(await jobs(), at);
          if (hit !== undefined) return { outcome: 'skipped', detail: `skipped: the daily cost cap is reached ($${hit.spent.toFixed(2)} of $${hit.cap.toFixed(2)} today)`, notify: 'cap' };
          await launch.agent(s.id, slot.toISOString());
          return { outcome: 'started', detail: `started a turn of ${a.agentId}` };
        }
        case 'command':
          await launch.command(a.name, commandArgs(a));
          return { outcome: 'started', detail: `started ${a.name}` };
      }
    } catch (e) {
      return { outcome: 'failed', detail: messageOf(e), notify: 'failure' };
    }
  }

  const notice = (s: Schedule, key: string, news: ScheduleNews, at: Date): UserEvent => ({ type: 'schedule_notice', schedule: s.id, owner: s.owner, title: s.title, key, ...news, at: at.toISOString() });

  /** Fires `slot` of `s`, logs it and updates the schedule. Caller holds the lock. */
  async function record(list: Schedule[], s: Schedule, slot: Date, at: Date, manual: boolean, fired: Fired): Promise<{ run: RunRecord; list: Schedule[] }> {
    const run = runRecordSchema.parse({ scheduleId: s.id, slot: slot.toISOString(), startedAt: at.toISOString(), outcome: fired.outcome, detail: fired.detail, ...(fired.jobId === undefined ? {} : { jobId: fired.jobId }), ...(manual ? { manual: true } : {}) });
    await appendJsonl(p.runs, runRecordSchema, run);
    return { run, list: list.map((x) => (x.id === s.id ? { ...x, lastRunAt: run.startedAt, lastOutcome: `${run.outcome}: ${run.detail}`.slice(0, 600) } : x)) };
  }

  const jobsLoader = (): (() => Promise<readonly Job[]>) => {
    let cached: Promise<readonly Job[]> | undefined;
    return () => (cached ??= harness.jobs.list().then((r) => r.jobs));
  };

  const find = (list: readonly Schedule[], id: string): Schedule => {
    const s = list.find((x) => x.id === id);
    if (s === undefined) throw new Error(`There is no schedule ${id}. List them with "mind schedule list".`);
    return s;
  };

  async function checkRefs(owner: string, action: Schedule['action']): Promise<void> {
    const known = await knownAgents(home);
    if (known === undefined) return;
    if (!known.orchestrators.includes(owner)) throw new Error(`${owner} is not an orchestrator of this MIND home (${known.orchestrators.join(', ')}), so it cannot own a schedule.`);
    if (action.kind === 'agent' && !known.agents.includes(action.agentId)) throw new Error(`There is no agent ${action.agentId} (known: ${known.agents.join(', ')}).`);
  }

  return {
    paths: p,

    async list(): Promise<ScheduleView[]> {
      const at = now();
      const [all, runs] = await Promise.all([readAll(), readRuns()]);
      return all.map((s) => view(s, at, runs));
    },

    async get(id: string): Promise<ScheduleView> {
      const [all, runs] = await Promise.all([readAll(), readRuns()]);
      return view(find(all, id), now(), runs);
    },

    /** The most recent runs, newest last. */
    async runs(id?: string, limit = 20): Promise<RunRecord[]> {
      return (await readRuns()).filter((r) => id === undefined || r.scheduleId === id).slice(-limit);
    },

    /** Adds a schedule. Its clock starts now: the first run is the first slot after this moment. */
    async add(input: unknown, who: { owner: string; createdBy: string }): Promise<Schedule> {
      const parsed = newScheduleSchema.safeParse(input);
      if (!parsed.success) throw new Error(`Invalid schedule: ${parsed.error.issues.map((i) => `${i.path.join('.') || '(input)'}: ${i.message}`).join('; ')}`);
      await checkRefs(who.owner, parsed.data.action);
      return locked(async () => {
        const all = await readAll();
        if (all.length >= MAX_SCHEDULES) throw new Error(`There are already ${MAX_SCHEDULES} schedules. Remove one first.`);
        const slug = parsed.data.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30).replace(/-+$/, '') || 'schedule';
        const schedule: Schedule = { id: `${slug}-${randomBytes(2).toString('hex')}`, title: parsed.data.title, cadence: parsed.data.cadence, action: parsed.data.action, enabled: true, owner: who.owner, createdAt: now().toISOString(), createdBy: who.createdBy, ...(parsed.data.maxCostUsdPerRun === undefined ? {} : { maxCostUsdPerRun: parsed.data.maxCostUsdPerRun }) };
        await writeAll([...all, schedule]);
        return schedule;
      });
    },

    /** Pause, resume, or change the cadence, title or per-run limit. Resuming does not run the slots that passed while paused. */
    async update(id: string, patch: unknown): Promise<ScheduleView> {
      const parsed = scheduleUpdateSchema.safeParse(patch);
      if (!parsed.success) throw new Error(`Invalid change: ${parsed.error.issues.map((i) => `${i.path.join('.') || '(input)'}: ${i.message}`).join('; ')}`);
      const change = parsed.data;
      return locked(async () => {
        const all = await readAll();
        const before = find(all, id);
        const after: Schedule = { ...before };
        if (change.enabled !== undefined) after.enabled = change.enabled;
        if (change.cadence !== undefined) after.cadence = change.cadence;
        if (change.title !== undefined) after.title = change.title;
        if (change.maxCostUsdPerRun === null) delete after.maxCostUsdPerRun;
        else if (change.maxCostUsdPerRun !== undefined) after.maxCostUsdPerRun = change.maxCostUsdPerRun;
        const runs = await readRuns();
        if (!before.enabled && after.enabled) {
          // The slots that came due while it was paused are over. Record the latest one as handled so the next sweep does not run it.
          const missed = dueSlot(after, runs, now());
          if (missed !== undefined) await appendJsonl(p.runs, runRecordSchema, { scheduleId: id, slot: missed.toISOString(), startedAt: now().toISOString(), outcome: 'skipped', detail: 'resumed: slots that came due while paused are not run' });
        }
        await writeAll(all.map((x) => (x.id === id ? after : x)));
        return view(after, now(), await readRuns());
      });
    },

    async remove(id: string): Promise<Schedule> {
      return locked(async () => {
        const all = await readAll();
        const gone = find(all, id);
        await writeAll(all.filter((x) => x.id !== id));
        return gone;
      });
    },

    /** Runs a schedule now, as if its slot were this moment. The skip rules apply. It does not move the schedule's own clock. */
    async runNow(id: string): Promise<RunRecord> {
      if (await isStopped(home)) throw new Error('MIND is stopped (kill switch). Run `mind resume` first.');
      return locked(async () => {
        const all = await readAll();
        const s = find(all, id);
        const at = now();
        const runs = await readRuns();
        const fired = await fireOne(s, at, at, runs, jobsLoader());
        const done = await record(all, s, at, at, true, fired);
        await writeAll(done.list);
        return done.run;
      });
    },

    /**
     * Fires every enabled schedule that has a slot due, once. A slot already in `runs.jsonl` is never fired again, and
     * after downtime only the latest missed slot is. Launches are detached, so this returns quickly.
     */
    async sweep(at: Date = now()): Promise<SweepResult> {
      const result: SweepResult = { fired: [], events: [] };
      // The kill switch holds schedules. Nothing is recorded, so after `mind resume` only the latest missed slot fires.
      if (await isStopped(home)) return result;
      return locked(async () => {
        let all = await readAll();
        const runs = await readRuns();
        const jobs = jobsLoader();
        const capped = new Map<string, Schedule[]>();
        for (const s of all.filter((x) => x.enabled)) {
          const slot = dueSlot(s, runs, at);
          if (slot === undefined || runs.some((r) => r.scheduleId === s.id && r.slot === slot.toISOString() && r.manual !== true)) continue;
          const fired = await fireOne(s, slot, at, runs, jobs);
          const done = await record(all, s, slot, at, false, fired);
          all = done.list;
          runs.push(done.run);
          result.fired.push(done.run);
          if (fired.notify === 'cap') capped.set(s.owner, [...(capped.get(s.owner) ?? []), s]);
          if (fired.notify === 'failure') result.events.push(notice(s, `failed:${s.id}:${slot.toISOString()}`, { news: 'failed', detail: fired.detail }, at));
        }
        for (const [owner, list] of capped) {
          const first = list[0] as Schedule;
          const hit = await capReached(await jobs(), at);
          result.events.push(notice(first, `cap:${localDate(at)}:${owner}`, { news: 'capped', skipped: list.map((s) => s.title), ...(hit === undefined ? {} : { spentUsd: hit.spent, capUsd: hit.cap }) }, at));
        }
        if (result.fired.length > 0) await writeAll(all);
        return result;
      });
    },

    /** Records how a schedule's detached run ended, where `runs.jsonl` only says it started. */
    async finish(id: string, outcome: string, at: Date = now()): Promise<void> {
      await locked(async () => {
        const all = await readAll();
        if (!all.some((x) => x.id === id)) return;
        await writeAll(all.map((x) => (x.id === id ? { ...x, lastRunAt: at.toISOString(), lastOutcome: outcome.slice(0, 600) } : x)));
      });
    },
  };
}
export type Schedules = ReturnType<typeof openSchedules>;
