import { z } from 'zod';
import type { OpenClaw } from '../openclaw/port.js';

/** The session OpenClaw uses for direct messages when it keeps them all in one, and the fallback when no chat is found. */
export const mainSession = (orchestratorId: string): string => `agent:${orchestratorId}:main`;

/** A chat quiet for longer than this is not looked for. */
const ACTIVE_MINUTES = 90 * 24 * 60;

const bindingsSchema = z.array(z.object({ agentId: z.string().optional(), match: z.object({ channel: z.string().optional() }).optional(), session: z.object({ dmScope: z.string().optional() }).optional() }));

/** One person's address as it compares across the allowlist and a session key: digits for a phone number, no channel or `user:` prefix elsewhere. */
function samePerson(channel: string, address: string): string {
  if (channel === 'whatsapp') return address.replace(/[^\d]/g, '');
  return address.trim().toLowerCase().replace(/^(telegram|tg|msteams):/, '').replace(/^user:/, '');
}

/**
 * The session the user chats in with an orchestrator. OpenClaw's `session.dmScope` decides it: `main` keeps every
 * direct message in one session, and the other scopes give each sender their own. A notice must land in that
 * session, or the orchestrator answers the user without knowing what it told them, and the notice turn does not
 * know what the user asked for. The key is read from OpenClaw's session list, never built here, so its format stays
 * OpenClaw's business. Without a chat yet, or when OpenClaw cannot say, it is the main session.
 */
export async function chatSession(openclaw: Pick<OpenClaw, 'getConfig' | 'listSessions'>, o: { agent: string; channel: string; owner: string }): Promise<string> {
  const main = mainSession(o.agent);
  try {
    const bindings = bindingsSchema.safeParse(await openclaw.getConfig('bindings'));
    const bound = bindings.success ? bindings.data.find((b) => b.agentId === o.agent && b.match?.channel === o.channel)?.session?.dmScope : undefined;
    const scope = bound ?? (await openclaw.getConfig('session.dmScope'));
    if (scope === undefined || scope === 'main') return main;
    const owner = samePerson(o.channel, o.owner);
    const mine = (await openclaw.listSessions(ACTIVE_MINUTES)).filter((s) => {
      const direct = /^agent:([^:]+):(?:([^:]+):)?(?:[^:]+:)?direct:(.+)$/.exec(s.key);
      return direct !== null && direct[1] === o.agent && (direct[2] === undefined || direct[2] === o.channel) && samePerson(o.channel, direct[3] ?? '') === owner;
    });
    return mine.sort((a, b) => b.updatedAt - a.updatedAt)[0]?.key ?? main;
  } catch {
    return main;
  }
}
