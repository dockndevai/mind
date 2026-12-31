import { z } from 'zod';
import { jobId, skillName, TIERS } from './agents.js';

/** Jobs, phases and the files the harness keeps for them (ADR-0011, ADR-0016). Job types are data, not code. */
export const JOB_TYPES = ['feature', 'review', 'cleanup'] as const;
/** Phases an agent works in. `intake` is a job just created, before it is admitted. */
export const WORK_PHASES = ['intake', 'plan', 'plan_review', 'build', 'test', 'review', 'execute'] as const;
export const TERMINAL_PHASES = ['done', 'cancelled'] as const;
export const PHASES = ['queued', ...WORK_PHASES, 'need_human', ...TERMINAL_PHASES] as const;
export const RUNNERS = ['stub', 'claude'] as const;
/** A runner as stored. Jobs from before OpenHands was removed (ADR-0022) carry on with Claude Code, which did their work there too. */
export const storedRunner = z.preprocess((v) => (v === 'openhands' ? 'claude' : v), z.enum(RUNNERS));
/**
 * Where a job's agents work (ARCHITECTURE: Worktrees). `direct`: every agent in the project's own checkout, on the
 * branch it has checked out, one after another. `worktree`: each agent in its own git worktree on its own branch.
 */
export const WORK_MODES = ['direct', 'worktree'] as const;
export type WorkMode = (typeof WORK_MODES)[number];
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
/** The longest brief, or brief update, a job takes: the orchestrator's account of what the user wants, kept as `brief.md`. */
export const MAX_BRIEF_CHARS = 20_000;
/** Words that approve a plan or a delivery. Anything else is feedback. */
export const APPROVAL_WORDS = ['approve', 'yes', 'go', 'lgtm', 'ok', 'build'] as const;

/** What a job can run out of. `agent_cost` is one run's cap; `daily_cost` is all jobs' spend today; the rest are the whole job's. */
export const BUDGET_NAMES = ['agent_cost', 'job_cost', 'job_turns', 'job_minutes', 'over_estimate', 'daily_cost'] as const;
export type BudgetName = (typeof BUDGET_NAMES)[number];
export const BUDGET_LABELS: Record<BudgetName, string> = {
  agent_cost: 'per-agent cost',
  job_cost: 'job cost',
  job_turns: 'job turns',
  job_minutes: 'job time',
  over_estimate: 'over-estimate',
  daily_cost: 'daily cost',
};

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
  /** The plan passed review but touches files another job past planning on the same repository also touches. Approving builds in parallel anyway. */
  parallel_overlap: { retry: false, approveTo: 'build', otherwise: 'plan' },
  review_question: { retry: true },
  review_blocked: { retry: false, approveTo: 'done', otherwise: 'build' },
  /** An agent tried something policy asks the user about. Answered through the approval requests, not `human_answer`. */
  awaiting_approval: { retry: false },
  /** A budget ran out. Approving raises it and carries on; the only other way out is cancelling. */
  budget_exceeded: { retry: false },
  /** Direct mode: the checkout has uncommitted changes before the first build. Approving builds on top of them; any other answer checks again. */
  dirty_checkout: { retry: false, approveTo: 'build', otherwise: 'build' },
  /** Direct mode: the checkout cannot be made ready for the build, such as a `git pull --ff-only` that failed. Any answer tries again. */
  checkout_blocked: { retry: true },
  /** Direct mode: the work passed and its branch has commits its upstream lacks. `push` has the harness push them, `done` ends the job without. */
  push_approval: { retry: false },
  /** The kill switch (`mind stop all`) halted the job. Only `mind resume` moves it on, in the same Claude session. */
  stopped: { retry: false },
  /** The harness ran the plan's test commands and one failed, after the builder had its rounds to fix it. Reply `accept` to go on unverified; anything else goes back to the builder. */
  verification_failed: { retry: false },
  /** The secret scan found something that looks like a credential in the diff. Reply `allow` to record it as not a secret; anything else goes back to the builder. */
  secret_detected: { retry: false },
} as const satisfies Record<string, ParkRule>;
export type ParkKind = keyof typeof PARK_KINDS;
export const PARK_KIND_NAMES = Object.keys(PARK_KINDS) as [ParkKind, ...ParkKind[]];

interface ParkRule {
  retry: boolean;
  approveTo?: AgentPhase | 'done';
  otherwise?: AgentPhase;
}

const agentPhase = z.enum(AGENT_PHASES as [AgentPhase, ...AgentPhase[]]);

