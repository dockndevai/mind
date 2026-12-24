import type { Job, UserEvent } from '@openclaw-mind/contracts';
import { openPolicy } from '@openclaw-mind/policy';
import { mkdtemp, readFile, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createStubRunner, openHarness, openHub, openJobs, openProjects, openWorkers, readLink, runWorker, saveLink, serveHub, snapshotJobs, withWorkers, type Harness } from '../src/index.js';
import { fixture, rolesDir, writeStub } from './helpers.js';

const stopAll: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const stop of stopAll.splice(0).reverse()) await stop();
});

const openAt = (home: string, onEvent?: (e: UserEvent) => void): Harness => openHarness({ home, rolesDir, runners: { stub: createStubRunner(), claude: createStubRunner() }, ...(onEvent === undefined ? {} : { onEvent }) });

async function until<T>(what: string, read: () => Promise<T | undefined>, ms = 15_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await read();
    if (v !== undefined) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 40));
  }
}

/**
 * A coordinator (its own MIND home, a hub on a loopback port) and a worker (its own home and repository, running
 * the same loop `mind worker connect` runs), joined by the real HTTP connection.
 */
async function pair(opts: { launchStub?: (home: string, id: string) => Promise<void> } = {}) {
  const worker = await fixture();
  const coordinator = await mkdtemp(join(tmpdir(), 'mind-coordinator-'));
  const events: UserEvent[] = [];
  const hub = await serveHub({ home: coordinator, host: '127.0.0.1', port: 0, onEvent: (e) => void events.push(e) });
  stopAll.push(() => hub.close());
  const token = await hub.hub.workers.add('w1');
  await openProjects(coordinator).add({ name: 'app', repo: '/srv/app', worker: 'w1' });
  await openProjects(worker.home).add({ name: 'app', repo: worker.repo });

  const wharness = openAt(worker.home);
  const abort = new AbortController();
  const lines: string[] = [];
  const running = runWorker({
    home: worker.home,
    link: { url: `http://127.0.0.1:${hub.port}`, token },
    harness: wharness,
    launch: (id) => {
      void (async () => {
        await opts.launchStub?.(worker.home, id);
        await wharness.run(id).catch(() => undefined);
      })();
    },
    signal: abort.signal,
    print: (l) => lines.push(l),
    info: { platform: 'test', node: process.version, mindVersion: '0.0.0' },
    reportEveryMs: 50,
    sweepEveryMs: 60_000,
  });
  running.catch(() => undefined);
  stopAll.push(async () => {
    abort.abort();
    await running.catch(() => undefined);
  });
  const harness = withWorkers(openAt(coordinator), { home: coordinator, waitMs: 10_000 });
  await until('the worker to connect', async () => ((await hub.hub.workers.read('w1'))?.lastSeenAt === undefined ? undefined : true));
  return { worker, coordinator, hub, harness, events, lines, token, wharness, abort, running };
}

const phaseOf = (home: string, id: string) => async (): Promise<Job['phase'] | undefined> => (await openJobs(home).read(id).catch(() => undefined))?.phase;

