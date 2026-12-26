import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runChecks, SAFE_FIX_IDS, type Check } from '@openclaw-mind/ops';
import { harnessConfigSchema } from '@openclaw-mind/contracts';
import { describe, expect, it } from 'vitest';
import { getToolPluginMetadata } from 'openclaw/plugin-sdk/tool-plugin';
import entry from '../src/index.js';
import { opsFix, systemHealth, systemReport, type CliRunner } from '../src/tools.js';

const NOW = new Date(2026, 11, 5, 12, 0);
const probes = {
  gatewayRunning: async () => true,
  channel: async () => null,
  plugins: async () => [],
  live: async () => ({ takenAt: NOW.toISOString() }),
  prune: async () => [],
  rescan: async () => undefined,
};
const registry: Check[] = [
  { id: 'gateway', title: 'OpenClaw Gateway', area: 'gateway', run: async () => ({ status: 'fail', detail: 'The Gateway is not running.', command: 'openclaw gateway start' }) },
  { id: 'locks', title: 'Stale locks', area: 'locks', run: async () => ({ status: 'warn', detail: '1 lock left behind.', fixId: 'clear-stale-locks' }) },
  { id: 'disk', title: 'Free disk space', area: 'disk', run: async () => ({ status: 'ok', detail: '90 GB free.' }) },
];

async function homeWithHealth(): Promise<string> {
  const home = await mkdtemp(join(tmpdir(), 'mind-ops-ext-'));
  await runChecks({ home, now: NOW, config: harnessConfigSchema.parse({}), probes, isAlive: () => false }, { checks: registry, autoFix: false });
  return home;
}

/** A CLI that fails the test when it is run, for the tools that must not run it. */
const noCli: CliRunner = async () => {
  throw new Error('the CLI must not be run');
};
const cli = (home: string): string => join(home, 'main.js');

describe('the tools', () => {
  it('registers exactly the four tools, each named once', () => {
    expect(getToolPluginMetadata(entry)?.tools.map((t) => t.name)).toEqual(['mind_system_health', 'mind_system_report', 'mind_ops_fix', 'mind_docker_cleanup']);
  });
});

describe('mind_system_health', () => {
  it('answers from the latest result without running anything, listing each problem with its command or safe fix', async () => {
    const home = await homeWithHealth();
    const r = await systemHealth({ home, mindCli: cli(home), run: noCli, now: () => new Date(NOW.getTime() + 7 * 60_000) }, {});
    expect(r.counts).toEqual({ ok: 1, warn: 1, fail: 1 });
    expect(r.ageMinutes).toBe(7);
    expect(r.problems.map((p) => [p.id, p.status, p.command ?? p.safeFix])).toEqual([
      ['gateway', 'fail', 'openclaw gateway start'],
      ['locks', 'warn', 'clear-stale-locks'],
    ]);
    expect(r.message).toContain('1 failing, 1 warning, 1 fine.');
  });

  it('runs `mind ops check` when asked for a fresh result, or when nothing has run, and reads its JSON even though it exits 1', async () => {
    const home = await homeWithHealth();
    await writeFile(cli(home), '');
    const stored = await systemHealth({ home, mindCli: cli(home), run: noCli, now: () => NOW }, {});
    const calls: string[][] = [];
    const run: CliRunner = async (args) => {
      calls.push(args);
      return { code: 1, stdout: JSON.stringify({ ...(await import('@openclaw-mind/ops').then((m) => m.readHealth(home))), checks: [] }), stderr: '' };
    };
    const fresh = await systemHealth({ home, mindCli: cli(home), run, now: () => NOW }, { fresh: true });
    expect(calls).toEqual([['ops', 'check', '--json', '--home', home]]);
    expect(stored.problems).toHaveLength(2);
    expect(fresh.message).toContain('All 0 checks pass.');

    const empty = await mkdtemp(join(tmpdir(), 'mind-ops-ext-'));
    await writeFile(cli(empty), '');
    await expect(systemHealth({ home: empty, mindCli: cli(empty), run: async () => ({ code: 0, stdout: 'nope', stderr: 'boom' }), now: () => NOW }, {})).rejects.toThrow(/did not answer/);
  });

  it('rejects input it does not know', async () => {
    const home = await homeWithHealth();
    await expect(systemHealth({ home, mindCli: cli(home), run: noCli }, { restart: true })).rejects.toThrow(/Invalid input/);
  });
});

describe('mind_system_report', () => {
  it('builds the report from files and sends nothing', async () => {
    const home = await homeWithHealth();
    const r = await systemReport(home, {}, () => new Date(NOW.getTime() + 20 * 3_600_000));
    expect(r.report.date).toBe('2026-12-06');
    expect(r.report.health?.problems.map((p) => p.title)).toContain('OpenClaw Gateway');
    expect(r.message).toMatch(/^⚠️ Morning: \d+ checks? needs? attention/);
    expect(r.message).toContain('The Gateway is not running.');
    await expect(systemReport(home, { send: true })).rejects.toThrow(/Invalid input/);
  });
});

describe('mind_ops_fix', () => {
  it('refuses an id outside the safe registry before running anything', async () => {
    const home = await homeWithHealth();
    await writeFile(cli(home), '');
    for (const fix of ['restart-gateway', 'rm -rf /', 'clear-stale-locks; kill 1', '']) {
      await expect(opsFix({ home, mindCli: cli(home), run: noCli }, { fix })).rejects.toThrow(/Invalid input|not a safe fix/);
    }
  });

  it('runs `mind ops fix <id>` for an id in the registry and returns what it said', async () => {
    const home = await homeWithHealth();
    await writeFile(cli(home), '');
    const calls: string[][] = [];
    const run: CliRunner = async (args) => (calls.push(args), { code: 0, stdout: JSON.stringify({ ok: true, detail: 'Removed 1 stale lock.' }), stderr: '' });
    for (const fix of SAFE_FIX_IDS) expect(await opsFix({ home, mindCli: cli(home), run }, { fix })).toMatchObject({ fix, ok: true });
    expect(calls[0]).toEqual(['ops', 'fix', 'clear-stale-locks', '--json', '--home', home]);
    expect(calls).toHaveLength(SAFE_FIX_IDS.length);
  });

  it('says the CLI is missing instead of failing obscurely', async () => {
    const home = await homeWithHealth();
    await expect(opsFix({ home, mindCli: cli(home), run: noCli }, { fix: 'rotate-logs' })).rejects.toThrow(/mind CLI is not at/);
  });
});