/**
 * A secret the scan found, with the value masked. `fingerprint` is a hash of the rule, the file and the matched value,
 * so a finding the user allowed is recognised again without the value being kept anywhere.
 */
export const secretFindingSchema = z.object({
  file: nonEmpty,
  line: z.number().int().nonnegative(),
  rule: nonEmpty,
  /** The first four characters and `***`. */
  preview: nonEmpty,
  fingerprint: nonEmpty,
});
export type SecretFinding = z.infer<typeof secretFindingSchema>;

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
  /** How many past problems and lessons its prompt held. Unset when nobody looked, as for a job from before MIND did. */
  told: z.object({ problems: z.number().int().nonnegative(), lessons: z.number().int().nonnegative() }).optional(),
  outputLines: z.number().int().nonnegative().optional(),
  costUsd: z.number().nonnegative().optional(),
  /** Input tokens summed over every attempt: fresh input, cache writes and cache reads. */
  inputTokens: z.number().int().nonnegative().optional(),
  outputTokens: z.number().int().nonnegative().optional(),
  /** Claude Code's session id for the latest attempt, so a stopped agent can be resumed where it was. */
  sessionId: nonEmpty.optional(),
  /** Milliseconds the agent ran, summed over every attempt. */
  runMs: z.number().int().nonnegative().optional(),
  /** Conversation turns, summed over every attempt. */
  turns: z.number().int().nonnegative().optional(),
});
export type AgentRecord = z.infer<typeof agentRecordSchema>;

export const APPROVAL_OUTCOMES = ['approved', 'denied', 'expired'] as const;

/** One request a parked job waits on. `grants` are the exact commands that run once it is approved, for this job only. */
export const parkApprovalSchema = z.object({
  id: nonEmpty,
  /** The command line the agent tried. */
  command: nonEmpty,
  grants: z.array(nonEmpty),
  status: z.enum(['pending', ...APPROVAL_OUTCOMES]),
});
export type ParkApproval = z.infer<typeof parkApprovalSchema>;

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
  /** For `awaiting_approval`: the requests, and which are answered. */
  approvals: z.array(parkApprovalSchema).optional(),
  /** For `budget_exceeded`: which budget, its ceiling and what was spent. */
  budget: z.object({ name: z.enum(BUDGET_NAMES), limit: z.number(), spent: z.number() }).optional(),
  /** The agent session to pick up again when the phase resumes. */
  session: z.object({ agentId: nonEmpty, sessionId: nonEmpty }).optional(),
  /** For `secret_detected`: what the scan found, and whether it found it just before a push. */
  findings: z.array(secretFindingSchema).optional(),
  atPush: z.boolean().optional(),
});
export type Park = z.infer<typeof parkSchema>;

/** One time the watcher, or a person, restarted a job whose agent had died. The job's recoveries are what the limit counts. */
export const recoverySchema = z.object({ at: isoTime, agentId: nonEmpty, phase: agentPhase, reason: nonEmpty });
export type Recovery = z.infer<typeof recoverySchema>;

/** A push the harness ran for a direct-mode job, after the user said push. */
export const pushRecordSchema = z.object({
  at: isoTime,
  remote: nonEmpty,
  /** The remote branch pushed to, such as `refs/heads/main`. */
  target: nonEmpty,
  commits: z.number().int().nonnegative(),
  ok: z.boolean(),
  /** What git said. */
  detail: z.string(),
});
export type PushRecord = z.infer<typeof pushRecordSchema>;

/** Commits a direct-mode job's branch has that its upstream lacks, and where they would go. */
export const pushTargetSchema = z.object({ upstream: nonEmpty, commits: z.number().int().positive() });
export type PushTarget = z.infer<typeof pushTargetSchema>;

/** A direct-mode job's hold on the project's own checkout. Its presence is what makes a job direct. */
export const checkoutSchema = z.object({
  /** The branch checked out when the job was created. Every agent works and commits on it. */
  branch: nonEmpty,
  /** The user said to build on top of uncommitted changes. */
  dirtyApproved: z.boolean().optional(),
  /** The last push the harness ran for the job. */
  push: pushRecordSchema.optional(),
});
export type Checkout = z.infer<typeof checkoutSchema>;

/** Where a job's agents work. A job created before work modes existed has no `checkout` and is a worktree job. */
export const workModeOf = (job: Pick<Job, 'checkout'>): WorkMode => (job.checkout === undefined ? 'worktree' : 'direct');