describe('a job on a remote worker', () => {
  it('is created, run and finished on the worker, and the coordinator follows it as a read-only copy', async () => {
    const t = await pair();
    const created = await t.harness.create({ repo: '', project: 'app', title: 'Remote thing', runner: 'stub', orchestrator: 'banner' });
    expect(created).toMatchObject({ project: 'app', worker: 'w1', orchestrator: 'banner' });
    // The repository, the worktrees and the logs are on the worker.
    // The copy is written before the user is told, so wait for the notice, not the phase.
    await until('the done notice', async () => (t.events.some((e) => e.type === 'done') ? true : undefined));
    const mirror = await openJobs(t.coordinator).read(created.id);
    const real = await openJobs(t.worker.home).read(created.id);
    expect(real.worker).toBeUndefined();
    expect({ ...mirror, worker: undefined }).toEqual({ ...real, worker: undefined });
    expect(await readFile(join(t.coordinator, 'state', 'jobs', created.id, 'notes.md'), 'utf8')).toContain('-> done');
    await expect(stat(join(t.coordinator, 'projects', 'app', 'worktrees'))).rejects.toThrow();
    expect((await stat(join(t.worker.home, 'projects', 'app', 'worktrees', created.id))).isDirectory()).toBe(true);
    // The notice for the end comes from the coordinator, once.
    expect(t.events.filter((e) => e.type === 'done')).toEqual([expect.objectContaining({ type: 'done', job: created.id })]);
    // The coordinator cannot run or move its copy.
    await expect(t.harness.run(created.id)).rejects.toThrow(/runs on worker w1/);
    await expect(openJobs(t.coordinator).apply(created.id, { type: 'cancel' })).rejects.toThrow(/only place that can change it/);
  });

  it('parks on the worker, tells the user from the coordinator, and an answer given on the coordinator reaches it', async () => {
    const t = await pair({ launchStub: (home, id) => writeStub(home, id, { planReviewVerdicts: [] }) });
    const created = await t.harness.create({ repo: '', project: 'app', title: 'Plan first', runner: 'stub', planFirst: true });
    await until('the plan hold notice', async () => (t.events.some((e) => e.type === 'plan_hold') ? true : undefined));
    expect(await phaseOf(t.coordinator, created.id)()).toBe('need_human');
    expect(t.events.filter((e) => e.type === 'plan_hold')).toEqual([expect.objectContaining({ type: 'plan_hold', job: created.id })]);
    const after = await t.harness.answer(created.id, 'approve');
    expect(after.worker).toBe('w1');
    await until('done after the answer', async () => ((await phaseOf(t.coordinator, created.id)()) === 'done' ? true : undefined));
    expect((await openJobs(t.worker.home).read(created.id)).history.some((h) => h.event === 'human_answer')).toBe(true);
  });

  it('keeps a job where it is when an older report arrives late, so the user hears of the end once', async () => {
    const worker = await fixture();
    const coordinator = await mkdtemp(join(tmpdir(), 'mind-coordinator-'));
    const events: UserEvent[] = [];
    const hub = openHub({ home: coordinator, onEvent: (e) => void events.push(e) });
    await hub.workers.add('w1');
    const record = await hub.workers.read('w1');
    if (record === undefined) throw new Error('no worker record');
    const real = openJobs(worker.home);
    const job = await openAt(worker.home).create({ repo: worker.repo, project: 'app', title: 'Twice', runner: 'stub' });
    const report = async () => ({ jobs: [{ id: job.id, files: { 'job.json': await readFile(join(worker.home, 'state', 'jobs', job.id, 'job.json'), 'utf8') } }], approvals: [], results: [] });
    const older = await report();
    await hub.accept(record, older);
    await real.apply(job.id, { type: 'cancel' });
    const cancelled = await report();
    // The worker's report loop and its command loop each send a snapshot, and the older one can land second.
    await hub.accept(record, cancelled);
    await hub.accept(record, older);
    await hub.accept(record, cancelled);
    expect((await openJobs(coordinator).read(job.id)).phase).toBe('cancelled');
    expect(events.filter((e) => e.type === 'cancelled')).toHaveLength(1);
  });

  it('can be cancelled from the coordinator', async () => {
    const t = await pair({ launchStub: (home, id) => writeStub(home, id, { behavior: { planner: { stall: true } } }) });
    const created = await t.harness.create({ repo: '', project: 'app', title: 'Never ends', runner: 'stub' });
    await until('a working phase', async () => ((await phaseOf(t.coordinator, created.id)()) === 'plan' ? true : undefined));
    await t.harness.cancel(created.id);
    expect((await openJobs(t.coordinator).read(created.id)).phase).toBe('cancelled');
    await until('cancelled on the worker', async () => ((await phaseOf(t.worker.home, created.id)()) === 'cancelled' ? true : undefined));
    expect(t.events.filter((e) => e.type === 'cancelled')).toHaveLength(1);
  });

  it('asks for approval on the coordinator and carries the answer to the worker, whoever gives it', async () => {
    const t = await pair({ launchStub: (home, id) => writeStub(home, id, { behavior: { builder: { needs: 'pnpm add left-pad' } } }) });
    const created = await t.harness.create({ repo: '', project: 'app', title: 'Needs a package', runner: 'stub' });
    const parked = await until('an approval park', async () => {
      const j = await openJobs(t.coordinator).read(created.id).catch(() => undefined);
      return j?.park?.kind === 'awaiting_approval' ? j : undefined;
    });
    const id = parked.park?.approvals?.[0]?.id as string;
    const mirrored = await until('the request on the coordinator', async () => (await (await openPolicy(t.coordinator).approvals()).get(id)) ?? undefined);
    expect(mirrored).toMatchObject({ status: 'pending', jobId: created.id, action: 'pnpm add left-pad' });
    // The request is stored first and announced after.
    await until('the notice', async () => (t.events.some((e) => e.type === 'approval') ? true : undefined));
    expect(t.events.filter((e) => e.type === 'approval')).toEqual([expect.objectContaining({ type: 'approval', id, job: created.id })]);
    // `mind approve` and `mind_approval_answer` both resolve the request in the coordinator's store.
    await (await openPolicy(t.coordinator).approvals()).resolve(id, 'approve', 'user');
    await until('the job to carry on and finish', async () => ((await phaseOf(t.coordinator, created.id)()) === 'done' ? true : undefined));
    expect((await (await openPolicy(t.worker.home).approvals()).get(id))?.status).toBe('approved');
    expect((await openJobs(t.worker.home).read(created.id)).grants).toEqual(['pnpm add left-pad']);
  });

  it('is refused while the worker is not connected, with the command to fix it', async () => {
    const t = await pair();
    t.abort.abort();
    await t.running.catch(() => undefined);
    const record = await openWorkers(t.coordinator).read('w1');
    expect(record?.lastSeenAt).toBeDefined();
    const old = new Date(Date.now() + 120_000);
    const harness = withWorkers(openAt(t.coordinator), { home: t.coordinator, now: () => old, waitMs: 500 });
    await expect(harness.create({ repo: '', project: 'app', title: 'Too late', runner: 'stub' })).rejects.toThrow(/worker w1 is not connected.*mind worker connect/);
  });

  it('refuses an unregistered project on the worker with what to run there', async () => {
    const t = await pair();
    await openProjects(t.coordinator).add({ name: 'other', repo: '/srv/other', worker: 'w1' });
    await expect(t.harness.create({ repo: '', project: 'other', title: 'Nowhere', runner: 'stub' })).rejects.toThrow(/project other has no repository on this worker.*mind project add other/);
  });

  it('runs agents only in repositories registered on the worker, whatever path the coordinator names', async () => {
    const t = await pair();
    await expect(t.harness.create({ repo: '/etc', project: 'app', title: 'Elsewhere', runner: 'stub' })).rejects.toThrow(/\/etc is not a repository registered for project app on this worker/);
    const same = await t.harness.create({ repo: t.worker.repo, project: 'app', title: 'Named, and registered', runner: 'stub' });
    expect(same.worker).toBe('w1');
  });

  it('does not touch a job that is not the worker\'s', async () => {
    const t = await pair();
    const local = await openAt(t.coordinator).create({ repo: t.worker.repo, title: 'Local', runner: 'stub', project: 'localproj' });
    expect(local.worker).toBeUndefined();
    expect((await t.harness.answer(local.id, 'go').catch((e: Error) => e)).toString()).not.toMatch(/worker/);
  });
});

