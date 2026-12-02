import { z } from 'zod';
import { jobId, skillName, TIERS } from './agents.js';

/** Jobs, phases and the files the harness keeps for them (ADR-0011, ADR-0016). Job types are data, not code. */
export const JOB_TYPES = ['feature', 'review', 'cleanup'] as const;
/** Phases an agent works in. `intake` is a job just created, before it is admitted. */
export const WORK_PHASES = ['intake', 'plan', 'plan_review', 'build', 'test', 'review', 'execute'] as const;
export const TERMINAL_PHASES = ['done', 'cancelled'] as const;
export const PHASES = ['queued', ...WORK_PHASES, 'need_human', ...TERMINAL_PHASES] as const;
export const RUNNERS = ['stub', 'claude'] as const;
export const AGENT_STATUSES = ['pending', 'running', 'done', 'failed', 'lost', 'stopped', 'standing'] as const;

const isoTime = z.iso.datetime({ offset: true });
const nonEmpty = z.string().min(1);

export type JobType = (typeof JOB_TYPES)[number];
export type Phase = (typeof PHASES)[number];
/** A phase in which an agent runs. `intake` has none. */
export type AgentPhase = Exclude<(typeof WORK_PHASES)[number], 'intake'>;
export type RunnerId = (typeof RUNNERS)[number];
export type AgentStatus = (typeof AGENT_STATUSES)[number];

export const isTerminal = (p: Phase): p is (typeof TERMINAL_PHASES)[number] => (TERMINAL_PHASES as readonly string[]).includes(p);
/** A phase that holds the project's slot: someone is, or should be, working. */
export const isActive = (p: Phase): boolean => (WORK_PHASES as readonly string[]).includes(p);

/** What a phase needs from its agent. A section is a Markdown heading that must be followed by text. */
export interface PhaseSpec {
  role: string;
  tier: (typeof TIERS)[number];
  /** File in the job directory the agent writes. Build has none: its output is a branch and `helpers/<id>.md`. */
  deliverable: string | null;
  sections: readonly string[];
  /** The deliverable's first line must be `verdict: pass|fail|need-human`. */
  verdict: boolean;
}

export const AGENT_PHASES = WORK_PHASES.filter((p): p is AgentPhase => p !== 'intake');

/** ARCHITECTURE: What each phase must produce. */
export const PHASE_SPECS: Record<AgentPhase, PhaseSpec> = {
  plan: { role: 'planner', tier: 'high', deliverable: 'plan.md', sections: ['Goal', 'Acceptance', 'Files likely touched', 'Test commands', 'Out of scope', 'Agents needed'], verdict: false },
  plan_review: { role: 'plan-reviewer', tier: 'high', deliverable: 'plan-review.md', sections: [], verdict: true },
  build: { role: 'builder', tier: 'low', deliverable: null, sections: [], verdict: false },
  test: { role: 'test-author', tier: 'mid', deliverable: 'qa.md', sections: ['Smoke', 'Regression', 'Manual', 'Automation'], verdict: false },
  review: { role: 'reviewer', tier: 'high', deliverable: 'review.md', sections: [], verdict: true },
  execute: { role: 'executor', tier: 'high', deliverable: 'result.md', sections: ['Summary', 'Actions'], verdict: false },
};

export interface JobTypeSpec {
  /** In order. */
  phases: readonly AgentPhase[];
  /** A phase that runs only when the job carries one of these tags. */
  optional: Partial<Record<AgentPhase, readonly string[]>>;
}

export const JOB_TYPE_SPECS: Record<JobType, JobTypeSpec> = {
  feature: { phases: ['plan', 'plan_review', 'build', 'test', 'review'], optional: { test: ['ui', 'e2e', 'qa'] } },
  review: { phases: ['execute'], optional: {} },
  cleanup: { phases: ['execute'], optional: {} },
};

/** Plan review gives up after this many reviews that fail. */
export const MAX_PLAN_ROUNDS = 3;
export const PLAN_REVIEW_VERDICTS = ['pass', 'fail', 'need-human'] as const;
export type Verdict = (typeof PLAN_REVIEW_VERDICTS)[number];
/** Words that approve a plan or a delivery. Anything else is feedback. */
export const APPROVAL_WORDS = ['approve', 'yes', 'go', 'lgtm', 'ok', 'build'] as const;

/**
 * Why a job is parked. `retry` kinds re-run the phase when the user answers. `approvable` kinds
 * read the answer: an approval word moves on to `approveTo`, anything else is feedback for `otherwise`.
 */
export const PARK_KINDS = {
  missing_outputs: { retry: true },
  no_verdict: { retry: true },
  agent_failed: { retry: true },
  timeout: { retry: true },
  agent_question: { retry: true },
  plan_hold: { retry: false, approveTo: 'build', otherwise: 'plan' },
  rounds_exhausted: { retry: false, approveTo: 'build', otherwise: 'plan' },
  verdict_need_human: { retry: false, approveTo: 'build', otherwise: 'plan' },
  review_question: { retry: true },
  review_blocked: { retry: false, approveTo: 'done', otherwise: 'build' },
} as const satisfies Record<string, ParkRule>;
export type ParkKind = keyof typeof PARK_KINDS;
export const PARK_KIND_NAMES = Object.keys(PARK_KINDS) as [ParkKind, ...ParkKind[]];

interface ParkRule {
  retry: boolean;
  approveTo?: AgentPhase | 'done';
  otherwise?: AgentPhase;
}

const agentPhase = z.enum(AGENT_PHASES as [AgentPhase, ...AgentPhase[]]);

