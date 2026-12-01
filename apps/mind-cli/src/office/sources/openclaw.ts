import type { OfficeAgent, OfficeSnapshot } from '@openclaw-mind/contracts';
import type { AgentInfo, OpenClaw, SessionInfo } from '../../openclaw/port.js';
import { OfficeSourceUnavailable, type OfficeSource } from '../source.js';

/** Sessions older than this are not asked for at all. */
const ACTIVE_WINDOW_MINUTES = 10;
/** A session still marked running after this long without an update is a crashed run, not live work. */
const STALE_RUN_MS = ACTIVE_WINDOW_MINUTES * 60_000;
/** An agent that just finished stays seated this long before it walks out. */
const LINGER_MS = 20_000;
const AGENT_LIST_TTL_MS = 60_000;

const CHANNEL_ACTIVITY: Record<string, string> = {
  whatsapp: 'Replying on WhatsApp',
  telegram: 'Replying on Telegram',
  dashboard: 'Chatting in the dashboard',
  cron: 'Running a scheduled task',
  subagent: 'Running a sub-agent',
  heartbeat: 'Running its heartbeat',
};

/** Session keys look like `agent:<id>:<channel>:...`. Only the channel is used, never the peer, so no phone number reaches the page. */
export function activityFor(sessionKey: string): string {
  const channel = sessionKey.split(':')[2];
  if (channel === undefined || channel === 'main') return 'Working in its main session';
  return CHANNEL_ACTIVITY[channel] ?? `Working on a ${channel} session`;
}

export interface OpenClawReading {
  agents: AgentInfo[];
  sessions: SessionInfo[];
  nowMs: number;
}

/**
 * "Working right now" means a session whose status is `running` and that was updated recently.
 * An agent with no such session is not in the office, except for a short linger after its last update.
 */
export function mapOpenClaw({ agents, sessions, nowMs }: OpenClawReading): OfficeSnapshot {
  const names = new Map(agents.map((a) => [a.id, a.name ?? a.id]));
  const byAgent = new Map<string, SessionInfo[]>();
  for (const s of sessions) byAgent.set(s.agentId, [...(byAgent.get(s.agentId) ?? []), s]);
  const present: OfficeAgent[] = [];
  for (const [id, own] of byAgent) {
    const base = { id, name: names.get(id) ?? id, kind: 'resident' as const };
    const running = own.filter((s) => s.status === 'running' && nowMs - s.updatedAt < STALE_RUN_MS).sort((a, b) => b.updatedAt - a.updatedAt);
    const newest = running[0];
    if (newest) {
      const extra = running.length > 1 ? ` (+${running.length - 1} more)` : '';
      present.push({ ...base, status: 'working', activity: activityFor(newest.key) + extra, since: new Date(newest.updatedAt).toISOString() });
      continue;
    }
    const last = Math.max(...own.map((s) => s.updatedAt));
    if (nowMs - last <= LINGER_MS) present.push({ ...base, status: 'idle', activity: 'Wrapping up', since: new Date(last).toISOString() });
  }
  present.sort((a, b) => a.id.localeCompare(b.id));
  return { at: new Date(nowMs).toISOString(), agents: present, jobs: [], source: 'openclaw' };
}

export function createOpenClawSource(openclaw: OpenClaw, now: () => number = Date.now): OfficeSource {
  let agents: { at: number; list: AgentInfo[] } | undefined;
  const roster = async (nowMs: number): Promise<AgentInfo[]> => {
    if (!agents || nowMs - agents.at > AGENT_LIST_TTL_MS) agents = { at: nowMs, list: await openclaw.listAgents() };
    return agents.list;
  };
  return {
    id: 'openclaw',
    intervalMs: 3000,
    async read() {
      const nowMs = now();
      try {
        const [running, list, sessions] = await Promise.all([openclaw.gatewayRunning(), roster(nowMs), openclaw.listSessions(ACTIVE_WINDOW_MINUTES)]);
        if (!running) throw new OfficeSourceUnavailable('The OpenClaw Gateway is not running, so no agent can be working. Start it, and the office will fill again.');
        return mapOpenClaw({ agents: list, sessions, nowMs });
      } catch (e) {
        if (e instanceof OfficeSourceUnavailable) throw e;
        throw new OfficeSourceUnavailable(`Cannot read OpenClaw: ${e instanceof Error ? e.message.split('\n')[0] : String(e)}`);
      }
    },
  };
}
