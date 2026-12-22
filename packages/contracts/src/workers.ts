import { z } from 'zod';
import { jobId } from './agents.js';
import { alertSchema } from './harness.js';
import { JOB_TYPES, MAX_BRIEF_CHARS, RUNNERS } from './jobs.js';
import { approvalSchema } from './policy.js';

/**
 * Remote workers (ADR-0019). A worker is a machine that runs jobs in its own MIND home and repository checkout. It
 * connects out to the coordinator over HTTP, with a token only it and the coordinator's hash of it know. Everything
 * that crosses the connection is one of the shapes below, so the coordinator exposes a fixed set of verbs and never a shell.
 */
const isoTime = z.iso.datetime({ offset: true });
const nonEmpty = z.string().min(1);

export const workerId = jobId.max(40);

/** `<coordinator MIND home>/state/workers/<id>/worker.json`. The token itself is never stored there, only its SHA-256. */
export const workerRecordSchema = z.object({
  id: workerId,
  createdAt: isoTime,
  tokenHash: z.string().regex(/^[0-9a-f]{64}$/),
  lastSeenAt: isoTime.optional(),
  /** What the worker said about itself the last time it connected. */
  info: z.object({ platform: nonEmpty, node: nonEmpty, mindVersion: nonEmpty }).optional(),
});
export type WorkerRecord = z.infer<typeof workerRecordSchema>;

const commandId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/);
const commandBase = { id: commandId, createdAt: isoTime };

/** What a worker is asked to do. The coordinator never sends a command line, only these. */
export const workerCommandSchema = z.discriminatedUnion('type', [
  z.object({
    ...commandBase,
    type: z.literal('job.new'),
    params: z.object({
      title: nonEmpty.max(200),
      project: jobId,
      /** A repository on the worker. Unset means the project's first repository in the worker's own registry. */
      repo: nonEmpty.max(1024).optional(),
      type: z.enum(JOB_TYPES).optional(),
      tags: z.array(nonEmpty.max(32)).max(10).default([]),
      planFirst: z.boolean().default(false),
      /** Unset leaves it to the worker's own settings and what is installed there. */
      runner: z.enum(RUNNERS).optional(),
      issue: nonEmpty.max(64).optional(),
      orchestrator: nonEmpty.max(128).optional(),
      baseRef: nonEmpty.max(256).optional(),
      /** The orchestrator's brief, which the worker writes as the job's `brief.md`. */
      brief: nonEmpty.max(MAX_BRIEF_CHARS).optional(),
    }),
  }),
  z.object({ ...commandBase, type: z.literal('job.answer'), params: z.object({ job: jobId, text: nonEmpty.max(5000) }) }),
  z.object({ ...commandBase, type: z.literal('job.cancel'), params: z.object({ job: jobId }) }),
  z.object({ ...commandBase, type: z.literal('approval.answer'), params: z.object({ approval: z.string().regex(/^ap_[0-9a-f]{8}$/), answer: nonEmpty.max(500) }) }),
]);
export type WorkerCommand = z.infer<typeof workerCommandSchema>;

export const workerResultSchema = z.object({
  id: commandId,
  ok: z.boolean(),
  /** One sentence for whoever asked. */
  message: z.string().max(2000),
  /** For `job.new`: the id of the job the worker created. */
  job: jobId.optional(),
  at: isoTime,
});
export type WorkerResult = z.infer<typeof workerResultSchema>;

/** The files of a job directory the coordinator mirrors: `job.json`, `notes.md` and the deliverables at its top level. Logs, prompts and worktrees stay on the worker. */
export const MIRRORED_FILE = /^(?:job\.json|notes\.md|[A-Za-z0-9][A-Za-z0-9._-]*\.md)$/;
export const MAX_MIRRORED_FILE_BYTES = 128 * 1024;

export const workerReportSchema = z.object({
  info: workerRecordSchema.shape.info.optional(),
  /** Jobs whose files changed since the last report, by directory name. */
  jobs: z.array(z.object({ id: jobId, files: z.record(z.string().regex(MIRRORED_FILE), z.string().max(MAX_MIRRORED_FILE_BYTES)) })).max(200).default([]),
  /** Requests that are new or changed since the last report. */
  approvals: z.array(approvalSchema).max(500).default([]),
  /** Every alert the worker's watcher has open for its jobs, sent whenever the set changes. Absent means unchanged, empty means none. */
  alerts: z.array(alertSchema.pick({ subject: true, kind: true, message: true, job: true })).max(200).optional(),
  results: z.array(workerResultSchema).max(100).default([]),
});
export type WorkerReport = z.infer<typeof workerReportSchema>;

/** How long after its last request a worker still counts as connected. A worker long-polls for 20 seconds and reports within 2. */
export const WORKER_ONLINE_MS = 60_000;
