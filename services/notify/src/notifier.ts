import { appendFile, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';

/** Where a message to the user goes. The `openclaw` notifier lives in the CLI; this is what the rest depends on. */
export interface Notifier {
  readonly id: string;
  /** Delivers one message. Rejects when it could not, so the caller can try again later. */
  send(text: string, about?: NoticeAbout): Promise<void>;
}

/** What a message is about, so a notifier can route it: to the orchestrator that started the job. */
export interface NoticeAbout {
  /** The job the message is about. Absent for an approval that no job asked for. */
  job?: string;
  /** The policy request the message asks about, so a plain yes or no can be matched to it. */
  approval?: string;
  /** Every request the message asks about, when it asks for several jobs at once. */
  approvals?: readonly { job?: string; approval: string }[];
  /** The orchestrator that should speak it, when no job says (a schedule's notice). */
  orchestrator?: string;
  /** The kind of event, such as `question` or `done`. */
  kind: string;
}

export interface FakeNotifier extends Notifier {
  readonly sent: string[];
}

/**
 * Records what it is given and sends nothing. Tests and the dry run use it. With a file it appends one JSON line
 * per message as well, so another process can read what was sent. `failures` makes the next sends reject.
 */
export function createFakeNotifier(opts: { file?: string; failures?: number } = {}): FakeNotifier {
  const sent: string[] = [];
  let failures = opts.failures ?? 0;
  return {
    id: 'fake',
    sent,
    async send(text: string): Promise<void> {
      if (failures > 0) {
        failures--;
        throw new Error('the fake notifier was told to fail');
      }
      sent.push(text);
      if (opts.file !== undefined) {
        await mkdir(dirname(opts.file), { recursive: true });
        await appendFile(opts.file, `${JSON.stringify({ text })}\n`);
      }
    },
  };
}
