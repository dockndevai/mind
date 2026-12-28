import { withLock } from '@openclaw-mind/agents';
import { eventJob, eventKey, isApproval, isEnded, type UserEvent } from '@openclaw-mind/contracts';
import { appendJsonl, readJsonl, stateDir } from '@openclaw-mind/memory';
import { join } from 'node:path';
import { z } from 'zod';
import { formatApprovals, formatEnded, formatForUser } from './format.js';
import type { Notifier } from './notifier.js';

/** At most one message per job per kind in this long. */
export const RATE_WINDOW_MS = 10 * 60_000;
/** Kinds the window does not hold back: a checkpoint is one of a series that should all arrive, and a digest keeps its own clock, and each system check is its own subject. Each is still sent once. */
const UNLIMITED: readonly string[] = ['checkpoint', 'digest', 'ops_alert', 'ops_recovered', 'ops_report', 'schedule_notice', 'stopped', 'resumed'];

const sentSchema = z.object({ ts: z.iso.datetime({ offset: true }), key: z.string().min(1), job: z.string().min(1), kind: z.string().min(1), text: z.string() });
export type SentRecord = z.infer<typeof sentSchema>;

/** What became of an event. Only `sent` leaves a record, so the others are tried again on the next sweep. */
export type Delivery = 'sent' | 'duplicate' | 'rate_limited' | 'failed';
export interface DispatchResult {
  delivery: Delivery;
  text: string;
  error?: string;
}

export const sentLog = (home: string): string => join(stateDir(home), 'notify', 'sent.jsonl');

/**
 * Turns events into messages and hands them to the notifier, once. `state/notify/sent.jsonl` remembers what was
 * sent, so the job runner, the watcher and a restart all agree: an event with a key already sent is skipped, and
 * so is a second message of the same kind about the same job within ten minutes (checkpoints and digests excepted).
 * A failed send leaves no record. One lock covers check, send and record, so two processes cannot both send the same event.
 */
export function createDispatcher(opts: { home: string; notifier: Notifier; now?: () => Date }) {
  const now = opts.now ?? (() => new Date());
  const file = sentLog(opts.home);
  const seen = (items: readonly SentRecord[], event: UserEvent): 'duplicate' | 'rate_limited' | undefined => {
    if (items.some((r) => r.key === eventKey(event))) return 'duplicate';
    const since = now().getTime() - RATE_WINDOW_MS;
    return !UNLIMITED.includes(event.type) && items.some((r) => r.job === eventJob(event) && r.kind === event.type && Date.parse(r.ts) > since) ? 'rate_limited' : undefined;
  };
  return {
    file,
    /** The events among these that would be sent now. */
    async unsent<E extends UserEvent>(events: readonly E[]): Promise<E[]> {
      const { items } = await readJsonl(file, sentSchema);
      return events.filter((e) => seen(items, e) === undefined);
    },
    /** Tells several endings, or several approval requests, in one message, and records each as sent. The caller gives events of one of the two, for one orchestrator. */
    async notifyTogether(events: readonly UserEvent[]): Promise<DispatchResult> {
      return withLock(file, async (): Promise<DispatchResult> => {
        const { items } = await readJsonl(file, sentSchema);
        const fresh = events.filter((e) => seen(items, e) === undefined);
        const approvals = fresh.filter(isApproval);
        const first = fresh[0];
        if (first === undefined) return { delivery: 'duplicate', text: '' };
        const text = approvals.length > 0 ? formatApprovals(approvals) : formatEnded(fresh.filter(isEnded));
        try {
          await opts.notifier.send(text, {
            ...('job' in first && first.job !== undefined ? { job: first.job } : {}),
            ...(approvals.length > 0 ? { approvals: approvals.map((a) => ({ ...(a.job === undefined ? {} : { job: a.job }), approval: a.id })) } : {}),
            kind: first.type,
          });
        } catch (e) {
          return { delivery: 'failed', text, error: e instanceof Error ? e.message : String(e) };
        }
        for (const e of fresh) await appendJsonl(file, sentSchema, { ts: now().toISOString(), key: eventKey(e), job: eventJob(e), kind: e.type, text });
        return { delivery: 'sent', text };
      });
    },
    async notify(event: UserEvent): Promise<DispatchResult> {
      const text = formatForUser(event);
      const key = eventKey(event);
      const job = eventJob(event);
      return withLock(file, async (): Promise<DispatchResult> => {
        const { items } = await readJsonl(file, sentSchema);
        const held = seen(items, event);
        if (held !== undefined) return { delivery: held, text };
        try {
          await opts.notifier.send(text, { ...('job' in event && event.job !== undefined ? { job: event.job } : {}), ...(event.type === 'approval' ? { approval: event.id } : {}), ...(event.type === 'schedule_notice' ? { orchestrator: event.owner } : {}), kind: event.type });
        } catch (e) {
          return { delivery: 'failed', text, error: e instanceof Error ? e.message : String(e) };
        }
        await appendJsonl(file, sentSchema, { ts: now().toISOString(), key, job, kind: event.type, text });
        return { delivery: 'sent', text };
      });
    },
  };
}
export type Dispatcher = ReturnType<typeof createDispatcher>;
