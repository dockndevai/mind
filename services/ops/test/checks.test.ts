import { openAgents } from '@openclaw-mind/agents';
import type { LedgerEntry } from '@openclaw-mind/contracts';
import { openMemory } from '@openclaw-mind/memory';
import { mkdir, utimes, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CHECKS, OPS_AREAS, type Check, type CheckResult, type OpsContext } from '../src/index.js';
import { addJob, agent, connected, fakeProbes, fixture, GIB, healthyPlugin, job, liveWith, NOON } from './fake.js';

const byId = (id: string): Check => {
  const c = CHECKS.find((x) => x.id === id);
  if (c === undefined) throw new Error(`no check ${id}`);
  return c;
};
const run = async (id: string, ctx: OpsContext): Promise<CheckResult> => {
  const r = await byId(id).run(ctx);
  if (r === undefined) throw new Error(`${id} gave no reading`);
  return r;
};
const hoursAgo = (h: number, from = NOON): string => new Date(from.getTime() - h * 3_600_000).toISOString();

describe('the check registry', () => {
  it('is a table with unique ids, a title and a known area for each row', () => {
    expect(new Set(CHECKS.map((c) => c.id)).size).toBe(CHECKS.length);
    for (const c of CHECKS) {
      expect(c.title.length, c.id).toBeGreaterThan(0);
      expect(OPS_AREAS, c.id).toContain(c.area);
    }
  });

  it('covers every area the steward promises', () => {
    expect(new Set(CHECKS.map((c) => c.area))).toEqual(new Set(OPS_AREAS));
  });
});

describe('gateway and channel', () => {
  it('fails with the command to start the Gateway when it is down', async () => {
    const f = await fixture();
    expect(await run('gateway', f.ctx())).toMatchObject({ status: 'ok' });
    const down = await run('gateway', f.ctx({ probes: fakeProbes({ gatewayRunning: async () => false }) }));
    expect(down).toMatchObject({ status: 'fail', command: 'openclaw gateway start' });
  });

  it.each([
    ['connected', connected, 'ok'],
    ['not linked', { ...connected, linked: false }, 'fail'],
    ['linked but not connected', { ...connected, connected: false, lastError: 'logged out' }, 'fail'],
    ['no chat channel at all', null, 'ok'],
  ] as const)('channel %s is %s', async (_name, state, status) => {
    const f = await fixture();
    expect((await run('channel', f.ctx({ probes: fakeProbes({ channel: async () => state }) }))).status).toBe(status);
  });

  it('gives the login command for a channel that is not linked, and warns when the status cannot be read', async () => {
    const f = await fixture();
    const unlinked = await run('channel', f.ctx({ probes: fakeProbes({ channel: async () => ({ ...connected, linked: false }) }) }));
    expect(unlinked.command).toBe('openclaw channels login --channel whatsapp');
    const unreadable = await run('channel', f.ctx({ probes: fakeProbes({ channel: async () => Promise.reject(new Error('gateway closed')) }) }));
    expect(unreadable).toMatchObject({ status: 'warn' });
    expect(unreadable.detail).toContain('gateway closed');
  });
});

describe('plugins', () => {
  it('is ok when every plugin is loaded with its tools', async () => {
    const f = await fixture();
    expect((await run('plugins', f.ctx())).status).toBe('ok');
  });

  it.each([
    ['not installed', { ...healthyPlugin('mind-core'), installed: false }, 'mind-core is not installed'],
    ['disabled', { ...healthyPlugin('mind-core'), enabled: false }, 'mind-core is disabled'],
    ['failed to load', { ...healthyPlugin('mind-core'), loaded: false, errors: ['boom'] }, 'mind-core did not load: boom'],
    ['missing a tool', { ...healthyPlugin('mind-core'), registeredTools: [] }, 'mind-core did not register mind-core_tool'],
  ])('fails when a plugin is %s', async (_name, plugin, text) => {
    const f = await fixture();
    const r = await run('plugins', f.ctx({ probes: fakeProbes({ plugins: async () => [plugin, healthyPlugin('mind-ops')] }) }));
    expect(r.status).toBe('fail');
    expect(r.detail).toContain(text);
  });

  it('is looked at hourly by the sweep, not every ten minutes', () => {
    expect(byId('plugins').minIntervalMinutes).toBe(60);
  });
});