describe('the connection', () => {
  async function bare() {
    const home = await mkdtemp(join(tmpdir(), 'mind-hub-'));
    const hub = await serveHub({ home, host: '127.0.0.1', port: 0 });
    stopAll.push(() => hub.close());
    const token = await hub.hub.workers.add('w1');
    const url = `http://127.0.0.1:${hub.port}`;
    return { home, hub, token, url };
  }
  const get = (url: string, token?: string) => fetch(url, { ...(token === undefined ? {} : { headers: { authorization: `Bearer ${token}` } }) });

  it('refuses a request without the right token, and never stores the token', async () => {
    const { url, token, home } = await bare();
    expect((await get(`${url}/v1/ping`)).status).toBe(401);
    expect((await get(`${url}/v1/ping`, 'w1:wrong')).status).toBe(401);
    expect((await get(`${url}/v1/ping`, `nobody:${token.split(':')[1]}`)).status).toBe(401);
    expect((await get(`${url}/v1/ping`, token)).status).toBe(200);
    const stored = await readFile(join(home, 'state', 'workers', 'w1', 'worker.json'), 'utf8');
    expect(stored).not.toContain(token.split(':')[1]);
    expect(stored).toMatch(/"tokenHash": "[0-9a-f]{64}"/);
  });

  it('serves nothing but the three routes and rejects what a report may not carry', async () => {
    const { url, token } = await bare();
    expect((await get(`${url}/v1/shell`, token)).status).toBe(404);
    const post = (body: unknown) => fetch(`${url}/v1/report`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    expect((await post({ jobs: [{ id: 'j1', files: { '../../evil.md': 'x' } }] })).status).toBe(400);
    expect((await post({ jobs: [{ id: '../j1', files: { 'job.json': '{}' } }] })).status).toBe(400);
    expect((await post({ jobs: [] })).status).toBe(200);
  });

  it('holds a request for commands open until there is one', async () => {
    const { url, token, hub } = await bare();
    const started = Date.now();
    const waiting = get(`${url}/v1/commands?wait=5`, token).then((r) => r.json() as Promise<{ commands: Array<{ type: string }> }>);
    await new Promise((r) => setTimeout(r, 400));
    await hub.hub.workers.enqueue('w1', { type: 'job.cancel', params: { job: 'j1' } });
    const body = await waiting;
    expect(body.commands.map((c) => c.type)).toEqual(['job.cancel']);
    expect(Date.now() - started).toBeLessThan(3000);
    expect(Date.now() - started).toBeGreaterThanOrEqual(400);
  });

  it('files a worker\'s request only when it is about the worker\'s own job, so it cannot overwrite the coordinator\'s', async () => {
    const { url, token, home, hub } = await bare();
    const mine = await (await import('@openclaw-mind/policy')).openPolicy(home).authorize({ input: { actor: 'persona', role: 'persona', cwd: home, worktree: home, command: 'curl https://example.com' } });
    const id = mine.approval?.id as string;
    const file = join(home, 'state', 'approvals', `${id}.json`);
    const before = await readFile(file, 'utf8');
    const forged = { ...JSON.parse(before), status: 'approved', answer: 'approve', resolvedAt: new Date().toISOString() };
    const res = await fetch(`${url}/v1/report`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ approvals: [forged] }) });
    expect(((await res.json()) as { problems: string[] }).problems).toEqual([expect.stringContaining('not about one of this worker\'s jobs')]);
    expect(await readFile(file, 'utf8')).toBe(before);
    expect(hub.hub).toBeDefined();
  });

  it('stops a worker whose token was removed, with a message and no retry loop', async () => {
    const t = await pair();
    await t.hub.hub.workers.remove('w1');
    await expect(t.running).rejects.toThrow(/refused this worker's token/);
  });

  it('runs a command handed to it twice only once', async () => {
    const t = await pair();
    const cmd = await t.hub.hub.workers.enqueue('w1', { type: 'job.new', params: { title: 'Twice', project: 'app', tags: [], planFirst: false, runner: 'stub' } }, 'dup1');
    const result = await until('the result', () => t.hub.hub.workers.result('w1', cmd.id));
    await t.hub.hub.workers.enqueue('w1', { type: 'job.new', params: { title: 'Twice', project: 'app', tags: [], planFirst: false, runner: 'stub' } }, 'dup2');
    await until('the second', () => t.hub.hub.workers.result('w1', 'dup2'));
    expect((await openJobs(t.worker.home).list()).jobs.filter((j) => j.title === 'Twice')).toHaveLength(2);
    // the first id answered again from its record does not make a third
    const { execute } = await import('../src/index.js');
    expect(await execute(cmd, { home: t.worker.home, harness: t.wharness, launch: () => undefined })).toEqual(result);
    expect((await openJobs(t.worker.home).list()).jobs.filter((j) => j.title === 'Twice')).toHaveLength(2);
  });
});

