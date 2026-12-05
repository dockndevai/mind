import { GITHUB_REPO } from '@openclaw-mind/contracts';
import { z } from 'zod';

export const ISSUE_TYPES = ['bug', 'feature', 'question', 'docs', 'chore', 'spam'] as const;
export const SEVERITIES = ['critical', 'high', 'medium', 'low'] as const;
export const ACTIONS = ['label', 'reply', 'fix', 'dismiss'] as const;
export const STATUSES = ['new', 'labelled', 'replied', 'fixing', 'dismissed'] as const;
export type Action = (typeof ACTIONS)[number];
export type Status = (typeof STATUSES)[number];
export type Severity = (typeof SEVERITIES)[number];

const iso = z.iso.datetime({ offset: true });
export const repoName = z.string().regex(GITHUB_REPO);

/** What the classifier concluded about one issue, after the harness has checked and cleaned it. */
export const classificationSchema = z.object({
  type: z.enum(ISSUE_TYPES),
  severity: z.enum(SEVERITIES),
  area: z.string().min(1).max(40),
  summary: z.string().min(1).max(160),
  duplicateOf: z.number().int().positive().optional(),
  /** Only labels the repository already has, spelled as it spells them. */
  suggestedLabels: z.array(z.string().min(1)).max(5).default([]),
  suggestedReply: z.string().min(1).max(500).optional(),
  fixable: z.boolean(),
  fixBrief: z.string().min(1).max(1200).optional(),
});
export type Classification = z.infer<typeof classificationSchema>;

/** A write to GitHub the user has been asked about. It is exactly what the approval shows, and what runs if the answer is yes. */
export const pendingSchema = z.object({
  kind: z.enum(['label', 'reply']),
  approvalId: z.string().min(1),
  labels: z.array(z.string().min(1)).optional(),
  body: z.string().min(1).optional(),
  askedAt: iso,
  /** Set while a process is sending it, so a second process does not. */
  sendingAt: iso.optional(),
  attempts: z.number().int().nonnegative().default(0),
});
export type Pending = z.infer<typeof pendingSchema>;

export const queueItemSchema = z.object({
  /** `T12`: short enough to say in a chat message. */
  id: z.string().regex(/^T\d+$/),
  repo: repoName,
  number: z.number().int().positive(),
  url: z.string().min(1),
  title: z.string(),
  classification: classificationSchema,
  status: z.enum(STATUSES),
  jobId: z.string().min(1).optional(),
  /** Scrubbed start of the issue text, kept so a fix job's brief can carry it. Untrusted. */
  excerpt: z.string().default(''),
  /** The issue's `updatedAt` when it was classified. */
  issueUpdatedAt: iso,
  triagedAt: iso,
  /** Whether the user has been told about it. A notice that failed to send is sent with the next run's. */
  announced: z.boolean().default(false),
  pending: pendingSchema.optional(),
  /** The last thing that happened that the user may want to know, such as a no or a failed write. */
  note: z.string().optional(),
});
export type QueueItem = z.infer<typeof queueItemSchema>;

export const queueSchema = z.object({ next: z.number().int().positive().default(1), items: z.array(queueItemSchema).default([]) });
export type Queue = z.infer<typeof queueSchema>;

/** Per repository: the issues already looked at, so a run classifies only new or updated ones. */
export const seenSchema = z.object({
  issues: z
    .array(
      z.object({
        number: z.number().int().positive(),
        updatedAt: iso,
        triagedAt: iso,
        /** When MIND last wrote to the issue itself. Its own label or comment moves `updatedAt`, and is not news. */
        selfWriteAt: iso.optional(),
      }),
    )
    .default([]),
});
export type Seen = z.infer<typeof seenSchema>;
