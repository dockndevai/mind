import { withLock } from '@openclaw-mind/agents';
import { isActive, stopStateSchema, type Job, type StopState } from '@openclaw-mind/contracts';
import { writeJsonAtomic } from '@openclaw-mind/memory';
import { readFile, rm } from 'node:fs/promises';
import type { EventSink } from './events.js';
import { paths } from './files.js';
import type { Harness } from './harness.js';

/**
 * ARCHITECTURE: Kill switch. `state/stop.json` present means MIND is stopped: no runner, no phase start, no recovery,
 * no approval resume, no reflection, no schedule fire. Everything that launches work reads it through `isStopped`.
 * A file that exists but cannot be read counts as stopped, so a half-written flag never lets work through.
 */
export async function readStop(home: string): Promise<StopState | undefined> {
  const text = await readFile(paths(home).stop, 'utf8').catch((e: NodeJS.ErrnoException) => {
    if (e.code === 'ENOENT') return undefined;
    throw e;
  });
  if (text === undefined) return undefined;
  try {
    return stopStateSchema.parse(JSON.parse(text));
  } catch {
    return { stoppedAt: new Date(0).toISOString(), by: 'user-cli', reason: 'state/stop.json is unreadable, so MIND stays stopped. Run "mind resume" to clear it' };
  }
}

export const isStopped = async (home: string): Promise<boolean> => (await readStop(home)) !== undefined;

/** One job the switch touched. */
export interface StoppedJob {
  job: string;
  title: string;
  phase: string;
}

export interface StopResult {
  state: StopState;
  /** This call found the switch already thrown. Nothing is announced again. */
  alreadyStopped: boolean;
  /** Jobs whose live agents this call halted and parked `stopped`. Empty on a repeat call. */
  halted: StoppedJob[];
  /** Jobs waiting in the queue, which stay queued and start nothing. */
  queued: number;
}

const summary = (j: Job): StoppedJob => ({ job: j.id, title: j.title, phase: j.phase });

/**
 * Throws the switch: writes the flag first, so nothing new starts, then halts every job that has live agents.
 * Each such job keeps its worktree, branch and Claude session and parks as `stopped`. Queued jobs stay queued.
 * Calling it again halts anything a race let through and announces nothing.
 */
export async function stopAll(opts: { home: string; harness: Harness; by: StopState['by']; reason?: string | undefined; now?: () => Date; onEvent?: EventSink }): Promise<StopResult> {
  const { home, harness } = opts;
  const now = opts.now ?? ((): Date => new Date());
  const { state, alreadyStopped } = await withLock(paths(home).stop, async () => {
    const existing = await readStop(home);
    if (existing !== undefined) return { state: existing, alreadyStopped: true };
    const fresh: StopState = { stoppedAt: now().toISOString(), by: opts.by, ...(opts.reason === undefined || opts.reason.trim() === '' ? {} : { reason: opts.reason.trim() }) };
    await writeJsonAtomic(paths(home).stop, fresh);
    return { state: fresh, alreadyStopped: false };
  });
  const halted: StoppedJob[] = [];
  const all = (await harness.jobs.list()).jobs.filter((j) => j.worker === undefined);
  for (const job of all.filter((j) => isActive(j.phase) && j.phase !== 'intake')) {
    const stopped = await harness.stopJob(job.id, state.reason);
    if (stopped !== undefined) halted.push(summary(stopped));
  }
  const queued = all.filter((j) => j.phase === 'queued' || j.phase === 'intake').length;
  const result: StopResult = { state, alreadyStopped, halted, queued };
  if (!alreadyStopped && opts.onEvent !== undefined) {
    await opts.onEvent({ type: 'stopped', by: state.by, ...(state.reason === undefined ? {} : { reason: state.reason }), halted, queued, at: state.stoppedAt });
  }
  return result;
}

export interface ResumeResult {
  /** The switch was thrown when this call began. */
  wasStopped: boolean;
  /** Jobs that went back to the queue at the phase they left, and are working again or waiting for a slot. */
  resumed: StoppedJob[];
}

/**
 * Lifts the switch and puts every job parked `stopped` back in the queue at the phase it left, with its Claude session
 * to continue. Budgets and policy apply as for any job. `launch` starts the process that runs a job, as the watcher would.
 * Calling it again changes nothing.
 */
export async function resumeAll(opts: { home: string; harness: Harness; now?: () => Date; onEvent?: EventSink; launch?: (jobId: string) => void | Promise<void> }): Promise<ResumeResult> {
  const { home, harness } = opts;
  const now = opts.now ?? ((): Date => new Date());
  const was = await withLock(paths(home).stop, async () => {
    const existing = await readStop(home);
    await rm(paths(home).stop, { force: true });
    return existing;
  });
  const parked = (await harness.jobs.list()).jobs.filter((j) => j.worker === undefined && j.phase === 'need_human' && j.park?.kind === 'stopped');
  const resumed: StoppedJob[] = [];
  for (const job of parked) {
    const after = await harness.commit(job.id, { type: 'unstop' });
    if (after !== undefined) resumed.push({ job: job.id, title: job.title, phase: job.park?.from ?? job.phase });
  }
  for (const project of new Set(parked.map((j) => j.project))) await harness.promote(project);
  await harness.resumeApproved();
  if (opts.launch !== undefined) {
    for (const { job: id } of resumed) {
      const job = await harness.jobs.read(id);
      if (isActive(job.phase) && job.phase !== 'intake' && (await harness.runnerOf(id)) === undefined) await opts.launch(id);
    }
  }
  if ((was !== undefined || resumed.length > 0) && opts.onEvent !== undefined) await opts.onEvent({ type: 'resumed', resumed, at: now().toISOString() });
  return { wasStopped: was !== undefined, resumed };
}
