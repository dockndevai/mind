import { z } from 'zod';
import { jobId } from './agents.js';
import { WORK_MODES } from './jobs.js';
import { PROGRESS_MODES } from './progress.js';

/** Config and bookkeeping files of the harness. All live under `<MIND home>` (ADR-0010, ADR-0016). */
const nonEmpty = z.string().min(1);
const isoTime = z.iso.datetime({ offset: true });

/** `<MIND home>/tiers.json`: which model each tier runs. Values are passed to `claude --model`. */
export const tiersSchema = z.object({ high: nonEmpty, mid: nonEmpty, low: nonEmpty });
export type TierModels = z.infer<typeof tiersSchema>;
export const DEFAULT_TIERS: TierModels = { high: 'claude-opus-5-5', mid: 'claude-sonnet-5-5', low: 'claude-sonnet-5-5' };

/** What the watcher's sweep flags and when. Minutes unless named otherwise. */
export const watcherConfigSchema = z.object({
  stallWarnMinutes: z.number().positive().default(30),
  stallEscalateMinutes: z.number().positive().default(90),
  deadPidGraceMinutes: z.number().nonnegative().default(2),
  /** Seconds between sweeps of `mind watch`. */
  intervalSeconds: z.number().positive().default(60),
});
export type WatcherConfig = z.infer<typeof watcherConfigSchema>;

/**
 * How much the user hears while jobs run (ARCHITECTURE: Talking to the user). `progress` is `checkpoints` (the default:
 * a short notice at each phase change, and a digest of everything running) or `quiet` (only what needs the user,
 * stalls, blocked agents and the end). `digestMinutes` is the longest between two digests.
 */
export const notifyConfigSchema = z.object({
  progress: z.enum(PROGRESS_MODES).default('checkpoints'),
  digestMinutes: z.number().positive().default(30),
});
export type NotifyConfig = z.infer<typeof notifyConfigSchema>;

/**
 * What happens when the Mac sleeps or restarts mid-job (ARCHITECTURE: Recovery). `autoResume`: the watcher resumes a job
 * whose agent died, from its checkpoint, in the same Claude session. `maxAutoResumes` is the most it does for one job
 * before it parks the job for the user. `keepAwake`: on macOS, `mind job run` holds `caffeinate -i` while it runs.
 */
export const recoveryConfigSchema = z.object({
  autoResume: z.boolean().default(true),
  maxAutoResumes: z.number().int().nonnegative().default(2),
  keepAwake: z.boolean().default(true),
});
export type RecoveryConfig = z.infer<typeof recoveryConfigSchema>;

/**
 * What a job may spend before it parks for the user. Each is a ceiling for the whole job, not a single run. A user who
 * approves a parked job raises every ceiling by one more multiple, so the next stop comes later.
 */
export const budgetsConfigSchema = z.object({
  /** Dollars across every agent and attempt of the job. */
  jobCostUsd: z.number().positive().default(20),
  /** Conversation turns across every agent and attempt. Claude Code reports turns per run; it has no flag to cap them. */
  jobTurns: z.number().int().positive().default(400),
  /** Minutes agents of the job spent running, summed. Time parked or queued does not count. */
  jobMinutes: z.number().positive().default(240),
});
export type BudgetsConfig = z.infer<typeof budgetsConfigSchema>;

/**
 * Confinement of a job agent's shell through Claude Code's own sandbox (macOS Seatbelt, Linux bubblewrap). Writes stay
 * inside the agent's worktree, the job's directory minus the files the harness owns, the repository's object store and
 * the agent's own branch refs, and the temp directory. Network is the policy's `network.allowedDomains`.
 */
export const sandboxConfigSchema = z.object({
  enabled: z.boolean().default(true),
  /** More places a sandboxed command may write, such as a package manager's store. Absolute paths. */
  extraWritePaths: z.array(z.string().min(1)).default([]),
});
export type SandboxConfig = z.infer<typeof sandboxConfigSchema>;

/** `<MIND home>/harness.json`. Every key is optional. */
export const harnessConfigSchema = z.object({
  /** An agent still running after this long is stopped and the job parks. */
  phaseTimeoutMinutes: z.number().positive().default(90),
  /** Cap on one claude run's spend, passed as `--max-budget-usd`. */
  maxBudgetUsdPerAgent: z.number().positive().default(5),
  /** The watcher removes the worktrees of jobs that ended more than this many days ago. Branches and job directories stay. */
  pruneWorktreesAfterDays: z.number().positive().default(14),
  /** Where agents of a new local job work: `direct` in the project's own checkout, `worktree` each in its own git worktree. A project's `project.json` can override it. */
  workMode: z.enum(WORK_MODES).default('direct'),
  watcher: watcherConfigSchema.default(watcherConfigSchema.parse({})),
  budgets: budgetsConfigSchema.default(budgetsConfigSchema.parse({})),
  sandbox: sandboxConfigSchema.default(sandboxConfigSchema.parse({})),
  notify: notifyConfigSchema.default(notifyConfigSchema.parse({})),
  recovery: recoveryConfigSchema.default(recoveryConfigSchema.parse({})),
});
export type HarnessConfig = z.infer<typeof harnessConfigSchema>;

/**
 * `<MIND home>/projects/<project>/project.json`: the project registry entry. Every key is optional, so a file that
 * only sets `maxActiveJobs` still reads. `repos` are absolute paths of the git repositories the project owns, and a
 * job started in one of them belongs to the project. `policy` is the project's policy overrides file, absolute or
 * relative to the project's directory; it defaults to `policy.json` beside this file.
 */
export const projectConfigSchema = z.object({
  name: jobId.optional(),
  repos: z.array(z.string().min(1)).default([]),
  maxActiveJobs: z.number().int().positive().default(1),
  /** Overrides `harness.json`'s `workMode` for this project's jobs. */
  workMode: z.enum(WORK_MODES).optional(),
  policy: z.string().min(1).optional(),
  /**
   * The remote worker that runs this project's jobs, by id (ADR-0019). `repos` then name paths on that worker's
   * machine, which the coordinator never reads.
   */
  worker: jobId.optional(),
});
export type ProjectConfig = z.infer<typeof projectConfigSchema>;

/** One line of `state/watcher/alerts.jsonl`. An alert is active from `raised` until a later `cleared` for the same key. */
export const alertSchema = z.object({
  ts: isoTime,
  /** A job id, or `role:<name>` for an alert about a role. */
  subject: nonEmpty,
  kind: nonEmpty,
  status: z.enum(['raised', 'cleared']),
  message: z.string(),
  job: jobId.optional(),
});
export type Alert = z.infer<typeof alertSchema>;
