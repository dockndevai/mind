import type { AgentPhase, ParkKind, PlanEstimate } from './jobs.js';
import type { JobEstimate } from './progress.js';

/**
 * How the user hears about it. ARCHITECTURE: Talking to the user.
 * `orchestrator`: the starting orchestrator's agent turn is run with delivery, so it tells the user in its voice,
 * in the session the user chats in. `direct`: the notice is sent as written, with no agent turn. `none`: silent.
 */
export const NOTIFY_MODES = ['orchestrator', 'direct', 'none'] as const;
export type NotifyMode = (typeof NOTIFY_MODES)[number];

/** Channels MIND can message the user on. */
export const NOTIFY_CHANNELS = ['whatsapp', 'telegram', 'msteams'] as const;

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

/** What a job is expected to take: its working time and its cost, from its own plan once that is reviewed, before that from jobs like it. */
export interface Expected {
  minutes: number;
  costUsd: number;
  /** There were no finished jobs to go by, so this is the default for the type. */
  guess?: true;
  /** Set when the figures are the plan's: the low end of its range, whose high end is `minutes` and `costUsd`. */
  low?: { minutes: number; costUsd: number };
  /** What the user approved the whole job to spend. */
  limitUsd?: number;
}

/** One job in a digest: where it is, what it has cost, and what it waits on. */
export interface DigestEntry {
  job: string;
  title: string;
  phase: string;
  elapsedMinutes: number;
  costUsd: number;
  expected?: Expected;
  /** Whom or what the job waits on, as words: "you: the plan needs approval", "builder", "a free slot". */
  waitingOn: string;
  /** Whether it waits on the user. */
  needsUser: boolean;
  /** The newest line an agent posted, if any. */
  progress?: string;
}

/** One job in the day's spend summary: what it spent today, in all, and what it was expected to cost. */
export interface DailySummaryJob {
  job: string;
  title: string;
  todayUsd: number;
  totalUsd: number;
  /** The job's stored estimate, when it has a usable one. */
  estimateUsd?: number;
}

/** One new issue in a triage notice. */
export interface TriageNoticeItem {
  id: string;
  type: string;
  severity: 'critical' | 'high' | 'medium' | 'low';
  /** `owner/name`. */
  repo: string;
  number: number;
  summary: string;
}

/** One check that is not ok in the morning report. `fix` is a command that puts it right; `look` only shows more. */
export interface OpsReportProblem {
  title: string;
  status: 'warn' | 'fail';
  detail: string;
  fix?: string;
  look?: string;
}

/** The morning system report's content. The formatter says only what is not zero or empty. */
export interface OpsReport {
  date: string;
  /** Absent when no check has run yet. */
  health?: { total: number; problems: OpsReportProblem[]; autoFixed: string[] };
  /** What ended yesterday. */
  jobs: { done: { job: string; title: string }[]; cancelled: number; failed: { job: string; title: string; reason: string }[] };
  spend: { yesterdayUsd: number; capUsd: number; weekUsd: number };
  /** The overnight reflection, when one ran in the last day. */
  learned?: { added: number; updated: number; retired: number } | { failed: string };
  waiting: { jobs: { job: string; title: string; reason: string }[]; approvals: { id: string; question: string }[]; triage: string[] };
  /** The newest outcomes of scheduled work, as loosely as the run log says them. */
  schedules: { name: string; outcome: string }[];
}

/**
 * What a schedule has to say. `reply`: a resident's answer to a scheduled prompt. `failed`: the run did not happen,
 * and why. `capped`: the day's spend held these schedules back.
 */
export type ScheduleNews = { news: 'reply'; text: string } | { news: 'failed'; detail: string } | { news: 'capped'; skipped: string[]; spentUsd?: number; capUsd?: number };

/**
 * Everything the user is told about: when they are needed, when something is wrong, when a job ends, and, unless
 * `notify.progress` is `quiet`, the milestones in between (`checkpoint`) and a periodic `digest`.
 */
