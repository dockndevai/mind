import { z } from 'zod';
import { jobId } from './agents.js';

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

/** `<MIND home>/harness.json`. Every key is optional. */
export const harnessConfigSchema = z.object({
  /** An agent still running after this long is stopped and the job parks. */
  phaseTimeoutMinutes: z.number().positive().default(90),
  /** Cap on one claude run's spend, passed as `--max-budget-usd`. */
  maxBudgetUsdPerAgent: z.number().positive().default(5),
  watcher: watcherConfigSchema.default(watcherConfigSchema.parse({})),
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
  policy: z.string().min(1).optional(),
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
