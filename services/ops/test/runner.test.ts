import { createDispatcher, createFakeNotifier } from '@openclaw-mind/notify';
import type { UserEvent } from '@openclaw-mind/contracts';
import { openAlerts } from '@openclaw-mind/harness';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { checksDue, opsTick, pendingEvents, readFixes, readHealth, runChecks, type Check, type Delivery, type OpsContext } from '../src/index.js';
import { fakeProbes, fixture, liveWith } from './fake.js';

type OpsContextLive = Awaited<ReturnType<OpsContext['probes']['live']>>;
const MIN = 60_000;
const at = (base: Date, minutes: number): Date => new Date(base.getTime() + minutes * MIN);

/** A watcher turn that sends through the real dispatcher into a fake notifier, as `mind watch` does, and keeps what it sent. */
function harness(home: string) {
  const notifier = createFakeNotifier();
  const events: UserEvent[] = [];
  const sendAt = (now: Date) => {
    const dispatcher = createDispatcher({ home, notifier, now: () => now });
    return async (e: UserEvent): Promise<Delivery> => {
      events.push(e);
      return (await dispatcher.notify(e)).delivery;
    };
  };
  return { notifier, events, sendAt };
}

describe('telling the user only what needs them', () => {
  it('says nothing about tight memory or a recovery, and speaks up for a failure or a low battery', async () => {
    const f = await fixture();
    const t0 = new Date(2026, 11, 5, 12, 0);
    let gateway = true;
    let live = liveWith({ pressure: 'warning' });
    const probes = fakeProbes({ gatewayRunning: async () => gateway, live: async () => live });
    const h = harness(f.home);
    const turn = (m: number) => opsTick(f.ctx({ now: at(t0, m), probes, config: { ops: { reportHour: null } } }), h.sendAt(at(t0, m)));
    await turn(0);
    expect(h.notifier.sent).toEqual([]);
    gateway = false;
    await turn(10);
    expect(h.notifier.sent).toHaveLength(1);
    gateway = true;
    await turn(20);
    expect(h.notifier.sent).toHaveLength(1);
    live = { ...liveWith(), battery: { present: true, source: 'battery', percent: 15 } };
    await turn(30);
    expect(h.notifier.sent).toHaveLength(2);
    expect(h.notifier.sent[1]).toContain('Battery is down to 15%');
  });
});

describe('a battery running out', () => {
  const battery = (percent: number, source: 'battery' | 'ac' = 'battery') => ({ ...liveWith(), battery: { present: true, source, percent } });
  const t0 = new Date(2026, 11, 5, 12, 0);

  it('is told between two runs of the checks, before anything else that is wrong', async () => {
    const f = await fixture();
    let live = battery(40);
    let gateway = true;
    const probes = fakeProbes({ live: async () => live, gatewayRunning: async () => gateway });
    const h = harness(f.home);
    const turn = (m: number) => opsTick(f.ctx({ now: at(t0, m), probes, config: { ops: { reportHour: null } } }), h.sendAt(at(t0, m)));
    await turn(0);
    live = battery(18);
    expect((await turn(1)).checked).toBe(false);
    expect(h.notifier.sent).toHaveLength(1);
    expect(h.notifier.sent[0]).toContain('Battery is down to 18%');
    // Everything breaks at once: the battery speaks first, and the rest follows a sweep later.
    live = battery(6);
    gateway = false;
    await turn(5);
    expect(h.notifier.sent).toHaveLength(2);
    expect(h.notifier.sent[1]).toContain('Battery is at 6%');
    await turn(6);
    expect(h.notifier.sent[2]).toContain('The Gateway is down');
  });

  it('is told before a slow check has answered', async () => {
    const f = await fixture();
    let live = battery(40);
    const h = harness(f.home);
    let sentWhenAsked = -1;
    const probes = fakeProbes({ live: async () => live, gatewayRunning: async () => ((sentWhenAsked = h.notifier.sent.length), true) });
    const turn = (m: number) => opsTick(f.ctx({ now: at(t0, m), probes, config: { ops: { reportHour: null } } }), h.sendAt(at(t0, m)));
    await turn(0);
    live = battery(8);
    await turn(5);
    expect(sentWhenAsked).toBe(1);
  });

  it('is not forgotten when one reading fails, and is not told again', async () => {
    const f = await fixture();
    let live: OpsContextLive = battery(8);
    const probes = fakeProbes({ live: async () => live });
    const h = harness(f.home);
    const turn = (m: number) => opsTick(f.ctx({ now: at(t0, m), probes, config: { ops: { reportHour: null } } }), h.sendAt(at(t0, m)));
    await turn(0);
    live = { takenAt: t0.toISOString(), disks: 'unavailable', memory: 'unavailable', battery: 'unavailable' };
    await turn(5);
    live = battery(7);
    await turn(10);
    expect(h.notifier.sent).toHaveLength(1);
    // Nothing read for over an hour is worth a word.
    live = { takenAt: t0.toISOString(), disks: 'unavailable', memory: 'unavailable', battery: 'unavailable' };
    await turn(75);
    expect((await readHealth(f.home))?.checks.find((c) => c.id === 'battery')).toMatchObject({ status: 'warn', detail: 'Battery could not be read.' });
  });
});

