import { readFileSync } from 'node:fs';
import { parseOfficeSnapshot } from '@openclaw-mind/contracts';
import { describe, expect, it } from 'vitest';
import { parseSessions } from '../src/openclaw/cli.js';
import type { AgentInfo, SessionInfo } from '../src/openclaw/port.js';
import { activityFor, createOpenClawSource, mapOpenClaw } from '../src/office/sources/openclaw.js';
import { OfficeSourceUnavailable } from '../src/office/source.js';
import { FakeOpenClaw } from './fake-openclaw.js';

/** A real `openclaw sessions --all-agents --json` capture with personal data replaced. */
const recorded = parseSessions(JSON.parse(readFileSync(new URL('./fixtures/openclaw-sessions.json', import.meta.url), 'utf8')));
const agents: AgentInfo[] = [{ id: 'main', name: 'Banner', workspace: '/home/user/.openclaw/workspace' }];
const newest = Math.max(...recorded.map((s) => s.updatedAt));

describe('parseSessions on recorded OpenClaw output', () => {
  it('reads every session with its agent, status and update time', () => {
    expect(recorded).toHaveLength(6);
    expect(recorded.every((s) => s.agentId === 'main' && s.updatedAt > 0)).toBe(true);
    expect(recorded.map((s) => s.status)).toContain('done');
  });
});

describe('mapOpenClaw', () => {
  it('keeps an agent out of the office when nothing ran lately', () => {
    expect(mapOpenClaw({ agents, sessions: recorded, nowMs: newest + 3_600_000 }).agents).toEqual([]);
  });

  it('lets an agent that just finished linger as idle under its identity name', () => {
    const snap = mapOpenClaw({ agents, sessions: recorded, nowMs: newest + 5_000 });
    expect(snap.agents).toMatchObject([{ id: 'main', name: 'Banner', kind: 'resident', status: 'idle' }]);
  });

  it('shows a session that is running as working, named after its channel and never its peer', () => {
    const sessions: SessionInfo[] = recorded.map((s) => (s.key.startsWith('agent:main:whatsapp:direct') && s.updatedAt === newest ? { ...s, status: 'running', updatedAt: newest + 1000 } : s));
    const snap = mapOpenClaw({ agents, sessions, nowMs: newest + 4000 });
    expect(snap.agents).toMatchObject([{ id: 'main', status: 'working', activity: 'Replying on WhatsApp' }]);
    expect(JSON.stringify(snap)).not.toMatch(/\+\d{6,}/);
    expect(parseOfficeSnapshot(snap).ok).toBe(true);
  });

  it('does not trust a run that has been marked running for longer than any real run would be silent', () => {
    const stale: SessionInfo = { key: 'agent:main:main', agentId: 'main', status: 'running', updatedAt: newest };
    expect(mapOpenClaw({ agents, sessions: [stale], nowMs: newest + 11 * 60_000 }).agents).toEqual([]);
  });

  it('counts extra running sessions and falls back to the agent id when it has no name', () => {
    const running = (key: string, updatedAt: number): SessionInfo => ({ key, agentId: 'scout', status: 'running', updatedAt });
    const snap = mapOpenClaw({ agents, sessions: [running('agent:scout:telegram:direct:1', 1000), running('agent:scout:cron:nightly', 2000)], nowMs: 3000 });
    expect(snap.agents).toMatchObject([{ id: 'scout', name: 'scout', activity: 'Running a scheduled task (+1 more)' }]);
  });
});

describe('activityFor', () => {
  it.each([
    ['agent:main:main', 'Working in its main session'],
    ['agent:main:dashboard:abc', 'Chatting in the dashboard'],
    ['agent:main:signal:direct:x', 'Working on a signal session'],
  ])('%s', (key, expected) => expect(activityFor(key)).toBe(expected));
});