describe('watcher heartbeat', () => {
  it('is ok right after a sweep, warns when the watcher never ran, and fails when the sweep is old', async () => {
    const f = await fixture();
    const report = join(f.home, 'state', 'watcher', 'last-report.txt');
    expect((await run('watcher', f.ctx({ now: new Date() }))).status).toBe('ok');
    expect((await run('watcher', f.ctx({ now: new Date(Date.now() + 3_600_000) }))).status).toBe('fail');
    const empty = await fixture();
    await utimes(report, new Date(), new Date());
    const none = await run('watcher', { ...empty.ctx(), home: join(empty.home, 'nowhere') });
    expect(none.status).toBe('warn');
    expect(none.detail).toContain('mind watch --install-service');
  });
});

describe('jobs waiting or stuck', () => {
  it('reminds about a job parked for the user for more than six hours, and not about a recent one', async () => {
    const f = await fixture();
    const parked = (id: string, h: number) =>
      job(id, { phase: 'need_human', park: { from: 'build', kind: 'agent_question', reason: 'which db?', missing: [] }, history: [{ at: hoursAgo(h), from: 'build', to: 'need_human', event: 'agent_blocked' }] });
    await addJob(f.home, parked('recent', 1));
    expect((await run('jobs', f.ctx({ now: NOON }))).status).toBe('ok');
    await addJob(f.home, parked('old', 9));
    const r = await run('jobs', f.ctx({ now: NOON }));
    expect(r.status).toBe('warn');
    expect(r.detail).toContain('"Title of old" (9 h)');
    expect(r.detail).not.toContain('recent');
  });

  it('warns about an agent phase that has run for more than four hours', async () => {
    const f = await fixture();
    await addJob(f.home, job('slow', { phase: 'build', history: [{ at: hoursAgo(5), from: 'plan', to: 'build', event: 'plan_approved' }] }));
    expect((await run('jobs', f.ctx({ now: NOON }))).detail).toContain('"Title of slow" in build');
  });
});

describe('worktrees of ended jobs', () => {
  it('warns with the safe fix when the prune would remove something', async () => {
    const f = await fixture();
    expect((await run('worktrees', f.ctx())).status).toBe('ok');
    const r = await run('worktrees', f.ctx({ probes: fakeProbes({ prune: async () => [{ job: 'old-1', worktrees: ['/w'] }] }) }));
    expect(r).toMatchObject({ status: 'warn', fixId: 'prune-worktrees' });
  });

  it('only looks: it asks the prune for a dry run', async () => {
    const f = await fixture();
    const probes = fakeProbes();
    await run('worktrees', f.ctx({ probes }));
    expect(probes.calls).toMatchObject({ prune: 1, pruneApplied: 0 });
  });
});

describe('daily budget', () => {
  const spend = async (home: string, usd: number): Promise<void> => {
    await addJob(home, job('spender', { agents: [agent({ id: 'builder', endedAt: new Date(2026, 11, 5, 9).toISOString(), costUsd: usd })] }));
  };
  it.each([
    [1, 'ok'],
    [24, 'warn'],
    [31, 'fail'],
  ] as const)('with $%d spent of a $30 cap is %s', async (usd, status) => {
    const f = await fixture();
    await spend(f.home, usd);
    expect((await run('budget', f.ctx({ now: NOON }))).status).toBe(status);
  });
});

describe('battery', () => {
  const on = (battery: object) => fakeProbes({ live: async () => ({ ...liveWith(), battery }) as Awaited<ReturnType<typeof liveWith>> });
  it.each([
    [{ present: true, source: 'battery', percent: 41, remaining: '0:45' }, 'ok'],
    [{ present: true, source: 'battery', percent: 20 }, 'warn'],
    [{ present: true, source: 'battery', percent: 9 }, 'fail'],
    [{ present: true, source: 'ac', percent: 5 }, 'ok'],
    [{ present: false, source: 'ac' }, 'ok'],
  ])('%o is %s', async (battery, status) => {
    const f = await fixture();
    expect((await run('battery', f.ctx({ probes: on(battery) }))).status).toBe(status);
  });
});

