import { isTerminal, jobCost, type DigestEntry, type Expected, type Job, type NotifyConfig, type UserEvent } from '@openclaw-mind/contracts';
import { z } from 'zod';
import { budgetScale } from './budgets.js';
import { latestProgress, type ProgressLine } from './progress.js';

/** `state/watcher/digest.json`: when the last digest went out and what it was about. */
export const digestStateSchema = z.object({ at: z.iso.datetime({ offset: true }), fingerprint: z.string() });
export type DigestState = z.infer<typeof digestStateSchema>;

const minutesBetween = (from: number, to: number): number => Math.max(0, Math.floor((to - from) / 60_000));
const oneLine = (text: string, max: number): string => {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length <= max ? flat : `${flat.slice(0, max - 1).trimEnd()}…`;
};

/** A job still in flight: working, queued or parked. A job that ended has nothing to report. */
export const inDigest = (job: Job): boolean => !isTerminal(job.phase);

/** Whom or what the job waits on, as words. */
function waitingOn(job: Job): { text: string; needsUser: boolean } {
  if (job.phase === 'need_human') {
    const pending = job.park?.approvals?.filter((a) => a.status === 'pending').length ?? 0;
    return { text: job.park?.kind === 'awaiting_approval' ? `you: ${pending} approval request${pending === 1 ? '' : 's'}` : `you: ${oneLine(job.park?.reason ?? 'an answer', 80)}`, needsUser: true };
  }
  if (job.phase === 'queued' || job.phase === 'intake') return { text: `a free slot in project ${job.project}`, needsUser: false };
  const running = job.agents.filter((a) => a.status === 'running').map((a) => a.id);
  return { text: running.length === 0 ? 'the harness' : running.join(' and '), needsUser: false };
}

/** What the job is expected to take, to set beside what it has taken: its own plan's figures once there are any, before that the estimate it was created with. */
export function expectedOf(job: Job): { expected?: Expected } {
  const limit = job.approvedUsd === undefined ? {} : { limitUsd: job.approvedUsd * budgetScale(job) };
  if (job.planned !== undefined) {
    const { costUsd, minutes } = job.planned;
    return { expected: { minutes: minutes.high, costUsd: costUsd.high, low: { minutes: minutes.low, costUsd: costUsd.low }, ...limit } };
  }
  return job.estimate === undefined ? {} : { expected: { minutes: job.estimate.minutes, costUsd: job.estimate.costUsd, ...(job.estimate.basis === 'defaults' ? { guess: true as const } : {}) } };
}

/** One job as the digest lists it. `progress` is the job's agents' newest line. */
export function digestEntry(job: Job, progress: ProgressLine | undefined, now: number): DigestEntry {
  const wait = waitingOn(job);
  return {
    job: job.id,
    title: job.title,
    phase: job.phase,
    elapsedMinutes: minutesBetween(Date.parse(job.createdAt), now),
    costUsd: jobCost(job).costUsd,
    ...expectedOf(job),
    waitingOn: wait.text,
    needsUser: wait.needsUser,
    ...(progress === undefined ? {} : { progress: oneLine(progress.text, 120) }),
  };
}

/**
 * What a digest is about, apart from the clock and the spend, which always change: each job's phase, why it is
 * parked and who has said what. Two digests with the same fingerprint have no news between them.
 */
export const fingerprint = (rows: readonly { job: Job; progress: ProgressLine | undefined }[]): string =>
  JSON.stringify(rows.map(({ job, progress }) => [job.id, job.phase, job.park?.kind ?? null, job.park?.approvals?.map((a) => a.status) ?? null, progress?.id ?? null]));

/**
 * ARCHITECTURE: The watcher. Whether a digest is due. One is due once `digestMinutes` have passed since the last,
 * or since the oldest job in flight began when none has gone out (a job that has just started needs no report). When
 * nothing changed since the last digest and no agent is working, so every job waits for the user or a slot, it waits an
 * hour, or twice `digestMinutes` when that is longer.
 */
export function digestDue(input: { last: DigestState | undefined; fingerprint: string; oldestJob: number; working: boolean; now: number; digestMinutes: number }): boolean {
  const interval = input.digestMinutes * 60_000;
  const since = Math.max(input.last === undefined ? 0 : Date.parse(input.last.at), input.oldestJob);
  if (input.now - since < interval) return false;
  return input.working || input.last === undefined || input.last.fingerprint !== input.fingerprint || input.now - Date.parse(input.last.at) >= Math.max(2 * interval, 3_600_000);
}

/**
 * The digests to send now, one per orchestrator that has jobs in flight, and the state to remember. Nothing when no
 * job is in flight, or when one is not due.
 */
export async function planDigest(input: { home: string; jobs: readonly Job[]; last: DigestState | undefined; now: Date; config: Pick<NotifyConfig, 'digestMinutes'> }): Promise<{ events: UserEvent[]; state: DigestState } | undefined> {
  const flying = input.jobs.filter(inDigest);
  if (flying.length === 0) return undefined;
  const rows = await Promise.all(flying.map(async (job) => ({ job, progress: job.worker === undefined ? (await latestProgress(input.home, job.id))[0] : undefined })));
  const print = fingerprint(rows);
  const now = input.now.getTime();
  if (!digestDue({ last: input.last, fingerprint: print, oldestJob: Math.min(...flying.map((j) => Date.parse(j.createdAt))), working: flying.some((j) => j.agents.some((a) => a.status === 'running')), now, digestMinutes: input.config.digestMinutes })) return undefined;
  const speakers = new Map<string, DigestEntry[]>();
  for (const { job, progress } of rows) speakers.set(job.orchestrator ?? '', [...(speakers.get(job.orchestrator ?? '') ?? []), digestEntry(job, progress, now)]);
  const events = [...speakers.values()].map((jobs): UserEvent => ({ type: 'digest', job: (jobs[0] as DigestEntry).job, jobs, at: input.now.toISOString() }));
  return { events, state: { at: input.now.toISOString(), fingerprint: print } };
}
