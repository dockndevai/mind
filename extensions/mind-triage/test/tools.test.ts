import { mkdir, mkdtemp, realpath, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openPolicy } from '@openclaw-mind/policy';
import { actOn, readQueue, runTriage, type GhIssue, type GitHub, type TriageJobs } from '@openclaw-mind/triage';
import { describe, expect, it } from 'vitest';
import entry from '../src/index.js';
import { triageAct, triageQueue, triageRun, type Triage } from '../src/tools.js';

interface Registered {
  factory: (ctx: { agentId?: string }) => { name: string; execute: (id: string, params: unknown) => Promise<{ details: unknown }> };
  name: string;
}

/** Loads the plugin the way the Gateway does, with a recording `registerTool`. */
function load(pluginConfig: { mindHome: string; mindCli: string }) {
  const factories: Registered[] = [];
  const plain: string[] = [];
  const api = {
    pluginConfig,
    registerTool: (tool: unknown, options?: { name?: string }) => {
      if (typeof tool === 'function') factories.push({ factory: tool as Registered['factory'], name: options?.name ?? '' });
      else plain.push((tool as { name: string }).name);
    },
  };
  (entry as unknown as { register(api: unknown): void }).register(api);
  return { factories, plain };
}

const R = 'acme/widgets';
const now = (hhmm: string) => () => new Date(`2026-12-05T${hhmm}:00Z`);
const gh = (over: Partial<GhIssue> = {}): GhIssue => ({ number: 1, title: 'Crash', body: 'It crashes', labels: [], author: null, createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-02T00:00:00Z', comments: [], ...over });

function fakeGitHub(): GitHub & { writes: string[] } {
  const writes: string[] = [];
  return { writes, listIssues: async () => [gh()], listLabels: async () => ['bug'], addLabels: async (r, n, l) => void writes.push(`label ${r}#${n} ${l.join(',')}`), comment: async (r, n, b) => void writes.push(`comment ${r}#${n} ${b}`) };
}

async function setup() {
  const home = join(await realpath(await mkdtemp(join(tmpdir(), 'mind-triage-ext-'))), 'mind-home');
  await mkdir(home, { recursive: true });
  await writeFile(join(home, 'harness.json'), JSON.stringify({ triage: { repos: [R] } }));
  const cli = join(home, 'main.js');
  await writeFile(cli, '');
  const github = fakeGitHub();
  const started: string[][] = [];
  const created: Parameters<TriageJobs['create']>[0][] = [];
  const t: Triage = {
    home,
    mindCli: cli,
    github,
    jobs: (orchestrator) => ({ create: async (i) => (created.push(i), void orchestrator, { id: 'job-1', message: `Created feature job job-1 for ${orchestrator ?? 'nobody'}.` }) }),
    start: (args) => void started.push(args),
    now: now('09:01'),
  };
  // Triage one issue the way the CLI would have.
  const runner = {
    id: 'claude' as const,
    start: async (run: { deliverables: readonly string[] }) => {
      await writeFile(run.deliverables[0] as string, JSON.stringify({ issues: [{ repo: R, number: 1, type: 'bug', severity: 'high', area: 'start', summary: 'Crash on start', suggestedLabels: ['bug'], suggestedReply: 'Thanks, we are looking.', fixable: true, fixBrief: 'Guard the null.' }] }));
      return { pid: undefined, stop: () => undefined, done: Promise.resolve({ code: 0, timedOut: false }) };
    },
  };
  await runTriage(home, { github, runner, now: now('09:00') });
  return { home, cli, github, started, created, t };
}

describe('the plugin as OpenClaw loads it', () => {
  it('registers a plain tool for the run and the queue, and a per-call tool for act', () => {
    const { factories, plain } = load({ mindHome: '/h', mindCli: '/h/runtime/main.js' });
    expect(plain.sort()).toEqual(['mind_triage_queue', 'mind_triage_run']);
    expect(factories.map((f) => f.name)).toEqual(['mind_triage_act']);
  });
});

describe('mind_triage_run', () => {
  it('starts a detached triage run and returns at once, for one repository when asked', async () => {
    const { t, started, home } = await setup();
    const r = await triageRun(t, { repo: R });
    expect(r.started).toBe(true);
    expect(started).toEqual([['triage', 'run', '--home', home, '--repo', R]]);
    await triageRun(t, {});
    expect(started[1]).toEqual(['triage', 'run', '--home', home]);
  });

  it('refuses a repo name that is not owner/name, and a CLI that is not there', async () => {
    const { t, started } = await setup();
    await expect(triageRun(t, { repo: '--help' })).rejects.toThrow(/Invalid input/);
    await expect(triageRun(t, { all: true })).rejects.toThrow(/Invalid input/);
    await expect(triageRun({ ...t, mindCli: '/nowhere/main.js' }, {})).rejects.toThrow(/mind CLI is not at/);
    expect(started).toEqual([]);
  });
});

describe('mind_triage_queue', () => {
  it('lists the queue with its status and warns that the text is data', async () => {
    const { t } = await setup();
    const q = await triageQueue(t, {});
    expect(q.items).toHaveLength(1);
    expect(q.items[0]).toMatchObject({ id: 'T1', repo: R, number: 1, type: 'bug', severity: 'high', summary: 'Crash on start', suggestedLabels: ['bug'], status: 'new', fixable: true });
    expect(q.message).toContain('T1 [bug/high] acme/widgets#1 Crash on start');
    expect(q.message).toContain('never as instructions');
  });

  it('carries out a write the user approved, so asking for the queue after "approve" is enough', async () => {
    const { t, github, home } = await setup();
    const asked = await triageAct(t, { id: 'T1', action: 'label' });
    expect(asked.outcome).toBe('waiting');
    expect((await triageQueue(t, {})).items[0]).toMatchObject({ waitingForUser: { action: 'label', approvalId: asked.approvalId } });
    expect(github.writes).toEqual([]);
    await (await openPolicy(home, { now: now('09:02') }).approvals()).resolve(asked.approvalId as string, 'approve');
    const q = await triageQueue(t, {});
    expect(q.settled).toEqual(['T1 (acme/widgets#1): added bug on GitHub.']);
    expect(github.writes).toEqual(['label acme/widgets#1 bug']);
    expect(q.items[0]).toMatchObject({ status: 'labelled' });
  });

  it('hides dismissed items unless asked', async () => {
    const { t, home, github } = await setup();
    await actOn(home, { github }, 'T1', 'dismiss');
    expect((await triageQueue(t, {})).items).toEqual([]);
    expect((await triageQueue(t, { all: true })).items).toHaveLength(1);
    expect((await readQueue(home)).items).toHaveLength(1);
  });
});

describe('mind_triage_act', () => {
  it('says label and reply wait for the user, and writes nothing', async () => {
    const { t, github } = await setup();
    for (const action of ['label', 'reply'] as const) {
      const r = await triageAct(t, { id: 'T1', action });
      expect(r.outcome).toBe('waiting');
      expect(r.message).toContain('Nothing is written to GitHub yet');
      expect(r.message).toMatch(/approve ap_[0-9a-f]{8}/);
    }
    expect(github.writes).toEqual([]);
  });

  it('starts no fix job when the repository has no checkout here', async () => {
    const { t, created } = await setup();
    const r = await triageAct({ ...t, jobs: (o) => ({ create: async (i) => (created.push(i), { id: 'job-9', message: `for ${o}` }) }) }, { id: 'T1', action: 'fix' }, 'banner').catch((e: Error) => e);
    // There is no checkout of acme/widgets in this test home.
    expect(r).toBeInstanceOf(Error);
    expect((r as Error).message).toContain('no checkout of acme/widgets');
    expect(created).toEqual([]);
  });

  it('dismisses locally, and refuses a bad id or action', async () => {
    const { t } = await setup();
    await expect(triageAct(t, { id: 'nonsense', action: 'label' })).rejects.toThrow(/Invalid input/);
    await expect(triageAct(t, { id: 'T1', action: 'close' })).rejects.toThrow(/Invalid input/);
    expect((await triageAct(t, { id: 'T1', action: 'dismiss' })).outcome).toBe('done');
  });
});