describe('alerts across sweeps', () => {
  it('tells the user once when something breaks and once when it recovers', async () => {
    const f = await fixture();
    const t0 = new Date(2026, 11, 5, 12, 0);
    let gateway = true;
    const probes = fakeProbes({ gatewayRunning: async () => gateway });
    const h = harness(f.home);
    const turn = (minutes: number) => {
      const now = at(t0, minutes);
      return opsTick(f.ctx({ now, probes, config: { ops: { reportHour: null, tell: 'all' } } }), h.sendAt(now));
    };

    await turn(0);
    expect(h.notifier.sent).toEqual([]);

    gateway = false;
    await turn(10);
    await turn(20);
    await turn(30);
    expect(h.notifier.sent).toHaveLength(1);
    expect(h.notifier.sent[0]).toMatch(/^⚠️ The Gateway is down/);
    expect(h.notifier.sent[0]).toContain('Fix: openclaw gateway start');

    gateway = true;
    await turn(40);
    await turn(50);
    await turn(60);
    expect(h.notifier.sent).toHaveLength(2);
    expect(h.notifier.sent[1]).toBe('✅ OpenClaw Gateway is back to normal.');
    expect(await openAlerts(f.home).active()).toEqual([]);

    // It can break again, and the user hears about that too.
    gateway = false;
    await turn(70);
    expect(h.notifier.sent).toHaveLength(3);
  });

  it('keeps one alert per check in the existing alert store, and none while everything is fine', async () => {
    const f = await fixture();
    const now = new Date(2026, 11, 5, 12, 0);
    await runChecks(f.ctx({ now, probes: fakeProbes({ gatewayRunning: async () => false }) }));
    await runChecks(f.ctx({ now: at(now, 10), probes: fakeProbes({ gatewayRunning: async () => false }) }));
    const open = await openAlerts(f.home).active();
    expect(open.map((a) => [a.subject, a.kind])).toEqual([['ops:gateway', 'ops_fail']]);
  });

  it('sends a changed severity as a new message, not as a recovery', async () => {
    const f = await fixture();
    const t0 = new Date(2026, 11, 5, 12, 0);
    let freeGb = 8;
    const probes = fakeProbes({ live: async () => liveWith({ freeGb }) });
    const h = harness(f.home);
    const turn = (m: number) => opsTick(f.ctx({ now: at(t0, m), probes, config: { ops: { reportHour: null, tell: 'all' } } }), h.sendAt(at(t0, m)));
    await turn(0);
    freeGb = 3;
    await turn(10);
    expect(h.notifier.sent.map((t) => t.split('\n')[0])).toEqual(['⚠️ Disk is filling up: 8.0 GB free on /.', '⚠️ Disk is nearly full: only 3.0 GB free on /.']);
    expect(h.notifier.sent.some((t) => t.includes('back to normal'))).toBe(false);
  });

  it('retries a notice whose send failed, because the alert is still open', async () => {
    const f = await fixture();
    const t0 = new Date(2026, 11, 5, 12, 0);
    const notifier = createFakeNotifier({ failures: 1 });
    const probes = fakeProbes({ gatewayRunning: async () => false });
    for (const m of [0, 10, 20]) {
      const now = at(t0, m);
      const dispatcher = createDispatcher({ home: f.home, notifier, now: () => now });
      await opsTick(f.ctx({ now, probes, config: { ops: { reportHour: null, tell: 'all' } } }), async (e) => (await dispatcher.notify(e)).delivery);
    }
    expect(notifier.sent).toHaveLength(1);
  });
});

