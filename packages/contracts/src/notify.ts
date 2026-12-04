import type { AgentPhase, ParkKind } from './jobs.js';

/**
 * How the user hears about it. ARCHITECTURE: Talking to the user.
 * `orchestrator`: the starting orchestrator's agent turn is run with delivery, so it tells the user in its voice,
 * in the session the user chats in. `direct`: the notice is sent as written, with no agent turn. `none`: silent.
 */
export const NOTIFY_MODES = ['orchestrator', 'direct', 'none'] as const;
export type NotifyMode = (typeof NOTIFY_MODES)[number];

/** Channels MIND can message the user on. */
export const NOTIFY_CHANNELS = ['whatsapp', 'telegram'] as const;

/** `notify` from the setup answers, or its default: `orchestrator` when an orchestrator has a chat channel MIND can message on, else none. */
export function notifyMode(answers: { orchestrators: readonly { channel: string }[]; notify?: NotifyMode | undefined }): NotifyMode {
  return answers.notify ?? (answers.orchestrators.some((o) => (NOTIFY_CHANNELS as readonly string[]).includes(o.channel)) ? 'orchestrator' : 'none');
}

interface About {
  /** When it happened. Part of the event's identity, so the same thing is never announced twice. */
  at: string;
}

interface AboutJob extends About {
  job: string;
  title: string;
}

/** What a direct-mode job left in the project's own checkout: its commits on the branch, and where they were pushed, if anywhere. */
export interface CheckoutWork {
  path: string;
  branch: string;
  commits: number;
  pushedTo?: string;
}

/**
 * Everything the user is told about. Phase changes and warnings are not here on purpose: the user hears when they
 * are needed, when something is wrong, and when a job ends.
 */
export type UserEvent =
  /** An agent asked a question only the user can answer. */
  | ({ type: 'question'; asker: string; question: string } & AboutJob)
  /** A plan-first job passed plan review and is held for the user's approval. */
  | ({ type: 'plan_hold' } & AboutJob)
  /** Any other reason a job parks for the user. */
  | ({ type: 'parked'; kind: ParkKind; from: AgentPhase; reason: string; missing: string[] } & AboutJob)
  /** Policy asked the user whether an agent may do something. */
  | ({ type: 'approval'; id: string; job?: string; role: string; context: string; question: string } & About)
  /** A phase has run for the escalation time without finishing. */
  | ({ type: 'stalled'; phase: string; minutes: number } & AboutJob)
  /** The sweep found an agent whose process is gone. */
  | ({ type: 'dead_agent'; agent: string } & AboutJob)
  | ({ type: 'done'; outcome: string; branch: string; costUsd: number; checkout?: CheckoutWork } & AboutJob)
  | ({ type: 'cancelled'; checkout?: CheckoutWork } & AboutJob)
  /** `mind notify test`: proves a message reaches the user. Nothing is waiting on it. */
  | ({ type: 'test' } & About);

export type UserEventType = UserEvent['type'];

/** The job an event is about. Approvals with no job share one bucket. */
export const eventJob = (e: UserEvent): string => ('job' in e && e.job !== undefined ? e.job : 'approvals');

/** The same event always has the same key, whichever process saw it. */
export function eventKey(e: UserEvent): string {
  switch (e.type) {
    case 'approval':
      return `approval:${e.id}:${e.at}`;
    case 'test':
      return `test:${e.at}`;
    case 'dead_agent':
      return `dead_agent:${e.job}:${e.agent}:${e.at}`;
    case 'done':
    case 'cancelled':
      return `${e.type}:${e.job}`;
    default:
      return `${e.type}:${e.job}:${e.at}`;
  }
}