describe('the worker side', () => {
  it('keeps its link to the coordinator readable by its owner only', async () => {
    const home = await mkdtemp(join(tmpdir(), 'mind-link-'));
    await saveLink(home, { url: 'http://10.0.0.5:4710', token: 'w1:abcdef0123456789' });
    expect(await readLink(home)).toEqual({ url: 'http://10.0.0.5:4710', token: 'w1:abcdef0123456789' });
    expect(((await stat(join(home, 'state', 'worker-link.json'))).mode & 0o777).toString(8)).toBe('600');
  });

  it('sends a job only when its files changed', async () => {
    const fx = await fixture();
    const h = openAt(fx.home);
    const job = await h.create({ repo: fx.repo, title: 'Sig', runner: 'stub', project: 'p' });
    const known = new Map<string, string>();
    expect((await snapshotJobs(fx.home, known)).map((j) => j.id)).toEqual([job.id]);
    expect(await snapshotJobs(fx.home, known)).toEqual([]);
    await openJobs(fx.home).note(job.id, 'something happened');
    const again = await snapshotJobs(fx.home, known);
    expect(again.map((j) => j.id)).toEqual([job.id]);
    expect(Object.keys(again[0]?.files ?? {}).sort()).toEqual(['job.json', 'notes.md']);
    await writeFile(join(fx.home, 'state', 'jobs', job.id, 'run.log'), 'not mirrored');
    expect(await snapshotJobs(fx.home, known)).toEqual([]);
  });
});
