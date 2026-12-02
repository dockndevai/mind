import { mkdir, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { createSqliteSessionReader, openclawStateDir } from '../src/office/sources/openclaw-store.js';

/** The slice of OpenClaw's `session_nodes` table the reader selects from. */
async function stateWith(rows: Array<{ agent: string; key: string; status: string | null; updatedAt: number }>): Promise<string> {
  const state = await mkdtemp(join(tmpdir(), 'mind-oc-state-'));
  for (const agent of new Set(rows.map((r) => r.agent))) {
    await mkdir(join(state, 'agents', agent, 'agent'), { recursive: true });
    const db = new DatabaseSync(join(state, 'agents', agent, 'agent', 'openclaw-agent.sqlite'));
    db.exec('CREATE TABLE session_nodes (session_key TEXT PRIMARY KEY, status TEXT, updated_at INTEGER NOT NULL)');
    for (const r of rows.filter((x) => x.agent === agent)) db.prepare('INSERT INTO session_nodes VALUES (?, ?, ?)').run(r.key, r.status, r.updatedAt);
    db.close();
  }
  return state;
}

describe('createSqliteSessionReader', () => {
  it('reads recent sessions of every agent with their status', async () => {
    const state = await stateWith([
      { agent: 'main', key: 'agent:main:main', status: 'running', updatedAt: 99_000 },
      { agent: 'main', key: 'agent:main:old', status: 'done', updatedAt: 1_000 },
      { agent: 'scout', key: 'agent:scout:cron:x', status: null, updatedAt: 98_000 },
    ]);
    await mkdir(join(state, 'agents', 'empty', 'sessions'), { recursive: true });
    const found = await createSqliteSessionReader(state).read(10_000, 100_000);
    expect(found.sort((a, b) => a.key.localeCompare(b.key))).toEqual([
      { key: 'agent:main:main', agentId: 'main', status: 'running', updatedAt: 99_000 },
      { key: 'agent:scout:cron:x', agentId: 'scout', status: undefined, updatedAt: 98_000 },
    ]);
  });

  it('fails when the state directory or the table is missing, so the caller can fall back', async () => {
    await expect(createSqliteSessionReader('/nonexistent-openclaw-state').read(1, 1)).rejects.toThrow();
    const state = await mkdtemp(join(tmpdir(), 'mind-oc-state-'));
    await mkdir(join(state, 'agents', 'main', 'agent'), { recursive: true });
    new DatabaseSync(join(state, 'agents', 'main', 'agent', 'openclaw-agent.sqlite')).close();
    await expect(createSqliteSessionReader(state).read(1, 1)).rejects.toThrow(/session_nodes/);
  });
});

describe('openclawStateDir', () => {
  it('follows OpenClaw\'s profile naming', () => {
    expect(openclawStateDir(undefined, '/h')).toBe('/h/.openclaw');
    expect(openclawStateDir('work', '/h')).toBe('/h/.openclaw-work');
  });
});
