import { z } from 'zod';
import type { ParseResult } from './answers.js';

/** Who is in the office. A resident is a standing OpenClaw agent, a hire exists for one job, the watcher oversees the rest. */
export const OFFICE_AGENT_KINDS = ['resident', 'hire', 'watcher'] as const;
export const OFFICE_AGENT_STATUSES = ['working', 'idle', 'waiting-human', 'done'] as const;
export const OFFICE_SOURCES = ['openclaw', 'demo', 'mind'] as const;

const isoTime = z.iso.datetime({ offset: true });

export const officeAgentSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  role: z.string().optional(),
  kind: z.enum(OFFICE_AGENT_KINDS),
  status: z.enum(OFFICE_AGENT_STATUSES),
  /** One short line: what the agent is doing now. */
  activity: z.string().optional(),
  jobId: z.string().optional(),
  since: isoTime,
});

export const officeSnapshotSchema = z.object({
  at: isoTime,
  agents: z.array(officeAgentSchema),
  /** `costUsd` is what the job has spent so far, shown on the whiteboard. Absent until something is spent. */
  jobs: z.array(z.object({ id: z.string(), title: z.string(), phase: z.string(), costUsd: z.number().nonnegative().optional() })),
  source: z.enum(OFFICE_SOURCES),
});

export type OfficeAgent = z.infer<typeof officeAgentSchema>;
export type OfficeSnapshot = z.infer<typeof officeSnapshotSchema>;
export type OfficeAgentStatus = OfficeAgent['status'];
export type OfficeAgentKind = OfficeAgent['kind'];

/**
 * What the office server sends down the event stream. The browser never invents
 * arrivals or departures; it only reacts to these.
 */
export const officeFeedMessageSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('snapshot'), snapshot: officeSnapshotSchema }),
  z.object({ type: z.literal('unavailable'), source: z.enum(OFFICE_SOURCES), message: z.string() }),
]);
export type OfficeFeedMessage = z.infer<typeof officeFeedMessageSchema>;

function parseWith<T>(schema: z.ZodType<T>, input: unknown): ParseResult<T> {
  const r = schema.safeParse(input);
  if (r.success) return { ok: true, value: r.data };
  return { ok: false, errors: r.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`) };
}

export const parseOfficeSnapshot = (input: unknown): ParseResult<OfficeSnapshot> => parseWith(officeSnapshotSchema, input);
export const parseOfficeFeedMessage = (input: unknown): ParseResult<OfficeFeedMessage> => parseWith(officeFeedMessageSchema, input);
