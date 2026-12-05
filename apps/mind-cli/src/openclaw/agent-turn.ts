import { z } from 'zod';
import { execCapture, type ExecResult } from '../exec.js';

/** One turn of an OpenClaw agent, as a schedule runs it. */
export interface AgentTurn {
  agentId: string;
  /** The session the turn runs in, so a recurring schedule keeps its own history. */
  sessionKey: string;
  message: string;
}
export type AgentTurnResult = { ok: true; text: string } | { ok: false; error: string };
/** Runs a turn and returns what the agent said. Tests give their own, so no real turn runs. */
export type AgentTurnPort = (turn: AgentTurn) => Promise<AgentTurnResult>;

/** A scheduled turn may think for a while, so it gets longer than a notice. */
const TURN_TIMEOUT_MS = 20 * 60_000;

/** The `openclaw agent` arguments for a turn that is not delivered anywhere: MIND passes the reply on itself. */
export function scheduledTurnArgs(t: AgentTurn & { profile?: string | undefined }): string[] {
  return [...(t.profile === undefined ? [] : ['--profile', t.profile]), 'agent', '--agent', t.agentId, '--session-key', t.sessionKey, '--message', t.message, '--json', '--timeout', String(TURN_TIMEOUT_MS / 1000)];
}

const replySchema = z.object({ status: z.string().optional(), summary: z.string().optional(), result: z.object({ payloads: z.array(z.object({ text: z.string().optional() })).optional() }).optional() });

/** What `openclaw agent --json` said: the agent's reply text, or why there is none. */
export function readTurn(r: ExecResult): AgentTurnResult {
  if (r.status === 'missing') return { ok: false, error: 'The openclaw command is not on the PATH.' };
  const tail = (r.stderr || r.stdout).trim().split('\n').slice(-3).join(' ');
  let parsed: z.infer<typeof replySchema> | undefined;
  try {
    const found = replySchema.safeParse(JSON.parse(r.stdout.slice(Math.max(0, r.stdout.indexOf('{')))));
    parsed = found.success ? found.data : undefined;
  } catch {
    // not JSON; the exit status decides below
  }
  if (r.status !== 0) return { ok: false, error: `openclaw agent failed (${r.status}): ${parsed?.summary ?? tail}` };
  if (parsed === undefined) return { ok: false, error: `openclaw agent printed something MIND cannot read: ${tail.slice(0, 200)}` };
  if (parsed.status !== undefined && parsed.status !== 'ok' && parsed.status !== 'completed') return { ok: false, error: `openclaw agent reported ${parsed.status}${parsed.summary === undefined ? '' : `: ${parsed.summary}`}` };
  return { ok: true, text: (parsed.result?.payloads ?? []).map((p) => p.text ?? '').filter((t) => t !== '').join('\n\n').trim() };
}

/** The real port: runs `openclaw agent` through the shell-free executor. */
export function openclawAgentTurn(opts: { profile?: string | undefined; exec?: (file: string, args: string[], timeoutMs?: number) => Promise<ExecResult> } = {}): AgentTurnPort {
  const exec = opts.exec ?? execCapture;
  return async (turn) => readTurn(await exec('openclaw', scheduledTurnArgs({ ...turn, profile: opts.profile }), TURN_TIMEOUT_MS + 30_000));
}
