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

/** Files under `<MIND home>/state/`. */
export const MEMORY_FILES = { ledger: 'ledger.jsonl', decisions: 'decisions.jsonl', lessons: 'lessons.json' } as const;

export const MAX_LESSONS = 50;
