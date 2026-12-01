import { alertSchema, type Alert } from '@openclaw-mind/contracts';
import { appendJsonl, readJsonl } from '@openclaw-mind/memory';
import { paths } from './files.js';

const key = (a: Pick<Alert, 'subject' | 'kind'>): string => `${a.subject}\u0000${a.kind}`;

/**
 * `state/watcher/alerts.jsonl`, append-only. An alert is raised once per subject and kind, stays active
 * until a `cleared` line follows it, and can be raised again after that.
 */
export function openAlerts(home: string, now: () => Date = () => new Date()) {
  const file = paths(home).alerts;
  const active = async (): Promise<Alert[]> => {
    const { items } = await readJsonl(file, alertSchema);
    const open = new Map<string, Alert>();
    for (const a of items) {
      if (a.status === 'raised') open.set(key(a), a);
      else open.delete(key(a));
    }
    return [...open.values()];
  };
  const write = (a: Omit<Alert, 'ts'>): Promise<Alert> => appendJsonl(file, alertSchema, { ...a, ts: now().toISOString() });
  return {
    file,
    active,
    /** Raises the alert unless it is already active. Returns true when it is new. */
    async raise(a: { subject: string; kind: string; message: string; job?: string }): Promise<boolean> {
      if ((await active()).some((x) => key(x) === key(a))) return false;
      await write({ ...a, status: 'raised' });
      return true;
    },
    /** Clears every active alert of a subject, or only the kinds listed. Returns how many it cleared. */
    async clear(subject: string, kinds?: readonly string[]): Promise<number> {
      const open = (await active()).filter((a) => a.subject === subject && (kinds === undefined || kinds.includes(a.kind)));
      for (const a of open) await write({ subject, kind: a.kind, status: 'cleared', message: 'cleared', ...(a.job === undefined ? {} : { job: a.job }) });
      return open.length;
    },
  };
}
export type Alerts = ReturnType<typeof openAlerts>;