describe('disk', () => {
  it.each([
    [50, 'ok'],
    [9, 'warn'],
    [4, 'fail'],
  ] as const)('%d GB free is %s with the default limits', async (freeGb, status) => {
    const f = await fixture();
    expect((await run('disk', f.ctx({ probes: fakeProbes({ live: async () => liveWith({ freeGb }) }) }))).status).toBe(status);
  });

  it('honours the limits in harness.json', async () => {
    const f = await fixture();
    const probes = fakeProbes({ live: async () => liveWith({ freeGb: 30 }) });
    expect((await run('disk', f.ctx({ probes, config: { ops: { diskWarnGb: 40, diskFailGb: 35 } } }))).status).toBe('fail');
  });

  it('gives no reading, rather than guessing, when the machine will not say', async () => {
    const f = await fixture();
    const probes = fakeProbes({ live: async () => ({ takenAt: NOON.toISOString(), disks: 'unavailable' }) });
    for (const id of ['disk', 'memory', 'battery']) expect(await byId(id).run(f.ctx({ probes })), id).toBeUndefined();
  });
});

describe('memory', () => {
  it.each([
    [{ pressure: 'normal' }, 'ok'],
    [{ pressure: 'warning' }, 'warn'],
    [{ pressure: 'critical' }, 'fail'],
    [{ pressure: 'normal', swapGb: 13 }, 'warn'],
  ] as const)('%j is %s', async (live, status) => {
    const f = await fixture();
    expect((await run('memory', f.ctx({ probes: fakeProbes({ live: async () => liveWith(live) }) }))).status).toBe(status);
  });
});

describe('nightly reflection', () => {
  const line = (over: Record<string, unknown>) =>
    JSON.stringify({ ts: NOON.toISOString(), date: '2026-12-05', window: { since: NOON.toISOString(), until: NOON.toISOString(), days: 1 }, counts: { routes: 0, jobs: 0, decisions: 0 }, lessons: { kept: 0, updated: 0, added: 0, retired: 0, total: 0 }, proposals: 0, costUsd: 0, model: 'm', outcome: 'ok', orchestrators: [], ...over });
  const write = async (home: string, ...lines: string[]): Promise<void> => {
    const file = join(home, 'state', 'learning', 'reflections.jsonl');
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, `${lines.join('\n')}\n`);
  };

  it('is ok for a new home, then warns once jobs are older than two days and nothing ever reflected', async () => {
    const f = await fixture();
    expect((await run('reflection', f.ctx({ now: NOON }))).status).toBe('ok');
    await addJob(f.home, job('old', { createdAt: hoursAgo(100) }));
    expect(await run('reflection', f.ctx({ now: NOON }))).toMatchObject({ status: 'warn', command: 'mind reflect' });
  });

  it('warns when the last reflection failed, or is older than two days, and is ok after a recent one', async () => {
    const f = await fixture();
    await write(f.home, line({ outcome: 'failed', error: 'rate limited' }));
    const failed = await run('reflection', f.ctx({ now: NOON }));
    expect(failed.status).toBe('warn');
    expect(failed.detail).toContain('rate limited');
    await write(f.home, line({ ts: hoursAgo(60) }));
    expect((await run('reflection', f.ctx({ now: NOON }))).detail).toContain('2 days ago');
    await write(f.home, line({ ts: hoursAgo(5) }));
    expect((await run('reflection', f.ctx({ now: NOON }))).status).toBe('ok');
  });

  it('is ok when reflection is switched off', async () => {
    const f = await fixture();
    await write(f.home, line({ outcome: 'failed' }));
    expect((await run('reflection', f.ctx({ now: NOON, config: { learning: { enabled: false } } }))).status).toBe('ok');
  });
});

const ledger = (over: Partial<LedgerEntry>): LedgerEntry => ({
  ts: NOON.toISOString(), job: 'j', project: 'shop', type: 'feature', outcome: 'completed', planRounds: 0, role: 'builder', kind: 'phase', model: 'm', skills: [], scope: 'phase', outputLines: 1, skillsUsed: [], ...over,
});

