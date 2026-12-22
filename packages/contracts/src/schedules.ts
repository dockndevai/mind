import { isAbsolute } from 'node:path';
import { z } from 'zod';
import { jobId } from './agents.js';
import { JOB_TYPES, MAX_BRIEF_CHARS } from './jobs.js';

/** ARCHITECTURE: Schedules. Work that recurs: a small cadence grammar, three kinds of action, and the files that record them. */

// ---- cadence --------------------------------------------------------------------------------------------------------

/** The least a schedule may wait between runs. */
export const MIN_EVERY_MINUTES = 15;
/** The most an `every` cadence may wait: a week. Anything rarer is a weekly or monthly cadence. */
export const MAX_EVERY_MINUTES = 7 * 24 * 60;

export const WEEKDAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const;
export type Weekday = (typeof WEEKDAYS)[number];

/** A parsed cadence. Times are local to the machine. */
export type Cadence =
  | { kind: 'every'; minutes: number }
  /** Every so many minutes from `from` to `to` each day, both in minutes after midnight. */
  | { kind: 'window'; minutes: number; from: number; to: number }
  | { kind: 'daily' | 'weekdays'; hour: number; minute: number }
  | { kind: 'weekly'; day: number; hour: number; minute: number }
  | { kind: 'monthly'; day: number; hour: number; minute: number };

export const CADENCE_GRAMMAR = 'every <N>m|h (at least 15m), every <N>m|h HH:MM-HH:MM for only those hours each day, daily HH:MM, weekdays HH:MM, weekly <mon..sun> HH:MM, monthly <1-28> HH:MM, in local time';

export type CadenceResult = { ok: true; cadence: Cadence } | { ok: false; error: string };

const TIME = /^([01]?\d|2[0-3]):([0-5]\d)$/;

const timeOf = (text: string | undefined): { hour: number; minute: number } | undefined => {
  const m = TIME.exec(text ?? '');
  return m === null ? undefined : { hour: Number(m[1]), minute: Number(m[2]) };
};

/** Parses a cadence at the boundary. Anything else is refused with a message that names the grammar. */
export function parseCadence(input: string): CadenceResult {
  const parts = input.trim().toLowerCase().split(/\s+/);
  const bad = (why: string): CadenceResult => ({ ok: false, error: `${why}. A cadence is ${CADENCE_GRAMMAR}.` });
  const [head, a, b, extra] = parts;
  if (head === 'every') {
    const m = /^(\d+)(m|h)$/.exec(a ?? '');
    if (m === null || extra !== undefined) return bad(`"${input}" is not an interval`);
    const minutes = Number(m[1]) * (m[2] === 'h' ? 60 : 1);
    if (minutes < MIN_EVERY_MINUTES) return bad(`"${input}" is more often than every ${MIN_EVERY_MINUTES} minutes`);
    if (minutes > MAX_EVERY_MINUTES) return bad(`"${input}" is rarer than every 7 days; use weekly or monthly`);
    if (b === undefined) return { ok: true, cadence: { kind: 'every', minutes } };
    const [start, end] = b.split('-').map(timeOf);
    if (start === undefined || end === undefined || b.split('-').length !== 2) return bad(`"${input}" needs its hours as HH:MM-HH:MM`);
    const [from, to] = [start.hour * 60 + start.minute, end.hour * 60 + end.minute];
    if (from >= to) return bad(`"${input}" needs hours that end later the same day`);
    return { ok: true, cadence: { kind: 'window', minutes, from, to } };
  }
  if (head === 'daily' || head === 'weekdays') {
    const t = timeOf(a);
    return t === undefined || b !== undefined ? bad(`"${input}" needs a time as HH:MM after "${head}"`) : { ok: true, cadence: { kind: head, ...t } };
  }
  if (head === 'weekly') {
    const day = (WEEKDAYS as readonly string[]).indexOf(a ?? '');
    const t = timeOf(b);
    return day < 0 || t === undefined || extra !== undefined ? bad(`"${input}" needs a day (mon..sun) and a time as HH:MM`) : { ok: true, cadence: { kind: 'weekly', day, ...t } };
  }
  if (head === 'monthly') {
    const day = /^\d{1,2}$/.test(a ?? '') ? Number(a) : 0;
    const t = timeOf(b);
    return day < 1 || day > 28 || t === undefined || extra !== undefined ? bad(`"${input}" needs a day of the month from 1 to 28 and a time as HH:MM`) : { ok: true, cadence: { kind: 'monthly', day, ...t } };
  }
  return bad(`"${input}" is not a cadence`);
}

