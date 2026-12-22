import type { AgentRecord, HarnessConfig, Job } from '@openclaw-mind/contracts';
import { harnessConfigSchema } from '@openclaw-mind/contracts';
import { openJobs } from '@openclaw-mind/harness';
import type { LiveSnapshot } from '@openclaw-mind/inventory';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ChannelState, OpsContext, OpsProbes, PluginState } from '../src/index.js';

export const GIB = 1024 ** 3;

export const healthyPlugin = (id: string): PluginState => ({ id, installed: true, enabled: true, loaded: true, declaredTools: [`${id}_tool`], registeredTools: [`${id}_tool`], errors: [] });
export const connected: ChannelState = { channel: 'whatsapp', configured: true, linked: true, running: true, connected: true, health: 'healthy' };

export const liveWith = (over: { freeGb?: number; pressure?: string; swapGb?: number } = {}): LiveSnapshot => ({
  takenAt: '2026-12-05T08:00:00.000Z',
  disks: [{ volume: '/dev/disk3s5', mount: '/', sizeBytes: 500 * GIB, usedBytes: (500 - (over.freeGb ?? 100)) * GIB, freeBytes: (over.freeGb ?? 100) * GIB, usedPercent: 50 }],
  memory: { pressure: over.pressure ?? 'normal', swapUsedBytes: (over.swapGb ?? 0) * GIB },
  battery: { present: false, source: 'ac' },
});

/** Probes that say everything is fine, and count what the steward asks them to change. Each field is replaceable. */
export function fakeProbes(over: Partial<OpsProbes> = {}): OpsProbes & { calls: { prune: number; pruneApplied: number; rescan: number } } {
  const calls = { prune: 0, pruneApplied: 0, rescan: 0 };
  return {
    calls,
    gatewayRunning: async () => true,
    channel: async () => connected,
    plugins: async () => ['mind-core', 'mind-ops'].map(healthyPlugin),
    live: async () => liveWith(),
    prune: async (o) => {
      calls.prune++;
      if (o.apply) calls.pruneApplied++;
      return [];
    },
    rescan: async () => {
      calls.rescan++;
    },
    ...over,
  };
}

export interface Fixture {
  home: string;
  /** `now` is local noon of 2026-12-05 unless the test moves it. */
  ctx(over?: { now?: Date; config?: Partial<Record<keyof HarnessConfig, unknown>>; probes?: OpsProbes; isAlive?: (pid: number) => boolean }): OpsContext;
}

export const NOON = new Date(2026, 11, 5, 12, 0);

/** A MIND home in a temp directory, with a fresh watcher heartbeat so only what a test breaks is broken. */
export async function fixture(): Promise<Fixture> {
  const home = await mkdtemp(join(tmpdir(), 'mind-ops-'));
  await mkdir(join(home, 'state', 'watcher'), { recursive: true });
  await writeFile(join(home, 'state', 'watcher', 'last-report.txt'), 'swept\n');
  return {
    home,
    ctx: (over = {}) => ({
      home,
      now: over.now ?? new Date(),
      config: harnessConfigSchema.parse(over.config ?? {}),
      probes: over.probes ?? fakeProbes(),
      isAlive: over.isAlive ?? ((pid) => pid === process.pid),
    }),
  };
}

export const agent = (over: Partial<AgentRecord> & Pick<AgentRecord, 'id'>): AgentRecord => ({
  role: over.id, kind: 'phase', phase: 'build', tier: 'mid', model: 'm', scope: 'phase', skills: [], skillsUsed: [], resident: false, status: 'done', attempts: 1, branch: 'b', worktree: 'w', ...over,
});

export const job = (id: string, over: Partial<Job> = {}): Job => ({
  id, type: 'feature', project: 'shop', title: `Title of ${id}`, tags: [], phase: 'build', planRounds: 0, planRejections: 0, planFirst: false, runner: 'claude', repo: '/r', baseRef: 'abc',
  createdAt: '2026-12-01T08:00:00.000Z', updatedAt: '2026-12-01T09:00:00.000Z', agents: [], history: [], ...over,
});

export const addJob = async (home: string, j: Job): Promise<void> => {
  await openJobs(home).create(j);
};
