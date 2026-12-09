import type { OfficeAgent, OfficeSnapshot } from '@openclaw-mind/contracts';
import type { AgentInfo, OpenClaw, SessionInfo } from '../../openclaw/port.js';
import { OfficeSourceUnavailable, type OfficeSource } from '../source.js';
import type { SessionReader } from './openclaw-store.js';

/** Sessions older than this are not asked for at all. */
const ACTIVE_WINDOW_MINUTES = 10;
/** A session still marked running after this long without an update is a crashed run, not live work. */
const STALE_RUN_MS = ACTIVE_WINDOW_MINUTES * 60_000;
/** An agent that just finished stays seated this long before it walks out. */
const LINGER_MS = 8_000;
/**
 * A turn shorter than one poll is never seen as `running`, only as a session that just updated. Such a session
 * counts as working for this long, so a quick reply still shows an agent arriving, working and leaving.
 */
const WORK_FLOOR_MS = 2_500;
const AGENT_LIST_TTL_MS = 60_000;
/** The Gateway check is an `openclaw` call of about two seconds, so it is not repeated on every poll. */
const GATEWAY_TTL_MS = 10_000;
/** After the session store failed to read, the command is used for this long before the store is tried again. */
const STORE_RETRY_MS = 60_000;

const CHANNEL_ACTIVITY: Record<string, string> = {
  whatsapp: 'Replying on WhatsApp',
  telegram: 'Replying on Telegram',
  msteams: 'Replying on Teams',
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
 * "Working right now" means a session whose status is `running` and that was updated recently, or that updated
 * within `WORK_FLOOR_MS`. An agent with no such session is not in the office, except for a short linger after its last update.
 */
export function mapOpenClaw({ agents, sessions, nowMs }: OpenClawReading): OfficeSnapshot {
  const names = new Map(agents.map((a) => [a.id, a.name ?? a.id]));
  const byAgent = new Map<string, SessionInfo[]>();
  for (const s of sessions) byAgent.set(s.agentId, [...(byAgent.get(s.agentId) ?? []), s]);
  const present: OfficeAgent[] = [];
  for (const [id, own] of byAgent) {
    const base = { id, name: names.get(id) ?? id, kind: 'resident' as const };
    const running = own.filter((s) => (s.status === 'running' && nowMs - s.updatedAt < STALE_RUN_MS) || nowMs - s.updatedAt < WORK_FLOOR_MS).sort((a, b) => b.updatedAt - a.updatedAt);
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
  return { at: new Date(nowMs).toISOString(), agents: present, links: [], messages: [], jobs: [], source: 'openclaw' };
}

/**
 * With a `sessions` reader the source asks the session store instead of the `openclaw` command, which is what lets
 * it poll every second. The command stays the fallback.
 */
export function createOpenClawSource(openclaw: OpenClaw, now: () => number = Date.now, sessionReader?: SessionReader): OfficeSource {
  let agents: { at: number; list: AgentInfo[] } | undefined;
  let gateway: { at: number; running: boolean } | undefined;
  let storeFailedAt: number | undefined;
  const roster = async (nowMs: number): Promise<AgentInfo[]> => {
    if (!agents || nowMs - agents.at > AGENT_LIST_TTL_MS) agents = { at: nowMs, list: await openclaw.listAgents() };
    return agents.list;
  };
  const gatewayUp = async (nowMs: number): Promise<boolean> => {
    if (!gateway || nowMs - gateway.at > GATEWAY_TTL_MS) gateway = { at: nowMs, running: await openclaw.gatewayRunning() };
    return gateway.running;
  };
  const sessionsOf = async (nowMs: number): Promise<SessionInfo[]> => {
    if (sessionReader && (storeFailedAt === undefined || nowMs - storeFailedAt > STORE_RETRY_MS)) {
      try {
        const found = await sessionReader.read(ACTIVE_WINDOW_MINUTES * 60_000, nowMs);
        storeFailedAt = undefined;
        return found;
      } catch {
        storeFailedAt = nowMs;
      }
    }
    return openclaw.listSessions(ACTIVE_WINDOW_MINUTES);
  };
  return {
    id: 'openclaw',
    intervalMs: sessionReader ? 1000 : 3000,
    async read() {
      const nowMs = now();
      try {
        const [running, list, sessions] = await Promise.all([gatewayUp(nowMs), roster(nowMs), sessionsOf(nowMs)]);
        if (!running) throw new OfficeSourceUnavailable('The OpenClaw Gateway is not running, so no agent can be working. Start it, and the office will fill again.');
        return mapOpenClaw({ agents: list, sessions, nowMs });
      } catch (e) {
        if (e instanceof OfficeSourceUnavailable) throw e;
        throw new OfficeSourceUnavailable(`Cannot read OpenClaw: ${e instanceof Error ? e.message.split('\n')[0] : String(e)}`);
      }
    },
  };
}
