import { z } from 'zod';
import { jobId, TIERS } from './agents.js';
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
 * stalls, blocked agents and the end). `digestMinutes` is the time between two digests while an agent works.
 */
export const notifyConfigSchema = z.object({
  progress: z.enum(PROGRESS_MODES).default('checkpoints'),
  digestMinutes: z.number().positive().default(10),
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
  /**
   * A job parks when it has spent this multiple of its own estimate (`job.estimate.costUsd`), before the next phase.
   * 0 turns the check off. A job with no usable estimate (no history to go on) is never checked.
   */
  overEstimateFactor: z.number().nonnegative().default(1.5),
  /**
   * The estimate check never parks a job that has spent less than this. Estimates that rest on a few tiny jobs come out
   * at cents, and a real job would stop for the user before its plan was done. Raises multiply it like the other ceilings.
   */
  overEstimateMinUsd: z.number().nonnegative().default(5),
  /** Dollars spent across every job in one local calendar day. A job that starts a phase past it parks; the cap resets at local midnight. */
  dailyCostUsd: z.number().positive().default(30),
  /** The local hour (0 to 23) at or after which the watcher sends the day's spend summary, once a day. `null` turns the summary off. */
  dailySummaryHour: z.number().int().min(0).max(23).nullable().default(21),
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

/**
 * The nightly reflection that turns the routing record and ended jobs into lessons (ARCHITECTURE: Learning). The
 * watcher starts it once per local day at or after `hour`. It is one run on `tier` that may spend up to `maxCostUsd`.
 */
export const learningConfigSchema = z.object({
  enabled: z.boolean().default(true),
  /** Local hour of day, 0 to 23. The default is before the orchestrators' 4am session reset. */
  hour: z.number().int().min(0).max(23).default(3),
  /** The most days of records one reflection reads. */
  windowDays: z.number().int().min(1).max(90).default(14),
  tier: z.enum(TIERS).default('mid'),
  maxCostUsd: z.number().positive().default(1),
});
export type LearningConfig = z.infer<typeof learningConfigSchema>;

/**
 * The knowledge graph derived from MIND's own files (ARCHITECTURE: Ontology and graph). The watcher rebuilds it at most
 * every `rebuildEveryMinutes`, without waiting for it.
 */
export const graphConfigSchema = z.object({
  rebuildEveryMinutes: z.number().positive().default(15),
});
export type GraphConfig = z.infer<typeof graphConfigSchema>;

/** `owner/name` of a GitHub repository. The first character is never `-`, so it cannot be read as a flag. */
export const GITHUB_REPO = /^[A-Za-z0-9][A-Za-z0-9-]*\/(?!\.+$)[A-Za-z0-9_.-]+$/;

/**
 * Issue triage (ARCHITECTURE: Issue triage). `repos` are GitHub repositories to read, on top of the repositories of
 * registered projects whose origin is on GitHub. One run classifies at most `maxIssuesPerRun` new or updated issues in
 * one `claude` run on `tier` that may spend up to `maxCostUsdPerRun`. Nothing is ever written to GitHub without the user's yes.
 */
export const triageConfigSchema = z.object({
  repos: z.array(z.string().regex(GITHUB_REPO, 'must look like owner/name')).default([]),
  maxIssuesPerRun: z.number().int().min(1).max(100).default(20),
  tier: z.enum(TIERS).default('low'),
  maxCostUsdPerRun: z.number().positive().default(1),
});
export type TriageConfig = z.infer<typeof triageConfigSchema>;

/**
 * The system steward (ARCHITECTURE: System steward). `checkEveryMinutes` is the longest between two runs of the health
 * checks by the watcher; `null` turns them off. The battery is read on every sweep besides. `reportHour` is the local hour at or after which the morning system report goes out, once a
 * day; `null` turns it off. `autoFix` lists the ids of the safe fixes the steward may apply by itself: only ids from its
 * own registry take effect, and anything not listed is only reported. The disk limits are free gigabytes.
 */
export const opsConfigSchema = z.object({
  checkEveryMinutes: z.number().positive().nullable().default(5),
  reportHour: z.number().int().min(0).max(23).nullable().default(8),
  autoFix: z.array(nonEmpty).default(['clear-stale-locks', 'rotate-logs', 'prune-worktrees']),
  /** `needs_user`: a notice only for a failure, or a warning just the user can act on. `all`: every warning, and every recovery too. */
  tell: z.enum(['needs_user', 'all']).default('needs_user'),
  diskWarnGb: z.number().positive().default(10),
  diskFailGb: z.number().positive().default(5),
});
export type OpsConfig = z.infer<typeof opsConfigSchema>;

/**
 * Verified done (ARCHITECTURE: Jobs and phases). Before review the harness runs the plan's test commands itself.
 * A failure sends the builder back at most `maxRounds` times, then parks the job.
 */
export const verifyConfigSchema = z.object({
  enabled: z.boolean().default(true),
  /** Longest one command may run. */
  timeoutMinutes: z.number().positive().default(15),
  maxRounds: z.number().int().nonnegative().default(2),
});
export type VerifyConfig = z.infer<typeof verifyConfigSchema>;

/** The secret scan (ARCHITECTURE: Governance). `gitleaks`: also run it, when it is installed. */
export const secretsConfigSchema = z.object({
  enabled: z.boolean().default(true),
  gitleaks: z.boolean().default(true),
});
export type SecretsConfig = z.infer<typeof secretsConfigSchema>;

/** A skill in the public directory: `owner/repo@skill`. */
export const SKILL_REF = /^([A-Za-z0-9][A-Za-z0-9-]*\/[A-Za-z0-9._-]+)@([^@\s/][^@/]*)$/;

/**
 * Skills for job agents (ADR-0023). `defaults` are the skills an agent of a role always has: a library skill's name, or
 * `owner/repo@skill` to add it from the public directory the first time a build needs it. `helper` is every hired helper.
 * With `autoAdd`, a job may also add skills its plan asks for. Only skills by a `trusted` publisher (an owner, or one
 * `owner/repo`), with no audit warning, are added without the user, and always after the high tier's review.
 */
export const skillsConfigSchema = z.object({
  autoAdd: z.boolean().default(true),
  maxNewPerJob: z.number().int().min(0).max(5).default(2),
  trusted: z.array(z.string().regex(/^[A-Za-z0-9][A-Za-z0-9-]*(\/[A-Za-z0-9._-]+)?$/, 'must look like owner or owner/repo')).default(['anthropics', 'vercel-labs', 'android', 'microsoft', 'openai', 'expo', 'supabase', 'prisma', 'aws', 'obra/superpowers']),
  defaults: z.record(z.string(), z.array(nonEmpty)).default({
    builder: ['obra/superpowers@systematic-debugging', 'obra/superpowers@verification-before-completion'],
    'test-author': ['obra/superpowers@verification-before-completion'],
    helper: ['obra/superpowers@verification-before-completion'],
  }),
});
export type SkillsConfig = z.infer<typeof skillsConfigSchema>;

/** `<MIND home>/harness.json`. Every key is optional. */
export const harnessConfigSchema = z.object({
  /** An agent still running after this long is stopped and the job parks. */
  phaseTimeoutMinutes: z.number().positive().default(90),
  /** Cap on one claude run's spend, passed as `--max-budget-usd`. */
  maxBudgetUsdPerAgent: z.number().positive().default(5),
  /** The watcher removes the worktrees of jobs that ended more than this many days ago. Branches and job directories stay. */
  pruneWorktreesAfterDays: z.number().positive().default(14),
  /** Jobs that run at once on this machine, over all projects. The rest wait in the queue. */
  maxRunningJobs: z.number().int().positive().default(6),
  /**
   * Where agents of a new local job work: `direct` in the project's own checkout, `worktree` each in its own git worktree.
   * A project's `project.json` can override it. Without that, a job for a checkout another job is using gets worktrees.
   */
  workMode: z.enum(WORK_MODES).default('direct'),
  watcher: watcherConfigSchema.default(watcherConfigSchema.parse({})),
  budgets: budgetsConfigSchema.default(budgetsConfigSchema.parse({})),
  sandbox: sandboxConfigSchema.default(sandboxConfigSchema.parse({})),
  notify: notifyConfigSchema.default(notifyConfigSchema.parse({})),
  learning: learningConfigSchema.default(learningConfigSchema.parse({})),
  recovery: recoveryConfigSchema.default(recoveryConfigSchema.parse({})),
  triage: triageConfigSchema.default(triageConfigSchema.parse({})),
  ops: opsConfigSchema.default(opsConfigSchema.parse({})),
  graph: graphConfigSchema.default(graphConfigSchema.parse({})),
  verify: verifyConfigSchema.default(verifyConfigSchema.parse({})),
  secrets: secretsConfigSchema.default(secretsConfigSchema.parse({})),
  skills: skillsConfigSchema.default(skillsConfigSchema.parse({})),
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
  maxActiveJobs: z.number().int().positive().default(4),
  /** Overrides `harness.json`'s `workMode` for this project's jobs. `direct` here also keeps them one after another on a checkout. */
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