/** One agent that worked, or is working, on a job. Several attempts at one phase share a record. */
export const agentRecordSchema = z.object({
  /** The role for a phase agent, the filling agent's id for a helper. */
  id: nonEmpty,
  role: nonEmpty,
  kind: z.enum(['phase', 'helper']),
  phase: agentPhase,
  tier: z.enum(TIERS),
  model: nonEmpty,
  /** Why this model, when the choice was not just the tier's (reviewer never shares the builder's model). */
  modelNote: nonEmpty.optional(),
  scope: z.enum(['phase', 'job']),
  skills: z.array(skillName),
  /** Library skills equipped on the resident who fills the seat. */
  skillsUsed: z.array(skillName).default([]),
  feeds: z.literal('builder').optional(),
  /** True when a roster resident fills the seat. */
  resident: z.boolean().default(false),
  status: z.enum(AGENT_STATUSES),
  attempts: z.number().int().nonnegative(),
  pid: z.number().int().positive().optional(),
  branch: nonEmpty,
  worktree: nonEmpty,
  startedAt: isoTime.optional(),
  endedAt: isoTime.optional(),
  exitCode: z.number().int().nullable().optional(),
  outputLines: z.number().int().nonnegative().optional(),
  costUsd: z.number().nonnegative().optional(),
  /** Input tokens summed over every attempt: fresh input, cache writes and cache reads. */
  inputTokens: z.number().int().nonnegative().optional(),
  outputTokens: z.number().int().nonnegative().optional(),
});
export type AgentRecord = z.infer<typeof agentRecordSchema>;

export const parkSchema = z.object({
  /** The phase the job was in. */
  from: agentPhase,
  kind: z.enum(PARK_KIND_NAMES),
  reason: nonEmpty,
  /** The exact items a check found missing. */
  missing: z.array(nonEmpty).default([]),
  /** For `agent_question`: who asked and which message. */
  asker: nonEmpty.optional(),
  messageId: nonEmpty.optional(),
  /** The job parked because the watcher found the agent's process gone. The watcher says so itself. */
  lost: z.boolean().optional(),
});
export type Park = z.infer<typeof parkSchema>;

export const historyEntrySchema = z.object({ at: isoTime, from: z.enum(PHASES), to: z.enum(PHASES), event: nonEmpty, note: z.string().optional() });
export type HistoryEntry = z.infer<typeof historyEntrySchema>;

/** `job.json`. Only the harness writes it. */
export const jobSchema = z.object({
  id: jobId,
  type: z.enum(JOB_TYPES),
  project: nonEmpty,
  title: nonEmpty,
  issue: nonEmpty.optional(),
  /** The orchestrator that started the job. Its notices are delivered through it. Unset for a job started from the command line. */
  orchestrator: nonEmpty.optional(),
  tags: z.array(nonEmpty),
  phase: z.enum(PHASES),
  /** Plan reviews completed so far. */
  planRounds: z.number().int().nonnegative(),
  /** Reviews that said fail, over the job's life. Drives the ledger's `plan_rejected`. */
  planRejections: z.number().int().nonnegative().default(0),
  planFirst: z.boolean(),
  runner: z.enum(RUNNERS),
  /** Absolute path of the git repository the job works on. */
  repo: nonEmpty,
  /** The commit agents' worktrees start from, resolved when the job was created. */
  baseRef: nonEmpty,
  createdAt: isoTime,
  updatedAt: isoTime,
  park: parkSchema.optional(),
  /** Where a queued job goes once it has a slot. Unset means the job's first phase. */
  resumeAt: agentPhase.optional(),
  /** Critique or the user's words to hand the next run of the phase. */
  feedback: z.string().optional(),
  /** Newest bus message the harness has read from `harness`'s inbox. */
  inboxCursor: nonEmpty.optional(),
  agents: z.array(agentRecordSchema),
  history: z.array(historyEntrySchema),
});
export type Job = z.infer<typeof jobSchema>;

export interface JobCost {
  costUsd: number;
  inputTokens: number;
  outputTokens: number;
}

/** What a job has spent so far: the sum over its agents. Agents that reported nothing count as zero. */
export function jobCost(job: Pick<Job, 'agents'>): JobCost {
  return job.agents.reduce<JobCost>(
    (sum, a) => ({ costUsd: sum.costUsd + (a.costUsd ?? 0), inputTokens: sum.inputTokens + (a.inputTokens ?? 0), outputTokens: sum.outputTokens + (a.outputTokens ?? 0) }),
    { costUsd: 0, inputTokens: 0, outputTokens: 0 },
  );
}

/** Everything that can happen to a job. `next` is the only place that reacts to them. Each carries its time. */
export type JobEvent = { at: string } & (
  | { type: 'slot'; granted: boolean }
  | { type: 'agent_started'; agent: AgentRecord }
  | { type: 'agent_exited'; agentId: string; code: number | null; outputLines?: number; costUsd?: number; inputTokens?: number; outputTokens?: number }
  | { type: 'agent_lost'; agentId: string }
  | { type: 'outputs_ok' }
  /** `blame` names the agents whose output is missing. It defaults to the phase's own agent. */
  | { type: 'outputs_missing'; missing: string[]; noVerdict?: boolean; blame?: string[] }
  | { type: 'verdict'; verdict: Verdict; critique?: string }
  | { type: 'question'; asker: string; question: string; messageId: string }
  | { type: 'timeout' }
  | { type: 'human_answer'; answer: string }
  | { type: 'cancel' }
);
export type JobEventType = JobEvent['type'];

/** Why `next` refused an event. A returned value, never thrown, so callers decide what to do. */
export interface JobError {
  error: string;
}
export const isJobError = (r: Job | JobError): r is JobError => 'error' in r;