describe('createOpenClawSource', () => {
  const makeFake = (): FakeOpenClaw => {
    const fake = new FakeOpenClaw();
    fake.running = true;
    fake.agents.set('main', { id: 'main', name: 'Banner', workspace: '/fake' });
    return fake;
  };

  it('reads sessions and the roster from OpenClaw', async () => {
    const fake = makeFake();
    fake.sessions = [{ key: 'agent:main:main', agentId: 'main', status: 'running', updatedAt: 9_000 }];
    const snap = await createOpenClawSource(fake, () => 10_000).read();
    expect(snap).toMatchObject({ source: 'openclaw', agents: [{ id: 'main', name: 'Banner', status: 'working' }] });
    expect(fake.mutations).toEqual([]);
  });

  it('says plainly that the Gateway is stopped instead of returning an empty office', async () => {
    const fake = makeFake();
    fake.running = false;
    await expect(createOpenClawSource(fake).read()).rejects.toThrow(/Gateway is not running/);
  });

  it('reports a failing openclaw command as unavailable', async () => {
    const fake = makeFake();
    fake.listSessions = async () => {
      throw new Error('openclaw sessions failed (1): boom\nstack');
    };
    await expect(createOpenClawSource(fake).read()).rejects.toThrow(OfficeSourceUnavailable);
    await expect(createOpenClawSource(fake).read()).rejects.toThrow(/Cannot read OpenClaw: openclaw sessions failed \(1\): boom$/);
  });
});

describe('the fast session path', () => {
  const makeFake = (): FakeOpenClaw => {
    const fake = new FakeOpenClaw();
    fake.running = true;
    fake.agents.set('main', { id: 'main', name: 'Banner', workspace: '/fake' });
    return fake;
  };

  it('shows a turn that finished between two polls as working, then idle, then gone', () => {
    const done: SessionInfo = { key: 'agent:main:whatsapp:direct:1', agentId: 'main', status: 'done', updatedAt: 100_000 };
    const at = (ms: number) => mapOpenClaw({ agents, sessions: [done], nowMs: 100_000 + ms }).agents[0];
    expect(at(500)).toMatchObject({ status: 'working', activity: 'Replying on WhatsApp' });
    expect(at(4_000)).toMatchObject({ status: 'idle', activity: 'Wrapping up' });
    expect(at(30_000)).toBeUndefined();
  });

  it('polls every second and does not run the openclaw sessions command while the store reads', async () => {
    const fake = makeFake();
    let listed = 0;
    fake.listSessions = async () => (listed++, []);
    const reader = { read: async () => [{ key: 'agent:main:main', agentId: 'main', status: 'running', updatedAt: 9_500 }] };
    const source = createOpenClawSource(fake, () => 10_000, reader);
    expect(source.intervalMs).toBe(1000);
    expect(await source.read()).toMatchObject({ agents: [{ id: 'main', status: 'working' }] });
    expect(listed).toBe(0);
  });

  it('falls back to the command when the store cannot be read, and tries the store again a minute later', async () => {
    const fake = makeFake();
    fake.sessions = [{ key: 'agent:main:main', agentId: 'main', status: 'running', updatedAt: 9_000 }];
    let reads = 0;
    const reader = { read: async () => (reads++, Promise.reject(new Error('no such table'))) };
    let nowMs = 10_000;
    const source = createOpenClawSource(fake, () => nowMs, reader);
    expect(await source.read()).toMatchObject({ agents: [{ id: 'main', status: 'working' }] });
    nowMs += 5_000;
    await source.read();
    expect(reads).toBe(1);
    nowMs += 61_000;
    await source.read();
    expect(reads).toBe(2);
  });

  it('asks the Gateway at most every ten seconds', async () => {
    const fake = makeFake();
    let asked = 0;
    fake.gatewayRunning = async () => (asked++, true);
    let nowMs = 10_000;
    const source = createOpenClawSource(fake, () => nowMs, { read: async () => [] });
    await source.read();
    nowMs += 1_000;
    await source.read();
    expect(asked).toBe(1);
    nowMs += 10_000;
    await source.read();
    expect(asked).toBe(2);
  });
});
