import { openAgents } from '@openclaw-mind/agents';
import { openMemory } from '@openclaw-mind/memory';
import type { LedgerEntry } from '@openclaw-mind/contracts';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { detect, openWatcher, phaseSince } from '../src/watcher.js';
import { agent, clock, fixture, harnessFor, job } from './helpers.js';

const config = { stallWarnMinutes: 30, stallEscalateMinutes: 90, deadPidGraceMinutes: 2, intervalSeconds: 60 };
const MIN = 60_000;

async function setup(over: { alive?: (pid: number) => boolean } = {}) {
  const fx = await fixture();
  const c = clock();
  const h = harnessFor(fx.home, c.now);
  const alive = { value: true };
  const w = openWatcher({ home: fx.home, harness: h, now: c.now, isAlive: over.alive ?? ((): boolean => alive.value) });
  return { ...fx, c, h, w, alive };
}
const alertLines = async (home: string): Promise<{ subject: string; kind: string; status: string }[]> =>
  (await readFile(join(home, 'state', 'watcher', 'alerts.jsonl'), 'utf8').catch(() => '')).trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));

describe('detect (pure)', () => {
  const at = Date.parse('2026-12-02T09:00:00.000Z');
  const running = (over = {}) => job({ phase: 'build', history: [{ at: '2026-12-02T09:00:00.000Z', from: 'plan_review', to: 'build', event: 'verdict' }], agents: [agent({ id: 'builder', role: 'builder', phase: 'build', pid: 42, startedAt: '2026-12-02T09:00:00.000Z' })], ...over });
  const run = (j: ReturnType<typeof job>, minutes: number, alive = true, last = at) => detect({ observations: [{ job: j, alive: { builder: alive }, lastActivity: { builder: last } }], failing: [], now: at + minutes * MIN, config });

  it('measures the stall from entering the phase', () => {
    expect(phaseSince(running())).toBe(at);
    expect(run(running(), 29)).toEqual([]);
    expect(run(running(), 30).map((f) => f.kind)).toEqual(['stall_warn']);
    expect(run(running(), 90).map((f) => f.kind)).toEqual(['stall_warn', 'stall_escalate']);
  });
  it('ignores jobs that are parked, queued or finished', () => {
    for (const phase of ['need_human', 'queued', 'done', 'cancelled'] as const) expect(run(running({ phase }), 500)).toEqual([]);
  });
  it('flags a dead pid only after the grace and only while its log has been quiet', () => {
    expect(run(running(), 1, false, at)).toEqual([]);
    expect(run(running(), 2, false, at).map((f) => f.kind)).toEqual(['dead_agent:builder']);
    expect(run(running(), 10, false, at + 9 * MIN)).toEqual([]);
    expect(run(running(), 10, true, at)).toEqual([]);
  });
  it('reports failing roles from the ledger window', () => {
    const f = detect({ observations: [], failing: [{ name: 'planner', total: 5, failed: 4, rate: 0.8 }], now: at, config });
    expect(f).toEqual([expect.objectContaining({ subject: 'role:planner', kind: 'failing_role' })]);
  });
});