describe('throttling', () => {
  it('runs the checks at most every checkEveryMinutes', async () => {
    const f = await fixture();
    const t0 = new Date(2026, 11, 5, 12, 0);
    let asked = 0;
    const probes = fakeProbes({ gatewayRunning: async () => (asked++, true) });
    const tick = (m: number) => opsTick(f.ctx({ now: at(t0, m), probes, config: { ops: { reportHour: null, tell: 'all' } } }));
    expect((await tick(0)).checked).toBe(true);
    expect((await tick(3)).checked).toBe(false);
    expect((await tick(4)).checked).toBe(false);
    expect((await tick(5)).checked).toBe(true);
    expect(asked).toBe(2);
  });

  it('honours a longer interval from harness.json', async () => {
    const f = await fixture();
    const t0 = new Date(2026, 11, 5, 12, 0);
    const config = { ops: { checkEveryMinutes: 30, reportHour: null } };
    await opsTick(f.ctx({ now: t0, config }));
    expect((await opsTick(f.ctx({ now: at(t0, 20), config }))).checked).toBe(false);
    expect((await opsTick(f.ctx({ now: at(t0, 31), config }))).checked).toBe(true);
  });

  it('runs no checks when checkEveryMinutes is null', async () => {
    const f = await fixture();
    let asked = 0;
    const probes = fakeProbes({ gatewayRunning: async () => (asked++, false) });
    const tick = await opsTick(f.ctx({ now: new Date(2026, 11, 5, 12, 0), probes, config: { ops: { checkEveryMinutes: null, reportHour: null } } }));
    expect(tick.checked).toBe(false);
    expect(asked).toBe(0);
  });

  it('skips a slow check inside its own minimum interval, but a forced run never does', async () => {
    const f = await fixture();
    const t0 = new Date(2026, 11, 5, 12, 0);
    let runs = 0;
    const slow: Check = { id: 'slow', title: 'Slow', area: 'plugins', minIntervalMinutes: 60, run: async () => (runs++, { status: 'ok', detail: 'fine' }) };
    await runChecks(f.ctx({ now: t0 }), { checks: [slow] });
    await runChecks(f.ctx({ now: at(t0, 20) }), { checks: [slow] });
    expect(runs).toBe(1);
    await runChecks(f.ctx({ now: at(t0, 61) }), { checks: [slow] });
    expect(runs).toBe(2);
    await runChecks(f.ctx({ now: at(t0, 62) }), { checks: [slow], force: true });
    expect(runs).toBe(3);
  });

  it('says a first run is due, and a later one only when the interval has passed', async () => {
    const f = await fixture();
    const t0 = new Date(2026, 11, 5, 12, 0);
    expect(checksDue(await readHealth(f.home), t0, 10)).toBe(true);
    await runChecks(f.ctx({ now: t0 }));
    expect(checksDue(await readHealth(f.home), at(t0, 9), 10)).toBe(false);
    expect(checksDue(await readHealth(f.home), at(t0, 10), 10)).toBe(true);
  });
});

describe('health.json', () => {
  it('records the latest result of each check and how long it has had that status', async () => {
    const f = await fixture();
    const t0 = new Date(2026, 11, 5, 12, 0);
    const probes = fakeProbes({ gatewayRunning: async () => false });
    await runChecks(f.ctx({ now: t0, probes }));
    await runChecks(f.ctx({ now: at(t0, 25), probes }));
    const gateway = (await readHealth(f.home))?.checks.find((c) => c.id === 'gateway');
    expect(gateway).toMatchObject({ status: 'fail', since: t0.toISOString(), checkedAt: at(t0, 25).toISOString(), command: 'openclaw gateway start' });
  });

  it('turns a check that throws or never answers into a fail for that check only', async () => {
    const f = await fixture();
    const boom: Check = { id: 'boom', title: 'Boom', area: 'gateway', run: async () => Promise.reject(new Error('it broke')) };
    const fine: Check = { id: 'fine', title: 'Fine', area: 'disk', run: async () => ({ status: 'ok', detail: 'fine' }) };
    const health = await runChecks(f.ctx({ now: new Date() }), { checks: [boom, fine] });
    expect(health.checks.map((c) => [c.id, c.status])).toEqual([['boom', 'fail'], ['fine', 'ok']]);
    expect(health.checks[0]?.detail).toContain('it broke');
  });

  it('survives a corrupt health.json by starting over', async () => {
    const f = await fixture();
    await mkdir(join(f.home, 'state', 'ops'), { recursive: true });
    await writeFile(join(f.home, 'state', 'ops', 'health.json'), '{not json');
    expect(await readHealth(f.home)).toBeUndefined();
    expect((await runChecks(f.ctx({ now: new Date() }))).checks.length).toBeGreaterThan(5);
  });
});

