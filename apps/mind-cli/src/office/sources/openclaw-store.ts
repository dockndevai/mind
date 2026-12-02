import { readdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { SessionInfo } from '../../openclaw/port.js';

/** A cheap way to read OpenClaw's sessions, so the office need not wait for the `openclaw` command (about 2 s a call). */
export interface SessionReader {
  /** Sessions of every agent updated within the last `activeMs`. Throws when the store cannot be read. */
  read(activeMs: number, nowMs: number): Promise<SessionInfo[]>;
}

/** Where OpenClaw keeps one profile's files: `~/.openclaw`, or `~/.openclaw-<profile>`. */
export const openclawStateDir = (profile: string | undefined, home: string = homedir()): string => join(home, profile === undefined ? '.openclaw' : `.openclaw-${profile}`);

interface Row {
  session_key: string;
  status: string | null;
  updated_at: number;
}

/**
 * Reads `session_nodes` in each agent's `agent/openclaw-agent.sqlite`, read-only, the table behind
 * `openclaw sessions`. The schema is OpenClaw's own and not documented, so a failure here is expected after an
 * upgrade: the caller falls back to the command. Only the key, status and update time are selected.
 */
export function createSqliteSessionReader(stateDir: string): SessionReader {
  return {
    async read(activeMs, nowMs) {
      const { DatabaseSync } = await import('node:sqlite');
      const agentsDir = join(stateDir, 'agents');
      const sessions: SessionInfo[] = [];
      for (const agentId of await readdir(agentsDir)) {
        const file = join(agentsDir, agentId, 'agent', 'openclaw-agent.sqlite');
        if (!(await stat(file).then(() => true, () => false))) continue;
        const db = new DatabaseSync(file, { readOnly: true, timeout: 250 });
        try {
          const rows = db.prepare('SELECT session_key, status, updated_at FROM session_nodes WHERE updated_at >= ?').all(nowMs - activeMs) as unknown as Row[];
          for (const r of rows) sessions.push({ key: r.session_key, agentId, status: r.status ?? undefined, updatedAt: r.updated_at });
        } finally {
          db.close();
        }
      }
      return sessions;
    },
  };
}