export const historyEntrySchema = z.object({ at: isoTime, from: z.enum(PHASES), to: z.enum(PHASES), event: nonEmpty, note: z.string().optional(), /** Why it happened, or what was done about it: the telling lines of a failed test, the critique, the builder's commits, the user's answer. */ detail: z.string().optional() });
export type HistoryEntry = z.infer<typeof historyEntrySchema>;

/** The figures of a `JobEstimate` a job keeps for itself, so its spend can be compared with them later. */
export const jobEstimateSchema = z.object({
  costUsd: z.number().nonnegative(),
  minutes: z.number().nonnegative(),
  tokens: z.number().nonnegative(),
  basis: z.enum(['similar', 'project', 'type', 'defaults']),
});
export type StoredEstimate = z.infer<typeof jobEstimateSchema>;

/** What the job's own plan says the work after planning takes: its `## Estimate` section, read when the plan was reviewed. */
export const planEstimateSchema = z.object({
  costUsd: z.object({ low: z.number().nonnegative(), high: z.number().positive() }),
  minutes: z.object({ low: z.number().nonnegative(), high: z.number().positive() }),
});
export type PlanEstimate = z.infer<typeof planEstimateSchema>;

/** `job.json`. Only the harness writes it. */
export const jobSchema = z.object({
  id: jobId,
  type: z.enum(JOB_TYPES),
  project: nonEmpty,
  title: nonEmpty,
  issue: nonEmpty.optional(),
  /** The orchestrator that started the job. Its notices are delivered through it. Unset for a job started from the command line. */
  orchestrator: nonEmpty.optional(),
  /**
   * Set only on the coordinator's read-only copy of a job that runs on a remote worker (ADR-0019). The worker's own
   * `job.json` never has it, and the coordinator's harness refuses every event for a job that does.
   */
  worker: jobId.optional(),
  tags: z.array(nonEmpty),
  phase: z.enum(PHASES),
  /** Plan reviews completed so far. */
  planRounds: z.number().int().nonnegative(),
  /** Reviews that said fail, over the job's life. Drives the ledger's `plan_rejected`. */
  planRejections: z.number().int().nonnegative().default(0),
  planFirst: z.boolean(),
  runner: storedRunner,
  /** Absolute path of the git repository the job works on. */
  repo: nonEmpty,
  /** The commit agents' worktrees start from, resolved when the job was created. A direct-mode job moves it when a pull before the build brings commits. */
  baseRef: nonEmpty,
  /** Set for a direct-mode job: its agents work in `repo` itself, on this branch. Unset: each agent has its own worktree. */
  checkout: checkoutSchema.optional(),
  createdAt: isoTime,
  updatedAt: isoTime,
  park: parkSchema.optional(),
  /** Where a queued job goes once it has a slot. Unset means the job's first phase. */
  resumeAt: agentPhase.optional(),
  /** Critique or the user's words to hand the next run of the phase. */
  feedback: z.string().optional(),
  /** Newest bus message the harness has read from `harness`'s inbox. */
  inboxCursor: nonEmpty.optional(),
  /** Exact commands the user approved mid-job. Added to every agent's allow list for this job only. */
  grants: z.array(nonEmpty).optional(),
  /** The agent session the next run of the phase continues, and what to tell it. Cleared when that agent starts. */
  resume: z.object({ agentId: nonEmpty, sessionId: nonEmpty, note: nonEmpty }).optional(),
  /** Each time the job was resumed after its agent died, oldest first. */
  recoveries: z.array(recoverySchema).optional(),
  /** Times the user raised the budgets by approving a stop. Each raise adds one more multiple of every ceiling. Approving a held plan clears it, since that sets a new amount. */
  budgetRaises: z.number().int().nonnegative().optional(),
  /** Why the job went on without its tests passing: no runnable test command, or the user accepted a failure. Shown on its done notice. */
  unverified: nonEmpty.optional(),
  /** Times the harness sent the builder back because the plan's test commands failed. */
  verifyRounds: z.number().int().nonnegative().optional(),
  /** Fingerprints of secret findings the user allowed for this job. */
  allowedSecrets: z.array(nonEmpty).optional(),
  /** What a job like this was expected to take when it was created, from finished jobs. `basis: 'defaults'` means there was no history, and the over-estimate budget skips the job. */
  estimate: jobEstimateSchema.optional(),
  /** What the newest reviewed plan expects. It replaces `estimate` wherever the user is told what to expect. */
  planned: planEstimateSchema.optional(),
  /** Dollars the user approved for the whole job when they approved its held plan. It replaces the job cost, turn and over-estimate ceilings. */
  approvedUsd: z.number().positive().optional(),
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

/** What an agent's process reported when it ended. */
export interface AgentExit {
  agentId: string;
  code: number | null;
  outputLines?: number;
  costUsd?: number;
  inputTokens?: number;
  outputTokens?: number;
  turns?: number;
  /** Why it failed, in a line for the user, when the runner knows. */
  error?: string;
}

export type Block = { kind: 'approval'; approvals: ParkApproval[] } | { kind: 'budget'; budget: BudgetName; limit: number; spent: number };

/** Everything that can happen to a job. `next` is the only place that reacts to them. Each carries its time. */
export type JobEvent = { at: string } & (
  | { type: 'slot'; granted: boolean }
  | { type: 'agent_started'; agent: AgentRecord }
  | ({ type: 'agent_exited' } & AgentExit)
  /** The agent stopped because of something the user must decide: a request waiting for approval, or a budget. */
  | ({ type: 'agent_blocked'; block: Block } & AgentExit)
  | { type: 'budget_exceeded'; budget: BudgetName; limit: number; spent: number }
  /** An approval request the job waits on was answered, or expired. */
  | { type: 'approval_answered'; approvalId: string; status: (typeof APPROVAL_OUTCOMES)[number]; answer?: string }
  /** `note` replaces the park's default reason. */
  | { type: 'agent_lost'; agentId: string; note?: string }
  /** The agents' processes are gone and the job picks up again where they stopped. `resumable`: the first of them has a session to continue. */
  | { type: 'agent_recovered'; agentIds: string[]; reason: string; resumable: boolean }
  /** `fix`: what the builder committed after a problem sent the job back to it. */
  | { type: 'outputs_ok'; fix?: string }
  /** `blame` names the agents whose output is missing. It defaults to the phase's own agent. */
  | { type: 'outputs_missing'; missing: string[]; noVerdict?: boolean; blame?: string[] }
  /** `push`: for a direct-mode job whose review passed, the commits its upstream lacks. The job then waits for the user to say push or done. */
  | { type: 'verdict'; verdict: Verdict; critique?: string; push?: PushTarget; planned?: PlanEstimate }
  /** The plan passed review, but `files` are also in the plan of `other`, a job on the same repository that is past planning. */
  | { type: 'plan_overlap'; other: string; otherTitle: string; files: string[] }
  | { type: 'question'; asker: string; question: string; messageId: string }
  | { type: 'timeout' }
  /** `budgetUsd`: what the whole job may spend, when the answer approves a held plan. */
  | { type: 'human_answer'; answer: string; budgetUsd?: number }
  /** Direct mode: the checkout is not ready for the build. The harness found it before any agent started. */
  | { type: 'checkout_blocked'; kind: 'dirty_checkout' | 'checkout_blocked'; reason: string }
  /** Direct mode: a pull before the build brought commits, so the job's base moves to the new HEAD. */
  | { type: 'base_moved'; baseRef: string }
  /** Direct mode: what the push the user asked for did. */
  | { type: 'push_result'; push: Omit<PushRecord, 'at'> }
  /** A test command of the plan failed. `rounds` is how many times the builder may be sent back. `tail` is the command's output, scrubbed. */
  | { type: 'verify_failed'; command: string; exitCode: number | null; tail: string; maxRounds: number }
  /** The plan's test commands include some that policy runs only with the user's yes. They are asked about together, before any of them runs. */
  | { type: 'verify_blocked'; approvals: ParkApproval[] }
  /** The plan's test commands were run. `unverified` says why the job goes on without them having passed. */
  | { type: 'verify_done'; unverified?: string }
  /** The scan found secrets in the work, or in the commits about to be pushed. */
  | { type: 'secrets_found'; findings: SecretFinding[]; atPush?: boolean }
  | { type: 'cancel' }
  /** The kill switch halted the job while agents ran. `session`: the lead agent's Claude session, kept so the resume continues it. */
  | { type: 'stop'; reason?: string; session?: { agentId: string; sessionId: string } }
  /** The kill switch was lifted: a job parked `stopped` goes back to the queue at the phase it left. */
  | { type: 'unstop' }
);
export type JobEventType = JobEvent['type'];

/** Why `next` refused an event. A returned value, never thrown, so callers decide what to do. */
export interface JobError {
  error: string;
}
export const isJobError = (r: Job | JobError): r is JobError => 'error' in r;
