import { isActive, isTerminal, jobCost, type Alert, type Job, type UserEvent } from '@openclaw-mind/contracts';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { paths } from './files.js';

/** Where a harness or a watcher reports what the user should hear about. */
export type EventSink = (event: UserEvent) => void | Promise<void>;

/** A job that ended this recently still counts as news when the sweep looks, so a missed message is sent late, not never. */
export const RECENT_END_MS = 60 * 60_000;

const lastEntry = (job: Job, to: Job['phase']): string => job.history.findLast((h) => h.to === to)?.at ?? job.updatedAt;

/** What a job's `result.md` says in its Summary, as one line. */
async function resultSummary(home: string, job: Job): Promise<string | undefined> {
  const text = await readFile(join(paths(home).jobDir(job.id), 'result.md'), 'utf8').catch(() => undefined);
  const body = text?.split(/^## Summary\s*$/m)[1]?.split(/^## /m)[0];
  const line = body?.split('\n').map((l) => l.replace(/^[-*\s]+/, '').trim()).find((l) => l !== '');
  return line === undefined ? undefined : line.length > 160 ? `${line.slice(0, 159)}…` : line;
}

/** What the work came to, in one sentence. A review or cleanup says what its executor wrote. */
async function outcomeOf(home: string, job: Job): Promise<string> {
  if (job.type !== 'feature') return (await resultSummary(home, job)) ?? 'The executor finished and left its result in the job directory.';
  const approved = job.history.some((h) => h.note === 'review_blocked approved');
  return approved ? 'You approved it after the review found problems.' : 'The reviewer passed it.';
}

const branchOf = (job: Job): string => {
  const a = job.agents.find((x) => x.role === 'builder') ?? job.agents.find((x) => x.role === 'executor');
  return a?.branch ?? `mind/${job.id}`;
};

function parkedEvent(job: Job): UserEvent | undefined {
  const park = job.park;
  if (job.phase !== 'need_human' || park === undefined) return undefined;
  const base = { job: job.id, title: job.title, at: lastEntry(job, 'need_human') };
  // The watcher tells the user about a dead agent itself.
  if (park.lost === true) return undefined;
  if (park.kind === 'agent_question') return { type: 'question', asker: park.asker ?? park.from, question: park.reason, ...base };
  if (park.kind === 'plan_hold') return { type: 'plan_hold', ...base };
  return { type: 'parked', kind: park.kind, from: park.from, reason: park.reason, missing: park.missing, ...base };
}

async function endedEvent(home: string, job: Job): Promise<UserEvent | undefined> {
  const base = { job: job.id, title: job.title, at: job.updatedAt };
  if (job.phase === 'cancelled') return { type: 'cancelled', ...base };
  if (job.phase === 'done') return { type: 'done', outcome: await outcomeOf(home, job), branch: branchOf(job), costUsd: jobCost(job).costUsd, ...base };
  return undefined;
}

/**
 * What a job's move from `before` to `after` is news for: it parked for the user, or it ended. A phase change is not
 * news, and neither is a warning. The harness calls this on every transition, so the user hears at once.
 */
export async function transitionEvents(home: string, before: Job, after: Job): Promise<UserEvent[]> {
  if (before.phase === after.phase) return [];
  const event = after.phase === 'need_human' ? parkedEvent(after) : isTerminal(after.phase) ? await endedEvent(home, after) : undefined;
  return event === undefined ? [] : [event];
}

const minutesBetween = (from: number, to: number): number => Math.max(0, Math.floor((to - from) / 60_000));

/**
 * Everything the user should know about right now, from the state on disk: jobs parked for them, jobs that just
 * ended, and the stall and dead-agent alerts the sweep has raised. The sweep sends these through the dispatcher,
 * which sends each once, so an event the job runner already announced is skipped and one that failed to send is
 * sent again. Keys match `transitionEvents` for the same occurrence.
 */
export async function currentEvents(home: string, jobs: readonly Job[], alerts: readonly Alert[], now: Date): Promise<UserEvent[]> {
  const out: UserEvent[] = [];
  for (const job of jobs) {
    const parked = parkedEvent(job);
    if (parked !== undefined) out.push(parked);
    if (isTerminal(job.phase) && now.getTime() - Date.parse(job.updatedAt) < RECENT_END_MS) {
      const ended = await endedEvent(home, job);
      if (ended !== undefined) out.push(ended);
    }
  }
  const byId = new Map(jobs.map((j) => [j.id, j]));
  for (const a of alerts) {
    const job = a.job === undefined ? undefined : byId.get(a.job);
    if (job === undefined) continue;
    if (a.kind === 'stall_escalate' && isActive(job.phase)) {
      const since = Date.parse(lastEntry(job, job.phase));
      out.push({ type: 'stalled', phase: job.phase, minutes: minutesBetween(since, now.getTime()), job: job.id, title: job.title, at: a.ts });
    } else if (a.kind.startsWith('dead_agent:')) {
      out.push({ type: 'dead_agent', agent: a.kind.slice('dead_agent:'.length), job: job.id, title: job.title, at: a.ts });
    }
  }
  return out;
}
