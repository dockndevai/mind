import { z } from 'zod';

/** Name of the file MIND writes into MIND home. Kept in step with `CONFIG_FILE_NAME` in `@openclaw-mind/contracts`. */
export const CONFIG_FILE_NAME = 'mind.config.json';

/**
 * The part of `mind.config.json` this extension reads. It is deliberately looser than the CLI's own schema:
 * a newer `mind` may add step ids or fields, and an older extension must keep reporting instead of failing.
 */
const agentView = z.object({ id: z.string(), name: z.string() });
const configViewSchema = z.object({
  mindVersion: z.string(),
  applied: z.array(z.string()),
  /** `orchestrators` from MIND with several orchestrators, `answers.persona` from the single-persona config it replaced. */
  orchestrators: z.array(agentView.extend({ channel: z.string().optional() })).optional(),
  answers: z.object({
    mindHome: z.string(),
    persona: agentView.optional(),
  }),
});

export interface MindStatus {
  mindVersion: string;
  mindHome: string;
  /** The first orchestrator, the one jobs and notices fall back to. Kept for readers of the single-persona status. */
  persona: { id: string; name: string };
  /** Every orchestrator: the agents the user talks to, each for its own role. */
  orchestrators: Array<{ id: string; name: string; channel?: string }>;
  /** Step ids MIND has applied on this machine, in apply order. */
  appliedSteps: string[];
}

/** The kill switch, as `<MIND home>/state/stop.json` holds it. Present means MIND is stopped. */
export interface StoppedView {
  stoppedAt: string;
  by: string;
  reason?: string;
}

const stoppedSchema = z.object({ stoppedAt: z.string(), by: z.string(), reason: z.string().optional() });

/** Reads the text of `state/stop.json` (null when absent). A file that cannot be read still means stopped, as the harness treats it. */
export function readStopped(text: string | null): StoppedView | undefined {
  if (text === null) return undefined;
  try {
    const parsed = stoppedSchema.safeParse(JSON.parse(text));
    if (parsed.success) return { stoppedAt: parsed.data.stoppedAt, by: parsed.data.by, ...(parsed.data.reason === undefined ? {} : { reason: parsed.data.reason }) };
  } catch {
    // fall through: unreadable counts as stopped
  }
  return { stoppedAt: new Date(0).toISOString(), by: 'unknown', reason: 'state/stop.json is unreadable' };
}

export type StatusResult = { kind: 'ok'; status: MindStatus } | { kind: 'error'; message: string };

/**
 * Turns the text of `<MIND home>/mind.config.json` (null when the file does not exist) into a status.
 * Pure: the caller does the file read.
 */
export function readStatus(mindHome: string, configText: string | null): StatusResult {
  const where = `${mindHome}/${CONFIG_FILE_NAME}`;
  if (configText === null) {
    return { kind: 'error', message: `No ${CONFIG_FILE_NAME} in ${mindHome}. Run \`mind setup\`.` };
  }
  let json: unknown;
  try {
    json = JSON.parse(configText);
  } catch {
    return { kind: 'error', message: `${where} is not valid JSON. Fix it or run \`mind setup\`.` };
  }
  const parsed = configViewSchema.safeParse(json);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`).join('; ');
    return { kind: 'error', message: `${where} is not a MIND config: ${issues}` };
  }
  const { mindVersion, applied, answers, orchestrators } = parsed.data;
  const list: Array<{ id: string; name: string; channel?: string | undefined }> = orchestrators ?? (answers.persona === undefined ? [] : [answers.persona]);
  const first = list[0];
  if (first === undefined) return { kind: 'error', message: `${where} names no orchestrator. Run \`mind setup\`.` };
  return {
    kind: 'ok',
    status: {
      mindVersion,
      mindHome: answers.mindHome,
      persona: { id: first.id, name: first.name },
      orchestrators: list.map((o) => ({ id: o.id, name: o.name, ...(o.channel === undefined ? {} : { channel: o.channel }) })),
      appliedSteps: applied,
    },
  };
}