export type UserEvent =
  /** An agent asked a question only the user can answer. */
  | ({ type: 'question'; asker: string; question: string } & AboutJob)
  /** A plan-first job passed plan review and is held for the user's approval. */
  /**
   * `estimate` is what jobs like it took, for a plan that gives no estimate of its own. `offer` is the plan's own estimate
   * and what a yes lets the whole job spend. `dailyLeftUsd` is set when today's cap has less room than that.
   */
  | ({ type: 'plan_hold'; estimate?: JobEstimate; offer?: { planned: PlanEstimate; limitUsd: number; dailyLeftUsd?: number } } & AboutJob)
  /** Any other reason a job parks for the user. `raiseToUsd`: what a yes to a spent dollar budget lets the whole job spend. */
  | ({ type: 'parked'; kind: ParkKind; from: AgentPhase; reason: string; missing: string[]; raiseToUsd?: number } & AboutJob)
  /**
   * Policy asked the user whether an agent may do something: `action` is the command or named action, `reason` why it asks.
   * `also` lists the other actions the same job waits for, so one message asks about all of them.
   */
  | ({ type: 'approval'; id: string; job?: string; role: string; action: string; reason: string; also?: string[] } & About)
  /** A phase has run for the escalation time without finishing. */
  | ({ type: 'stalled'; phase: string; minutes: number } & AboutJob)
  /** The sweep found an agent whose process is gone. */
  | ({ type: 'dead_agent'; agent: string } & AboutJob)
  /** The watcher restarted a job whose agent had died. Informational: nothing to answer. */
  | ({ type: 'recovered'; agent: string; phase: string; attempt: number; max: number } & AboutJob)
  | ({ type: 'done'; outcome: string; branch: string; costUsd: number; checkout?: CheckoutWork; unverified?: string } & AboutJob)
  | ({ type: 'cancelled'; checkout?: CheckoutWork } & AboutJob)
  /** A job moved from one phase to the next. `milestone` says what finished. Informational: nothing to answer. */
  | ({ type: 'checkpoint'; milestone: string; from: string; to: string; elapsedMinutes: number; costUsd: number; expected?: Expected } & AboutJob)
  /** An agent posted a progress line saying it is blocked. */
  | ({ type: 'blocked'; agent: string; text: string } & AboutJob)
  /** Everything in flight. `job` is the job whose orchestrator speaks it, the first listed. Informational. */
  | ({ type: 'digest'; job: string; jobs: DigestEntry[] } & About)
  /** Once a local day: what MIND spent, job by job, which jobs wait on a budget, and the week so far. `job` routes it to an orchestrator. Informational. */
  | ({ type: 'daily_summary'; job: string; date: string; todayUsd: number; capUsd: number; weekUsd: number; jobs: DailySummaryJob[]; parkedOnBudget: { job: string; title: string; reason: string }[] } & About)
  /** Issue triage found new or updated issues. Nothing is written to GitHub until the user answers. */
  | ({ type: 'triage'; items: TriageNoticeItem[] } & About)
  /** Something a schedule has to say. `owner` is the orchestrator that speaks it; `key` makes it say-once. Informational. */
  | ({ type: 'schedule_notice'; schedule: string; owner: string; title: string; key: string } & ScheduleNews & About)
  /** The kill switch was thrown. `halted` are the jobs whose agents were stopped. Informational. */
  | ({ type: 'stopped'; by: 'user-cli' | 'persona'; reason?: string; halted: { job: string; title: string; phase: string }[]; queued: number } & About)
  /** The kill switch was lifted. `resumed` are the jobs that go on from where they stopped. Informational. */
  | ({ type: 'resumed'; resumed: { job: string; title: string; phase: string }[] } & About)
  /** A system health check turned warn or fail. Raised once. `fix` is the exact command that puts it right, when there is one; `look` is a read-only command that shows more. Nothing is waiting on a reply. */
  | ({ type: 'ops_alert'; check: string; title: string; status: 'warn' | 'fail'; detail: string; fix?: string; look?: string } & About)
  /** A check that raised an alert is ok again. Informational. */
  | ({ type: 'ops_recovered'; check: string; title: string } & About)
  /** The morning system report, once a local day. Informational. */
  | ({ type: 'ops_report' } & OpsReport & About)
  /** `mind notify test`: proves a message reaches the user. Nothing is waiting on it. */
  | ({ type: 'test' } & About);

export type UserEventType = UserEvent['type'];

/** Ways a job ends. While other jobs run, their notices are held for a moment and told together. */
export type EndedEvent = Extract<UserEvent, { type: 'done' | 'cancelled' }>;
export type ApprovalEvent = Extract<UserEvent, { type: 'approval' }>;
export const isEnded = (e: UserEvent): e is EndedEvent => e.type === 'done' || e.type === 'cancelled';
export const isApproval = (e: UserEvent): e is ApprovalEvent => e.type === 'approval';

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
    case 'daily_summary':
      return `daily_summary:${e.date}`;
    case 'triage':
      return `triage:${e.at}`;
    case 'schedule_notice':
      return `schedule_notice:${e.key}`;
    case 'stopped':
    case 'resumed':
      return `${e.type}:${e.at}`;
    case 'ops_alert':
    case 'ops_recovered':
      return `${e.type}:${e.check}:${e.at}`;
    case 'ops_report':
      return `ops_report:${e.date}`;
    case 'done':
    case 'cancelled':
      return `${e.type}:${e.job}`;
    default:
      return `${e.type}:${e.job}:${e.at}`;
  }
}
