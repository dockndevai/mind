import type { HarnessConfig } from '@openclaw-mind/contracts';
import type { LiveSnapshot } from '@openclaw-mind/inventory';
import { z } from 'zod';

/** What a check looks at. `inventory` is the machine itself: its scan and its battery. */
export const OPS_AREAS = ['gateway', 'channel', 'plugins', 'watcher', 'jobs', 'budget', 'disk', 'memory', 'learning', 'agents', 'locks', 'logs', 'inventory'] as const;
export type OpsArea = (typeof OPS_AREAS)[number];

export const CHECK_STATUSES = ['ok', 'warn', 'fail'] as const;
export type CheckStatus = (typeof CHECK_STATUSES)[number];

/**
 * What one check found, in words a person reads in a chat message. `fixId` names a safe fix in the registry that
 * would put it right. `command` is what the user runs to put it right when the steward cannot, written out exactly.
 * `look` is a read-only command that only shows more, for a finding no command fixes.
 */
export interface CheckResult {
  status: CheckStatus;
  detail: string;
  fixId?: string;
  command?: string;
  look?: string;
}

/** One OpenClaw plugin MIND installed, as far as OpenClaw can say. */
export interface PluginState {
  id: string;
  /** The tools its manifest declares. */
  declaredTools: string[];
  /** Whether OpenClaw knows the plugin at all. */
  installed: boolean;
  enabled: boolean;
  loaded: boolean;
  registeredTools: string[];
  errors: string[];
}

/** The chat channel the user talks to MIND on. */
export interface ChannelState {
  channel: string;
  configured: boolean;
  linked: boolean;
  running: boolean;
  connected: boolean;
  /** OpenClaw's own words for how it is doing, if it gave any. */
  health?: string | undefined;
  lastError?: string | undefined;
}

/**
 * Everything the checks need from outside MIND's files: OpenClaw, the machine and the harness's prune. The CLI supplies
 * the real ones, tests supply fakes. A probe that throws becomes a `fail` for the check that asked.
 */
export interface OpsProbes {
  gatewayRunning(): Promise<boolean>;
  /** null when no orchestrator has a chat channel. */
  channel(): Promise<ChannelState | null>;
  plugins(): Promise<PluginState[]>;
  live(): Promise<LiveSnapshot>;
  /** The harness's own prune, so the steward removes worktrees the way the watcher does. */
  prune(opts: { olderThanDays: number; apply: boolean }): Promise<{ job: string; worktrees: string[] }[]>;
  /** A machine scan now. */
  rescan(): Promise<unknown>;
}

export interface OpsContext {
  home: string;
  now: Date;
  /** The whole `harness.json`; `config.ops` is the steward's part. */
  config: HarnessConfig;
  probes: OpsProbes;
  /** Whether a process exists. Tests say; the real one asks the system. */
  isAlive(pid: number): boolean;
  /** Seconds the machine has been up, for telling a lock from before the last boot. */
  uptimeSeconds?: (() => number) | undefined;
}

/** One row of the check registry. */
export interface Check {
  id: string;
  title: string;
  area: OpsArea;
  /** The check is not repeated before this many minutes pass, when the sweep asks. `mind ops check` always repeats it. */
  minIntervalMinutes?: number;
  /** How long the check may take before it counts as failed. Default 90 seconds. */
  timeoutMs?: number;
  /** A warning from this check is worth a message, because only the user can act on it. A failure always is. */
  warnNeedsUser?: true;
  /** Cheap, and too pressing to wait its turn: read on every sweep, and told before anything else. */
  urgent?: true;
  /** Undefined when the machine gave no reading this time: the last result stands for up to an hour. */
  run(ctx: OpsContext): Promise<CheckResult | undefined>;
}

/** One row of the safe-fix registry. */
export interface SafeFix {
  id: string;
  title: string;
  /** What it does, and what it never does. */
  description: string;
  run(ctx: OpsContext): Promise<{ ok: boolean; detail: string }>;
}

export const checkRecordSchema = z.object({
  id: z.string().min(1),
  title: z.string(),
  area: z.enum(OPS_AREAS),
  status: z.enum(CHECK_STATUSES),
  detail: z.string(),
  fixId: z.string().optional(),
  command: z.string().optional(),
  look: z.string().optional(),
  /** When the check last ran. */
  checkedAt: z.iso.datetime({ offset: true }),
  /** When it first had this status, unbroken. */
  since: z.iso.datetime({ offset: true }),
});
export type CheckRecord = z.infer<typeof checkRecordSchema>;

/** `state/ops/health.json`: the latest result of every check, and what recovered lately so a notice that failed to send goes out later. */
export const healthFileSchema = z.object({
  version: z.literal(1).default(1),
  checkedAt: z.iso.datetime({ offset: true }),
  checks: z.array(checkRecordSchema),
  recovered: z.array(z.object({ id: z.string().min(1), title: z.string(), at: z.iso.datetime({ offset: true }) })).default([]),
});
export type HealthFile = z.infer<typeof healthFileSchema>;

/** One line of `state/ops/fixes.jsonl`. */
export const fixLineSchema = z.object({
  ts: z.iso.datetime({ offset: true }),
  fix: z.string().min(1),
  by: z.enum(['auto', 'user']),
  ok: z.boolean(),
  detail: z.string(),
  /** The check that asked for it, when the steward chose to run it. */
  check: z.string().optional(),
});
export type FixLine = z.infer<typeof fixLineSchema>;
