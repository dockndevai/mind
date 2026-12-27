import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { CONFIG_FILE_NAME, readStatus } from './status.js';

/** Tools an orchestrator's helpers use and its own chat may not: work in them runs long, and the chat waits meanwhile. */
export const HELPER_TOOLS: readonly [string, ...string[]] = ['browser'];

const SEND_A_HELPER =
  'This chat is only for talking with the user. Start a background helper with sessions_spawn for this work, with a complete brief, tell the user what you started, and end your turn. The helper has this tool.';

/**
 * Why a tool call is refused, or undefined when it may run. Only an orchestrator's own conversations are held to this: its
 * helpers (`agent:<id>:subagent:…`) do the work, and a scheduled turn (`agent:<id>:schedule-…`, or OpenClaw's own cron) has
 * nobody waiting and must have its answer when it ends. An agent MIND did not set up is never touched.
 */
export async function chatOnly(home: string, call: { toolName: string; sessionKey?: string | undefined }): Promise<string | undefined> {
  if (!HELPER_TOOLS.includes(call.toolName)) return undefined;
  const [, agent, kind = ''] = /^agent:([^:]+):(.*)$/.exec(call.sessionKey ?? '') ?? [];
  if (agent === undefined || /(^|:)subagent:/.test(kind) || /^(schedule-|cron:)/.test(kind)) return undefined;
  const read = readStatus(home, await readFile(join(home, CONFIG_FILE_NAME), 'utf8').catch(() => null));
  return read.kind === 'ok' && read.status.orchestrators.some((o) => o.id === agent) ? SEND_A_HELPER : undefined;
}