const clock = (minutes: number): { hour: number; minute: number } => ({ hour: Math.floor(minutes / 60), minute: minutes % 60 });
const interval = (minutes: number): string => (minutes % 60 === 0 ? `every ${minutes / 60}h` : `every ${minutes}m`);
const hhmm = (c: { hour: number; minute: number }): string => `${String(c.hour).padStart(2, '0')}:${String(c.minute).padStart(2, '0')}`;

/** The canonical text of a cadence: what is stored and shown. */
export function formatCadence(c: Cadence): string {
  switch (c.kind) {
    case 'every':
      return interval(c.minutes);
    case 'window':
      return `${interval(c.minutes)} ${hhmm(clock(c.from))}-${hhmm(clock(c.to))}`;
    case 'daily':
    case 'weekdays':
      return `${c.kind} ${hhmm(c)}`;
    case 'weekly':
      return `weekly ${WEEKDAYS[c.day]} ${hhmm(c)}`;
    case 'monthly':
      return `monthly ${c.day} ${hhmm(c)}`;
  }
}

/** A local wall-clock time. A time the clock skips (a spring-forward gap) lands after the gap; a time it repeats takes the first. */
const local = (y: number, mo: number, d: number, c: { hour: number; minute: number }): Date => new Date(y, mo, d, c.hour, c.minute, 0, 0);

/**
 * The first run strictly after `after`. Pure: it depends only on its arguments and the machine's time zone.
 * `every` without hours counts from `after`, so a chain of runs keeps its spacing; the others are fixed local times of day.
 */
export function nextRun(c: Cadence, after: Date): Date {
  const y = after.getFullYear();
  const mo = after.getMonth();
  const d = after.getDate();
  switch (c.kind) {
    case 'every':
      return new Date(after.getTime() + c.minutes * 60_000);
    case 'window':
      for (let i = 0; i <= 1; i++) {
        for (let t = c.from; t <= c.to; t += c.minutes) {
          const slot = local(y, mo, d + i, clock(t));
          if (slot > after) return slot;
        }
      }
      throw new Error('unreachable: tomorrow always holds the first slot of the window');
    case 'daily': {
      const today = local(y, mo, d, c);
      return today > after ? today : local(y, mo, d + 1, c);
    }
    case 'weekdays':
    case 'weekly':
      for (let i = 0; i <= 7; i++) {
        const day = local(y, mo, d + i, c);
        const dow = day.getDay();
        if (day > after && (c.kind === 'weekly' ? dow === c.day : dow >= 1 && dow <= 5)) return day;
      }
      throw new Error('unreachable: a week always holds a matching day');
    case 'monthly': {
      const thisMonth = local(y, mo, c.day, c);
      return thisMonth > after ? thisMonth : local(y, mo + 1, c.day, c);
    }
  }
}

/**
 * The latest run due at `at` that is after `anchor` (the last run that was handled, or when the schedule began), or
 * undefined when none is due. After downtime this is the one slot to run: earlier missed slots are not a backlog.
 */
export function latestDue(c: Cadence, anchor: Date, at: Date): Date | undefined {
  if (c.kind === 'every') {
    const step = c.minutes * 60_000;
    const k = Math.floor((at.getTime() - anchor.getTime()) / step);
    return k < 1 ? undefined : new Date(anchor.getTime() + k * step);
  }
  // Fixed times of day do not depend on where the walk starts, and no cadence here is rarer than 31 days.
  // A window has a slot every day, so two days back is enough, and at every 15 minutes that is under 200 slots.
  let cursor = new Date(Math.max(anchor.getTime(), at.getTime() - (c.kind === 'window' ? 2 : 35) * 86_400_000));
  let last: Date | undefined;
  for (let i = 0; i < 200; i++) {
    const n = nextRun(c, cursor);
    if (n > at) break;
    last = n;
    cursor = n;
  }
  return last;
}

// ---- actions --------------------------------------------------------------------------------------------------------

/**
 * The maintenance commands a schedule may run, each a fixed argument list of the `mind` CLI. There is no free-form
 * shell: a schedule names one of these and nothing more. `repo` says the command takes a repository.
 */
export const SCHEDULE_COMMANDS = {
  'machine-scan': { args: ['machine', 'scan'], repo: false },
  reflect: { args: ['reflect'], repo: false },
  triage: { args: ['triage', 'run'], repo: true },
  'ops-check': { args: ['ops', 'check'], repo: false },
  'ops-report': { args: ['ops', 'report'], repo: false },
} as const;
export type ScheduleCommandName = keyof typeof SCHEDULE_COMMANDS;
export const SCHEDULE_COMMAND_NAMES = Object.keys(SCHEDULE_COMMANDS) as [ScheduleCommandName, ...ScheduleCommandName[]];

