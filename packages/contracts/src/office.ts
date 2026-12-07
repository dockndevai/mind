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

/**
 * Work passing between agents. `handoff`: one agent's output goes to the next (a plan to its reviewer, a build to
 * review). `review`: a reviewer sends work back with changes asked for. `feeds`: a helper works for another agent.
 * `asks`: an agent waits on the user, whose id is `OFFICE_USER_ID`.
 */
export const OFFICE_LINK_KINDS = ['handoff', 'review', 'feeds', 'asks'] as const;
export const OFFICE_USER_ID = 'you';

export const officeLinkSchema = z.object({
  /** Stable for as long as the link is shown, so the browser animates each link once. */
  id: z.string().min(1),
  from: z.string().min(1),
  to: z.string().min(1),
  kind: z.enum(OFFICE_LINK_KINDS),
  /** A word or two: what passes along the link. */
  label: z.string().optional(),
  at: isoTime,
});

/**
 * What agents say on their job's team bus. `chat` is one agent to another or, with `to` set to `OFFICE_EVERYONE`, to
 * the whole team. `progress` is an agent telling MIND where it is, so it has no `to`. `question` goes to the user and
 * `answer` comes back from them.
 */
export const OFFICE_MESSAGE_KINDS = ['chat', 'progress', 'question', 'answer'] as const;
export const OFFICE_EVERYONE = 'all';

export const officeMessageSchema = z.object({
  id: z.string().min(1),
  from: z.string().min(1),
  to: z.string().min(1).optional(),
  kind: z.enum(OFFICE_MESSAGE_KINDS),
  text: z.string().min(1),
  jobId: z.string().optional(),
  at: isoTime,
});

export const officeSnapshotSchema = z.object({
  at: isoTime,
  agents: z.array(officeAgentSchema),
  /** An end may name an agent that already left: the browser then starts or ends the link at the agent's job. */
  links: z.array(officeLinkSchema).default([]),
  /** The newest of what agents said, oldest first. The browser shows each id once. */
  messages: z.array(officeMessageSchema).default([]),
  /** `costUsd` is what the job has spent so far, shown on the whiteboard. Absent until something is spent. */
  jobs: z.array(z.object({ id: z.string(), title: z.string(), phase: z.string(), costUsd: z.number().nonnegative().optional() })),
  source: z.enum(OFFICE_SOURCES),
});

export type OfficeAgent = z.infer<typeof officeAgentSchema>;
export type OfficeSnapshot = z.infer<typeof officeSnapshotSchema>;
export type OfficeAgentStatus = OfficeAgent['status'];
export type OfficeAgentKind = OfficeAgent['kind'];
export type OfficeLink = z.infer<typeof officeLinkSchema>;
export type OfficeLinkKind = OfficeLink['kind'];
export type OfficeMessage = z.infer<typeof officeMessageSchema>;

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