describe('automatic fixes', () => {
  const staleLock = async (home: string): Promise<string> => {
    const file = join(home, 'state', 'jobs', 'gone', 'run.lock');
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, '999999\n');
    return file;
  };
  const exists = (file: string): Promise<boolean> => import('node:fs/promises').then((fs) => fs.stat(file).then(() => true, () => false));

  it('fixes what ops.autoFix allows, records it, and raises no alert for a problem that is gone', async () => {
    const f = await fixture();
    const lock = await staleLock(f.home);
    const health = await runChecks(f.ctx({ now: new Date() }));
    expect(await exists(lock)).toBe(false);
    expect(health.checks.find((c) => c.id === 'locks')?.status).toBe('ok');
    expect(await readFixes(f.home)).toMatchObject([{ fix: 'clear-stale-locks', by: 'auto', ok: true, check: 'locks' }]);
    expect(await openAlerts(f.home).active()).toEqual([]);
  });

  it('only reports a problem whose fix is not in autoFix, with the command to run', async () => {
    const f = await fixture();
    const lock = await staleLock(f.home);
    const ctx = f.ctx({ now: new Date(), config: { ops: { autoFix: [] } } });
    await runChecks(ctx);
    expect(await exists(lock)).toBe(true);
    expect(await readFixes(f.home)).toEqual([]);
    const [event] = await pendingEvents(f.home, ctx.now, 'all');
    expect(event).toMatchObject({ type: 'ops_alert', check: 'locks', status: 'warn', fix: 'mind ops fix clear-stale-locks' });
  });

  it('ignores an autoFix id that is not in the safe registry', async () => {
    const f = await fixture();
    const lock = await staleLock(f.home);
    await runChecks(f.ctx({ now: new Date(), config: { ops: { autoFix: ['restart-gateway', 'delete-everything'] } } }));
    expect(await exists(lock)).toBe(true);
    expect(await readFixes(f.home)).toEqual([]);
  });

  it('does not repeat a fix that did not help for six hours', async () => {
    const f = await fixture();
    const t0 = new Date(2026, 11, 5, 12, 0);
    const probes = fakeProbes();
    const old = new Date(2026, 11, 1).toISOString();
    await mkdir(join(f.home, 'state', 'machine'), { recursive: true });
    await writeFile(join(f.home, 'state', 'machine', 'repos.json'), JSON.stringify({ version: 1, scannedAt: old, roots: ['/'], maxDepth: 4, repos: [], unreadable: 0, truncated: false }));
    const config = { ops: { autoFix: ['rescan-machine'], reportHour: null } };
    await runChecks(f.ctx({ now: t0, probes, config }), { force: true });
    await runChecks(f.ctx({ now: at(t0, 60), probes, config }), { force: true });
    expect(probes.calls.rescan).toBe(1);
    await runChecks(f.ctx({ now: at(t0, 7 * 60), probes, config }), { force: true });
    expect(probes.calls.rescan).toBe(2);
  });

  it('does not fix anything when asked only to look', async () => {
    const f = await fixture();
    const lock = await staleLock(f.home);
    await runChecks(f.ctx({ now: new Date() }), { autoFix: false });
    expect(await exists(lock)).toBe(true);
  });
});

describe('the real registry against healthy fakes', () => {
  it('finds nothing wrong, so a quiet system sends no alert', async () => {
    const f = await fixture();
    const ctx: OpsContext = f.ctx({ now: new Date() });
    const health = await runChecks(ctx);
    expect(health.checks.filter((c) => c.status !== 'ok').map((c) => `${c.id}: ${c.detail}`)).toEqual([]);
  });
});
