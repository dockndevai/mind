import { z } from 'zod';

/** What was learned across jobs. The files live under `<MIND home>/state/` (ADR-0016). */
export const LEDGER_JOB_TYPES = ['feature', 'review', 'cleanup'] as const;
export const LEDGER_OUTCOMES = ['completed', 'failed', 'plan_rejected', 'escalated'] as const;
export const LEDGER_AGENT_KINDS = ['phase', 'helper', 'watcher'] as const;
export const LEDGER_SCOPES = ['phase', 'job'] as const;

const isoTime = z.iso.datetime({ offset: true });
const nonEmpty = z.string().min(1);

/** One line of `ledger.jsonl`: how one agent did on one job. */
export const ledgerEntrySchema = z.object({
  ts: isoTime,
  job: nonEmpty,
  project: nonEmpty,
  type: z.enum(LEDGER_JOB_TYPES),
  outcome: z.enum(LEDGER_OUTCOMES),
  planRounds: z.number().int().nonnegative(),
  role: nonEmpty,
  kind: z.enum(LEDGER_AGENT_KINDS),
  model: nonEmpty,
  /** Skills the agent was hired or assigned for. */
  skills: z.array(nonEmpty),
  scope: z.enum(LEDGER_SCOPES),
  outputLines: z.number().int().nonnegative(),
  /** Library skills equipped for the job, so a skill that keeps failing can be flagged (ADR-0013). */
  skillsUsed: z.array(nonEmpty),
});
export type LedgerEntry = z.infer<typeof ledgerEntrySchema>;
export type LedgerOutcome = LedgerEntry['outcome'];

/** A correction from the user. An element of `lessons.json`, newest first. */
export const lessonSchema = z.object({
  text: nonEmpty,
  addedAt: isoTime,
  /** Set once the user has been shown that the lesson was learned. */
  shownAt: isoTime.optional(),
});
export type Lesson = z.infer<typeof lessonSchema>;
export const lessonsFileSchema = z.array(lessonSchema);

/** One line of `decisions.jsonl`. A decision is never edited; a later one supersedes it. */
export const decisionSchema = z.object({
  id: nonEmpty,
  ts: isoTime,
  title: nonEmpty,
  decision: nonEmpty,
  rationale: nonEmpty,
  project: nonEmpty.optional(),
  supersedes: nonEmpty.optional(),
});
export type Decision = z.infer<typeof decisionSchema>;

/** The caller supplies everything except what the store assigns. */
export type NewDecision = Omit<Decision, 'id' | 'ts' | 'supersedes'>;

export const ROUTING_LANES = ['self', 'helper', 'advisor', 'job'] as const;
export const ROUTING_OUTCOMES = ['worked', 'partial', 'failed'] as const;

const oneLine = (max: number) => z.string().trim().min(1).max(max).regex(/^[^\r\n]*$/, 'must be a single line');

/** What kind of task it was: a short kebab-case slug the orchestrator reuses, such as `research` or `repo-change`. */
export const routingKindSchema = z
  .string()
  .min(1)
  .max(48)
  .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, 'must be a kebab-case slug such as research or repo-change');

/** One line of `routing.jsonl`: how one handled task went in the lane and model the orchestrator chose. */
export const routingRecordSchema = z.object({
  at: isoTime,
  /** The agent id of the orchestrator that chose the lane. */
  orchestrator: nonEmpty,
  kind: routingKindSchema,
  task: oneLine(200),
  lane: z.enum(ROUTING_LANES),
  model: z.string().trim().min(1).max(64),
  outcome: z.enum(ROUTING_OUTCOMES),
  /** The user had to correct or redo the result. */
  corrected: z.boolean(),
  costUsd: z.number().nonnegative().optional(),
  jobId: nonEmpty.optional(),
  /** What to do differently next time. */
  note: oneLine(300).optional(),
});
export type RoutingRecord = z.infer<typeof routingRecordSchema>;
export type RoutingLane = RoutingRecord['lane'];
export type RoutingOutcome = RoutingRecord['outcome'];

/** The caller supplies everything except the time, which the store assigns. */
export type NewRoutingRecord = Omit<RoutingRecord, 'at'>;

/** Files under `<MIND home>/state/`. */
export const MEMORY_FILES = { ledger: 'ledger.jsonl', decisions: 'decisions.jsonl', lessons: 'lessons.json', routing: 'routing.jsonl' } as const;

export const MAX_LESSONS = 50;