describe('sweep', () => {
  it('raises a stall warning once per job and kind, then an escalation once, and clears at terminal', async () => {
    const { h, w, c, repo, home } = await setup();
    const j = await h.create({ repo, title: 'Slow', runner: 'stub' });
    c.advance(31);
    const first = await w.sweep();
    expect(first.raised.map((a) => a.kind)).toEqual(['stall_warn']);
    c.advance(5);
    expect((await w.sweep()).raised).toEqual([]);
    c.advance(60);
    expect((await w.sweep()).raised.map((a) => a.kind)).toEqual(['stall_escalate']);
    expect((await w.sweep()).raised).toEqual([]);
    expect((await alertLines(home)).filter((l) => l.status === 'raised').map((l) => l.kind)).toEqual(['stall_warn', 'stall_escalate']);
    await h.cancel(j.id);
    expect(await h.alerts.active()).toEqual([]);
    expect((await alertLines(home)).filter((l) => l.status === 'cleared')).toHaveLength(2);
    expect((await w.sweep()).raised).toEqual([]);
  });

  it('clears a stall alert when the job moves on, so the next stall can alert again', async () => {
    const { h, w, c, repo } = await setup();
    const j = await h.create({ repo, title: 'Moving', runner: 'stub' });
    c.advance(35);
    expect((await w.sweep()).raised).toHaveLength(1);
    await h.commit(j.id, { type: 'outputs_ok' });
    c.advance(1);
    expect((await w.sweep()).raised).toEqual([]);
    expect(await h.alerts.active()).toEqual([]);
    c.advance(31);
    expect((await w.sweep()).raised.map((a) => a.kind)).toEqual(['stall_warn']);
  });

  it('marks an agent whose process is gone as lost after the grace, parks the job and alerts once', async () => {
    const { h, w, c, repo, alive } = await setup();
    const j = await h.create({ repo, title: 'Crash', runner: 'stub' });
    await h.commit(j.id, { type: 'agent_started', agent: agent({ pid: 4242, startedAt: c.now().toISOString() }) });
    alive.value = false;
    c.advance(1);
    expect((await w.sweep()).lost).toEqual([]);
    c.advance(2);
    const swept = await w.sweep();
    expect(swept.lost).toEqual([`${j.id}/planner`]);
    expect(swept.raised.map((a) => a.kind)).toEqual(['dead_agent:planner']);
    const after = await h.jobs.read(j.id);
    expect(after).toMatchObject({ phase: 'need_human', park: { kind: 'agent_failed' } });
    expect(after.agents[0]?.status).toBe('lost');
    expect((await w.sweep()).raised).toEqual([]);
  });

  it('starts the oldest queued job when a slot is free', async () => {
    const { h, w, repo, home } = await setup();
    await h.create({ repo, title: 'A', runner: 'stub' });
    const b = await h.create({ repo, title: 'B', runner: 'stub' });
    const c = await h.create({ repo, title: 'C', runner: 'stub' });
    expect((await w.sweep()).promoted).toEqual([]);
    await mkdir(join(home, 'projects', 'repo'), { recursive: true });
    await writeFile(join(home, 'projects', 'repo', 'project.json'), JSON.stringify({ maxActiveJobs: 2 }));
    expect((await w.sweep()).promoted).toEqual([b.id]);
    expect((await h.jobs.read(c.id)).phase).toBe('queued');
  });

  it('warns about a failing role once, and clears it when the role recovers', async () => {
    const { h, w, home } = await setup();
    const ledger = openMemory(home).ledger;
    const entry = (outcome: LedgerEntry['outcome'], n: number): LedgerEntry => ({ ts: `2026-12-0${1 + (n % 9)}T10:0${n % 10}:00.000Z`, job: `j${n}`, project: 'p', type: 'feature', outcome, planRounds: 1, role: 'planner', kind: 'phase', model: 'm', skills: [], scope: 'phase', outputLines: 1, skillsUsed: [] });
    for (let i = 0; i < 3; i++) await ledger.append({ ...entry('failed', i), ts: `2026-12-01T10:0${i}:00.000Z` });
    expect((await w.sweep()).raised.map((a) => `${a.subject} ${a.kind}`)).toEqual(['role:planner failing_role']);
    expect((await w.sweep()).raised).toEqual([]);
    for (let i = 0; i < 6; i++) await ledger.append({ ...entry('completed', i), ts: `2026-12-02T10:0${i}:00.000Z` });
    await w.sweep();
    expect(await h.alerts.active()).toEqual([]);
    expect(openAgents(home)).toBeDefined();
  });

  it('writes last-report.txt every sweep', async () => {
    const { h, w, repo, home, c } = await setup();
    const j = await h.create({ repo, title: 'Reported', runner: 'stub' });
    c.advance(40);
    await w.sweep();
    const report = await readFile(join(home, 'state', 'watcher', 'last-report.txt'), 'utf8');
    expect(report).toContain('MIND watcher sweep at');
    expect(report).toContain('1 active, 0 queued, 0 waiting for you');
    expect(report).toContain(`${j.id} plan: Reported (40 minutes in phase)`);
    expect(report).toContain('[stall_warn]');
    await w.sweep();
    expect(await readFile(join(home, 'state', 'watcher', 'last-report.txt'), 'utf8')).toContain('Still open:');
  });

  it('reads thresholds from harness.json', async () => {
    const { h, w, repo, home, c } = await setup();
    await h.create({ repo, title: 'Tight', runner: 'stub' });
    await writeFile(join(home, 'harness.json'), JSON.stringify({ watcher: { stallWarnMinutes: 5 } }));
    c.advance(6);
    expect((await w.sweep()).raised.map((a) => a.kind)).toEqual(['stall_warn']);
  });
});