const absolutePath = z.string().trim().min(1).max(1024).refine(isAbsolute, 'must be an absolute path');
const text = (max: number) => z.string().trim().min(1).max(max);

export const jobActionSchema = z
  .object({
    kind: z.literal('job'),
    jobType: z.enum(JOB_TYPES),
    repo: absolutePath.optional(),
    project: jobId.max(64).optional(),
    brief: text(MAX_BRIEF_CHARS),
  })
  .strict()
  .refine((a) => a.repo !== undefined || a.project !== undefined, { message: 'give repo, or project', path: ['repo'] });

export const agentActionSchema = z.object({ kind: z.literal('agent'), agentId: z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/, 'must be an agent id: lowercase letters, digits and hyphens'), prompt: text(4000) }).strict();

export const commandActionSchema = z
  .object({ kind: z.literal('command'), name: z.enum(SCHEDULE_COMMAND_NAMES), repo: absolutePath.optional() })
  .strict()
  .refine((a) => a.repo === undefined || SCHEDULE_COMMANDS[a.name].repo, { message: 'only triage takes a repo', path: ['repo'] });

export const scheduleActionSchema = z.union([jobActionSchema, agentActionSchema, commandActionSchema]);
export type JobAction = z.infer<typeof jobActionSchema>;
export type AgentAction = z.infer<typeof agentActionSchema>;
export type CommandAction = z.infer<typeof commandActionSchema>;
export type ScheduleAction = z.infer<typeof scheduleActionSchema>;

/** The `mind` arguments a command action runs (before `--home`). */
export const commandArgs = (a: CommandAction): string[] => [...SCHEDULE_COMMANDS[a.name].args, ...(a.repo === undefined ? [] : ['--repo', a.repo])];

// ---- the records ----------------------------------------------------------------------------------------------------

const isoTime = z.iso.datetime({ offset: true });

/** A cadence as the user wrote it, stored in its canonical form. */
export const cadenceText = z
  .string()
  .superRefine((s, ctx) => {
    const r = parseCadence(s);
    if (!r.ok) ctx.addIssue({ code: 'custom', message: r.error });
  })
  .transform((s) => {
    const r = parseCadence(s);
    return r.ok ? formatCadence(r.cadence) : s;
  });

export const scheduleIdSchema = z.string().regex(/^[a-z0-9][a-z0-9-]{0,47}$/, 'must be lowercase letters, digits and hyphens');
const title = text(200);
const maxCost = z.number().positive().max(10_000);

/** One entry of `state/schedules.json`. */
export const scheduleSchema = z
  .object({
    id: scheduleIdSchema,
    title,
    cadence: cadenceText,
    action: scheduleActionSchema,
    enabled: z.boolean(),
    /** The orchestrator that gets this schedule's notices. */
    owner: scheduleIdSchema,
    createdAt: isoTime,
    createdBy: text(100),
    lastRunAt: isoTime.optional(),
    lastOutcome: z.string().max(600).optional(),
    maxCostUsdPerRun: maxCost.optional(),
  })
  .strict();
export type Schedule = z.infer<typeof scheduleSchema>;

export const MAX_SCHEDULES = 50;
export const schedulesFileSchema = z.array(scheduleSchema).max(MAX_SCHEDULES);

/** What it takes to add a schedule. The id, owner and creator come from whoever adds it. */
export const newScheduleSchema = z.object({ title, cadence: cadenceText, action: scheduleActionSchema, maxCostUsdPerRun: maxCost.optional() }).strict();
export type NewSchedule = z.infer<typeof newScheduleSchema>;

/** What may change on a schedule. */
export const scheduleUpdateSchema = z
  .object({ enabled: z.boolean().optional(), cadence: cadenceText.optional(), title: title.optional(), maxCostUsdPerRun: maxCost.nullable().optional() })
  .strict()
  .refine((u) => Object.keys(u).length > 0, 'give something to change: enabled, cadence, title or maxCostUsdPerRun');
export type ScheduleUpdate = z.infer<typeof scheduleUpdateSchema>;

export const RUN_OUTCOMES = ['started', 'skipped', 'failed'] as const;

/** One line of `state/schedules/runs.jsonl`: what happened to one due slot. */
export const runRecordSchema = z
  .object({
    scheduleId: scheduleIdSchema,
    /** The due time this run is for, as an ISO time. A manual run uses the moment it was asked for. */
    slot: isoTime,
    startedAt: isoTime,
    outcome: z.enum(RUN_OUTCOMES),
    detail: z.string().max(600),
    jobId: z.string().optional(),
    /** Set for a run someone asked for; it does not move the schedule's own clock. */
    manual: z.literal(true).optional(),
  })
  .strict();
export type RunRecord = z.infer<typeof runRecordSchema>;