describe('skills and residents', () => {
  it('flags a library skill that keeps failing, and a resident with a poor record', async () => {
    const f = await fixture();
    const ctx = f.ctx({ now: NOON });
    expect((await run('skills', ctx)).status).toBe('ok');
    expect((await run('residents', ctx)).status).toBe('ok');

    await mkdir(join(f.home, 'skills', 'flaky'), { recursive: true });
    await writeFile(join(f.home, 'skills', 'flaky', 'SKILL.md'), '---\nname: flaky\ndescription: "x"\nversion: 1\n---\n\nDo it.\n');
    await writeFile(join(f.home, 'skills', 'index.json'), JSON.stringify({ skills: [{ name: 'flaky', version: 1, acceptedAt: NOON.toISOString(), fromProposal: 'abcdef012345' }] }));
    await openAgents(f.home).roster.moveIn({ name: 'Ana', role: 'builder', skills: ['typescript'] });
    for (let i = 0; i < 3; i++) await openMemory(f.home).ledger.append(ledger({ outcome: 'failed', role: 'ana', skillsUsed: ['flaky'] }));

    expect(await run('skills', ctx)).toMatchObject({ status: 'warn' });
    expect((await run('skills', ctx)).detail).toContain('flaky (3 of 3 jobs failed)');
    expect((await run('residents', ctx)).detail).toContain('ana (3 of its last 3 jobs failed)');
  });

  it('does not blame a role that is not a resident', async () => {
    const f = await fixture();
    for (let i = 0; i < 3; i++) await openMemory(f.home).ledger.append(ledger({ outcome: 'failed', role: 'builder' }));
    expect((await run('residents', f.ctx())).status).toBe('ok');
  });
});

describe('stale locks', () => {
  const lock = async (home: string, rel: string, text?: string): Promise<string> => {
    const file = join(home, 'state', rel);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, text ?? '');
    return file;
  };

  it('warns about a lock file whose owner is dead, with the safe fix, and ignores one whose owner lives', async () => {
    const f = await fixture();
    await lock(f.home, 'jobs/live/run.lock', `${process.pid}\n`);
    expect((await run('locks', f.ctx())).status).toBe('ok');
    await lock(f.home, 'jobs/dead/run.lock', '999999\n');
    const r = await run('locks', f.ctx());
    expect(r).toMatchObject({ status: 'warn', fixId: 'clear-stale-locks' });
    expect(r.detail).toContain('jobs/dead/run.lock');
    expect(r.detail).not.toContain('jobs/live');
  });

  it('treats a lock directory as stale only when it is old', async () => {
    const f = await fixture();
    const dir = join(f.home, 'state', 'jobs', 'x', 'run.lock.lock');
    await mkdir(dir, { recursive: true });
    expect((await run('locks', f.ctx())).status).toBe('ok');
    expect((await run('locks', f.ctx({ now: new Date(Date.now() + 3_600_000) }))).status).toBe('warn');
  });
});

describe('log and state sizes', () => {
  const big = async (home: string, rel: string, mb: number): Promise<void> => {
    const file = join(home, 'state', rel);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, Buffer.alloc(mb * 1024 * 1024, 'a'));
  };

  it('is ok when nothing is big, offers rotation for a big log, and only reports a big record file', async () => {
    const f = await fixture();
    expect((await run('logs', f.ctx())).status).toBe('ok');
    await big(f.home, 'watcher/launchd.log', 21);
    expect(await run('logs', f.ctx())).toMatchObject({ status: 'warn', fixId: 'rotate-logs' });
    const g = await fixture();
    await big(g.home, 'notify/sent.jsonl', 201);
    const r = await run('logs', g.ctx());
    expect(r.status).toBe('warn');
    expect(r.fixId).toBeUndefined();
    expect(r.look).toContain('sent.jsonl');
  });
});

describe('machine scan', () => {
  it('is ok for a fresh home, and warns with the safe fix when the last scan is old', async () => {
    const f = await fixture();
    expect((await run('machine-scan', f.ctx({ now: NOON }))).status).toBe('ok');
    const file = join(f.home, 'state', 'machine', 'repos.json');
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, JSON.stringify({ version: 1, scannedAt: hoursAgo(100), roots: ['/'], maxDepth: 4, repos: [], unreadable: 0, truncated: false }));
    expect(await run('machine-scan', f.ctx({ now: NOON }))).toMatchObject({ status: 'warn', fixId: 'rescan-machine' });
    await writeFile(file, JSON.stringify({ version: 1, scannedAt: hoursAgo(2), roots: ['/'], maxDepth: 4, repos: [], unreadable: 0, truncated: false }));
    expect((await run('machine-scan', f.ctx({ now: NOON }))).status).toBe('ok');
  });
});

describe('sizes', () => {
  it('GIB is a gibibyte', () => expect(GIB).toBe(1_073_741_824));
});
