import { mkdir, mkdtemp, readFile, realpath, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { UserEvent } from '@openclaw-mind/contracts';
import { harnessConfigSchema } from '@openclaw-mind/contracts';
import { createFakeNotifier } from '@openclaw-mind/notify';
import { readHealth, type OpsContext, type OpsProbes } from '@openclaw-mind/ops';
import { describe, expect, it } from 'vitest';
import { checkLines, makeOpsProbes, runOps } from '../src/commands/ops.js';
import { runWatch } from '../src/commands/watch.js';
import { NOTIFY_FILE_ENV } from '../src/notify/resolve.js';
import { answersFor, makeHarness } from './harness.js';

const NOW = new Date(2026, 11, 5, 9, 0);

async function home(): Promise<string> {
  const h = join(await realpath(await mkdtemp(join(tmpdir(), 'mind-ops-cli-'))), 'mind-home');
  await mkdir(join(h, 'state', 'watcher'), { recursive: true });
  await writeFile(join(h, 'state', 'watcher', 'last-report.txt'), 'swept\n');
  return h;
}

const healthyProbes = (over: Partial<OpsProbes> = {}): OpsProbes => ({
  gatewayRunning: async () => true,
  channel: async () => null,
  plugins: async () => [],
  live: async () => ({ takenAt: NOW.toISOString() }),
  prune: async () => [],
  rescan: async () => undefined,
  ...over,
});
const ctxFor = (h: string, probes: OpsProbes, now = NOW): OpsContext => ({ home: h, now, config: harnessConfigSchema.parse({}), probes, isAlive: () => false });
const deps = async () => (await makeHarness()).deps;

describe('mind ops check', () => {
  it('prints one line per check and exits 0 when nothing failed', async () => {
    const h = await home();
    const out: string[] = [];
    const code = await runOps({ home: h, action: 'check', args: [] }, await deps(), (l) => out.push(l), ctxFor(h, healthyProbes({ live: async () => ({ takenAt: NOW.toISOString(), disks: [{ volume: 'd', mount: '/', sizeBytes: 1e12, usedBytes: 9e11, freeBytes: 8 * 1024 ** 3, usedPercent: 90 }] }) })));
    expect(code).toBe(0);
    expect(out.some((l) => l.startsWith('ok    OpenClaw Gateway'))).toBe(true);
    expect(out).toContain('warn  Free disk space: Disk is filling up: 8.0 GB free on /. Clear some space before it drops under 5 GB.');
    expect(out).toContain('      See: mind machine live');
    expect((await readHealth(h))?.checks.length).toBeGreaterThan(10);
  });

  it('exits 1 when a check fails, and prints the fix command', async () => {
    const h = await home();
    const out: string[] = [];
    const code = await runOps({ home: h, action: 'check', args: [] }, await deps(), (l) => out.push(l), ctxFor(h, healthyProbes({ gatewayRunning: async () => false })));
    expect(code).toBe(1);
    expect(out).toContain("FAIL  OpenClaw Gateway: The Gateway is down, so your messages reach no one.");
    expect(out).toContain('      Fix: openclaw gateway start');
  });

  it('prints JSON for the plugin tool, and applies no fix while it only looks', async () => {
    const h = await home();
    const lock = join(h, 'state', 'jobs', 'x', 'run.lock');
    await mkdir(join(h, 'state', 'jobs', 'x'), { recursive: true });
    await writeFile(lock, '999999\n');
    const out: string[] = [];
    await runOps({ home: h, action: 'check', args: [], json: true }, await deps(), (l) => out.push(l), ctxFor(h, healthyProbes()));
    const parsed = JSON.parse(out.join('\n')) as { checks: { id: string; status: string }[] };
    expect(parsed.checks.find((c) => c.id === 'locks')?.status).toBe('warn');
    expect(await stat(lock).then(() => true, () => false)).toBe(true);
  });

  it('shows a check line as status, title and detail, then how to fix it', () => {
    const base = { id: 'x', title: 'T', area: 'disk', detail: 'd', checkedAt: NOW.toISOString(), since: NOW.toISOString() } as const;
    expect(checkLines({ ...base, status: 'ok' })).toEqual(['ok    T: d']);
    expect(checkLines({ ...base, status: 'warn', fixId: 'clear-stale-locks', command: 'ignored' })).toEqual(['warn  T: d', '      Fix: mind ops fix clear-stale-locks']);
  });
});

describe('mind ops fix', () => {
  it('refuses an id outside the safe registry with exit 2, listing the safe ones, and does nothing', async () => {
    const h = await home();
    const out: string[] = [];
    const probes = healthyProbes({ rescan: async () => Promise.reject(new Error('must not run')) });
    for (const id of ['restart-gateway', 'kill', undefined]) expect(await runOps({ home: h, action: 'fix', args: id === undefined ? [] : [id] }, await deps(), (l) => out.push(l), ctxFor(h, probes))).toBe(2);
    expect(out.join('\n')).toContain('clear-stale-locks');
    expect(out.join('\n')).not.toContain('restart-gateway:');
  });

  it('applies a safe fix and says what it did', async () => {
    const h = await home();
    const lock = join(h, 'state', 'jobs', 'x', 'run.lock');
    await mkdir(join(h, 'state', 'jobs', 'x'), { recursive: true });
    await writeFile(lock, '999999\n');
    const out: string[] = [];
    expect(await runOps({ home: h, action: 'fix', args: ['clear-stale-locks'] }, await deps(), (l) => out.push(l), ctxFor(h, healthyProbes()))).toBe(0);
    expect(out[0]).toContain('Removed 1 stale lock');
    expect(await stat(lock).then(() => true, () => false)).toBe(false);
    expect(JSON.parse(await readFile(join(h, 'state', 'ops', 'fixes.jsonl'), 'utf8').then((t) => t.trim()))).toMatchObject({ fix: 'clear-stale-locks', by: 'user' });
  });
});

describe('mind ops report', () => {
  it('prints the report, and sends it once with --send', async () => {
    const h = await home();
    const file = join(h, '..', 'sent.jsonl');
    const harness = await makeHarness({ env: { [NOTIFY_FILE_ENV]: file } });
    const out: string[] = [];
    expect(await runOps({ home: h, action: 'report', args: [], now: () => NOW }, harness.deps, (l) => out.push(l))).toBe(0);
    expect(out[0]?.split('\n')).toEqual(['Morning: $0 spent.', '- No health check has run yet. Run: mind ops check']);
    await expect(readFile(file, 'utf8')).rejects.toThrow();

    expect(await runOps({ home: h, action: 'report', args: [], send: true, now: () => NOW }, harness.deps, (l) => out.push(l))).toBe(0);
    expect(out).toContain('Sent.');
    expect(await runOps({ home: h, action: 'report', args: [], send: true, now: () => NOW }, harness.deps, (l) => out.push(l))).toBe(0);
    expect(out).toContain('Not sent again: this report already went out today.');
    expect((await readFile(file, 'utf8')).trim().split('\n')).toHaveLength(1);
  });
});

describe('the probes of this machine', () => {
  it('map OpenClaw\'s plugin and channel state, and ask for the channel of the first chat orchestrator', async () => {
    const h = await makeHarness();
    await mkdir(h.home, { recursive: true });
    const answers = answersFor(h.home, { channel: 'whatsapp' });
    await writeFile(join(h.home, 'mind.config.json'), JSON.stringify({ mindVersion: '0', answers: { ...answers, persona: { ...answers.persona, id: 'jarvis' } }, applied: [], restore: {} }));
    h.fake.channelStates.set('whatsapp', { configured: true, linked: true, running: true, connected: false, health: 'degraded', lastError: 'logged out' });
    h.fake.plugins.set('mind-core', { id: 'mind-core', version: '0.1.0', enabled: true, config: undefined, health: { loaded: true, declaredTools: ['a', 'b'], registeredTools: ['a'], errors: [] } });
    const probes = await makeOpsProbes(h.home, { ...h.deps, extensions: h.deps.extensions.filter((e) => e.name === 'mind-core' || e.name === 'mind-ops') });
    expect(await probes.channel()).toEqual({ channel: 'whatsapp', configured: true, linked: true, running: true, connected: false, health: 'degraded', lastError: 'logged out' });
    expect(await probes.plugins()).toEqual([
      { id: 'mind-core', installed: true, enabled: true, loaded: true, declaredTools: ['a', 'b'], registeredTools: ['a'], errors: [] },
      { id: 'mind-ops', installed: false, enabled: false, loaded: false, declaredTools: [], registeredTools: [], errors: [] },
    ]);
  });

  it('say there is no channel when no orchestrator chats', async () => {
    const h = await makeHarness();
    await mkdir(h.home, { recursive: true });
    const answers = answersFor(h.home);
    await writeFile(join(h.home, 'mind.config.json'), JSON.stringify({ mindVersion: '0', answers: { ...answers, persona: { ...answers.persona, id: 'jarvis' } }, applied: [], restore: {} }));
    expect(await (await makeOpsProbes(h.home, h.deps)).channel()).toBeNull();
  });
});

describe('mind watch and the steward', () => {
  it('hands the steward its turn after each sweep, with a way to tell the user through the dispatcher', async () => {
    const h = await home();
    const notifier = createFakeNotifier();
    const turns: Date[] = [];
    const out: string[] = [];
    const code = await runWatch(
      {
        home: h,
        once: true,
        notifier,
        now: () => NOW,
        ops: async (_home, now, send) => {
          turns.push(now);
          await send?.({ type: 'ops_recovered', check: 'gateway', title: 'OpenClaw Gateway', at: NOW.toISOString() } satisfies UserEvent);
        },
      },
      (l) => out.push(l),
    );
    expect(code).toBe(0);
    expect(turns).toEqual([NOW]);
    expect(notifier.sent).toEqual(['✅ OpenClaw Gateway is back to normal.']);
    expect(out).toContain('Told you: ✅ OpenClaw Gateway is back to normal.');
  });

  it('gives no way to send when nobody can be told, and survives a steward that throws', async () => {
    const h = await home();
    let sender: unknown = 'unset';
    expect(await runWatch({ home: h, once: true, now: () => NOW, ops: async (_h, _n, send) => void (sender = send) }, () => undefined)).toBe(0);
    expect(sender).toBeUndefined();
    expect(await runWatch({ home: h, once: true, now: () => NOW, ops: async () => Promise.reject(new Error('probe blew up')) }, () => undefined)).toBe(0);
  });
});
