import { isActive, isApproval, isEnded, type Job, type UserEvent } from '@openclaw-mind/contracts';
import { openJobs } from '@openclaw-mind/harness';
import type { DispatchResult, Dispatcher } from '@openclaw-mind/notify';

/** While other jobs still run, the news that a job ended waits this long for more of its kind. */
export const HOLD_ENDED_MS = 5 * 60_000;

const working = (job: Job): boolean => isActive(job.phase) || job.phase === 'queued';

/**
 * What a process that moves a job does with its news. A job on its own is announced at once. With other jobs at work,
 * endings and approval requests are left to the watcher, which tells them together, and milestones to the digest:
 * twenty jobs announcing themselves is a phone that never stops.
 */
export function announceVia(dispatcher: Dispatcher, home: string): (event: UserEvent) => Promise<void> {
  return async (event) => {
    if (event.type === 'checkpoint' || isEnded(event) || (isApproval(event) && event.job !== undefined)) {
      const { jobs } = await openJobs(home).list();
      if (jobs.some((j) => j.id !== event.job && working(j))) return;
    }
    const r = await dispatcher.notify(event);
    if (r.delivery === 'failed') throw new Error(`the message to you failed: ${r.error ?? 'unknown error'}`);
  };
}

/**
 * Sends everything current. Approval requests go out together, and so do endings, one message per orchestrator.
 * Endings wait for the last job to stop working, or for the oldest of them to be `HOLD_ENDED_MS` old.
 */
export async function tellTogether(o: { dispatcher: Dispatcher; home: string; events: readonly UserEvent[]; now: Date }): Promise<{ event: UserEvent; result: DispatchResult }[]> {
  const { jobs } = await openJobs(o.home).list();
  const speaker = new Map(jobs.map((j) => [j.id, j.orchestrator ?? '']));
  const busy = jobs.some(working);
  const groups = new Map<string, UserEvent[]>();
  const out: { event: UserEvent; result: DispatchResult }[] = [];
  for (const event of o.events) {
    const kind = isEnded(event) ? 'ended' : isApproval(event) && event.job !== undefined ? 'approval' : undefined;
    if (kind === undefined || !('job' in event) || event.job === undefined) {
      out.push({ event, result: await o.dispatcher.notify(event) });
      continue;
    }
    const key = `${kind}:${speaker.get(event.job) ?? ''}`;
    groups.set(key, [...(groups.get(key) ?? []), event]);
  }
  for (const [key, events] of groups) {
    const fresh = await o.dispatcher.unsent(events);
    const first = fresh[0];
    if (first === undefined) continue;
    const oldest = Math.min(...fresh.map((e) => Date.parse(e.at)));
    if (key.startsWith('ended:') && busy && o.now.getTime() - oldest < HOLD_ENDED_MS) continue;
    out.push({ event: first, result: fresh.length === 1 ? await o.dispatcher.notify(first) : await o.dispatcher.notifyTogether(fresh) });
  }
  return out;
}
