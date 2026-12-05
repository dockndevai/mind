import { mkdir, mkdtemp, realpath, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { UserEvent } from '@openclaw-mind/contracts';
import { openPolicy } from '@openclaw-mind/policy';
import type { GhIssue, GitHub } from '@openclaw-mind/triage';
import { describe, expect, it } from 'vitest';
import { runTriageCommand, type TriageCommandDeps } from '../src/commands/triage.js';
import { runWatch } from '../src/commands/watch.js';

const R = 'acme/widgets';
const at = (hhmm: string) => () => new Date(`2026-12-05T${hhmm}:00Z`);
const gh: GhIssue = { number: 4, title: 'Crash', body: 'It crashes', labels: [], author: null, createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-02T00:00:00Z', comments: [] };

async function setup() {
  const home = join(await realpath(await mkdtemp(join(tmpdir(), 'mind-triage-cli-'))), 'mind-home');
  await mkdir(home, { recursive: true });
  await writeFile(join(home, 'harness.json'), JSON.stringify({ triage: { repos: [R] } }));
  const writes: string[] = [];
  const github: GitHub = { listIssues: async () => [gh], listLabels: async () => ['bug'], addLabels: async (r, n, l) => void writes.push(`label ${r}#${n} ${l.join(',')}`), comment: async (r, n, b) => void writes.push(`comment ${r}#${n} ${b}`) };
  const runner = {
    id: 'claude' as const,
    start: async (run: { deliverables: readonly string[] }) => {
      await writeFile(run.deliverables[0] as string, JSON.stringify({ issues: [{ repo: R, number: 4, type: 'bug', severity: 'critical', area: 'start', summary: 'Crash on start', suggestedLabels: ['bug'], fixable: true }] }));
      return { pid: undefined, stop: () => undefined, done: Promise.resolve({ code: 0, timedOut: false, costUsd: 0.03, model: 'low-model' }) };
    },
  };
  const events: UserEvent[] = [];
  const out: string[] = [];
  const deps: TriageCommandDeps = { github, runner, notify: async (e) => void events.push(e), now: at('09:00') };
  const cmd = (action: string | undefined, args: string[] = [], over: Partial<TriageCommandDeps> = {}) => runTriageCommand({ home, action, args }, (l) => out.push(l), { ...deps, ...over });
  return { home, writes, events, out, cmd, github };
}

describe('mind triage', () => {
  it('run fills the queue and tells the user once, list shows it, act dismiss changes nothing on GitHub', async () => {
    const { cmd, out, events, writes } = await setup();
    expect(await cmd('run')).toBe(0);
    expect(out.join('\n')).toContain('Classified 1 of 1 issue');
    expect(out.join('\n')).toContain('T1 [bug/critical] acme/widgets#4 Crash on start (new)');
    expect(events).toHaveLength(1);
    out.length = 0;
    expect(await cmd('list')).toBe(0);
    expect(out).toEqual(['T1 [bug/critical] acme/widgets#4 Crash on start (new)']);
    expect(await cmd('act', ['T1', 'dismiss'])).toBe(0);
    out.length = 0;
    await cmd('list');
    expect(out).toEqual(['The triage queue is empty.']);
    expect(writes).toEqual([]);
  });

  it('act label waits, and mind list settles the write once the request is approved', async () => {
    const { cmd, out, writes, home } = await setup();
    await cmd('run');
    out.length = 0;
    expect(await cmd('act', ['T1', 'label'])).toBe(0);
    const id = /approve (ap_[0-9a-f]{8})/.exec(out.join('\n'))?.[1] as string;
    expect(id).toBeDefined();
    expect(writes).toEqual([]);
    await (await openPolicy(home, { now: at('09:01') }).approvals()).resolve(id, 'approve');
    out.length = 0;
    await cmd('list');
    expect(out.join('\n')).toContain('added bug on GitHub');
    expect(writes).toEqual(['label acme/widgets#4 bug']);
  });

  it('exits 1 when a run fails, 2 on a bad action, and prints usage with no action', async () => {
    const { cmd, out } = await setup();
    const failing = { id: 'claude' as const, start: async () => ({ pid: undefined, stop: () => undefined, done: Promise.resolve({ code: 1, timedOut: false }) }) };
    expect(await cmd('run', [], { runner: failing })).toBe(1);
    expect(await cmd('act', ['T1', 'close'])).toBe(2);
    expect(await cmd('nonsense')).toBe(2);
    out.length = 0;
    expect(await cmd(undefined)).toBe(0);
    expect(out.join('\n')).toContain('mind triage run');
  });
});

describe('the watcher', () => {
  it('settles approved triage writes on each sweep, and still sweeps when settling fails', async () => {
    const { cmd, home, writes, out } = await setup();
    await cmd('run');
    await cmd('act', ['T1', 'label']);
    const approvals = await openPolicy(home, { now: at('09:01') }).approvals();
    const pending = await approvals.pending();
    await approvals.resolve(pending[0]?.id as string, 'approve');
    const { settleTriage } = await import('@openclaw-mind/triage');
    const github: GitHub = { listIssues: async () => [], listLabels: async () => [], addLabels: async (r, n, l) => void writes.push(`label ${r}#${n} ${l.join(',')}`), comment: async () => undefined };
    expect(await runWatch({ home, once: true, now: at('09:05'), settleTriage: (h) => settleTriage(h, { github, now: at('09:05') }) }, (l) => out.push(l))).toBe(0);
    expect(writes).toEqual(['label acme/widgets#4 bug']);
    expect(await runWatch({ home, once: true, now: at('09:06'), settleTriage: () => Promise.reject(new Error('no gh')) }, () => undefined)).toBe(0);
  });
});
