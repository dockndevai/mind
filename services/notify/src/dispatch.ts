import { withLock } from '@openclaw-mind/agents';
import { eventJob, eventKey, type UserEvent } from '@openclaw-mind/contracts';
import { appendJsonl, readJsonl, stateDir } from '@openclaw-mind/memory';
import { join } from 'node:path';
import { z } from 'zod';
import { formatForUser } from './format.js';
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
  return {
    file,
    async notify(event: UserEvent): Promise<DispatchResult> {
      const text = formatForUser(event);
      const key = eventKey(event);
      const job = eventJob(event);
      return withLock(file, async (): Promise<DispatchResult> => {
        const { items } = await readJsonl(file, sentSchema);
        if (items.some((r) => r.key === key)) return { delivery: 'duplicate', text };
        const since = now().getTime() - RATE_WINDOW_MS;
        if (!UNLIMITED.includes(event.type) && items.some((r) => r.job === job && r.kind === event.type && Date.parse(r.ts) > since)) return { delivery: 'rate_limited', text };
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
