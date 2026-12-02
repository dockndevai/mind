import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createStubRunner, openHarness, openJobs, openProjects, openWorkers, readLink, saveLink, serveHub } from '@openclaw-mind/harness';
import { afterEach, describe, expect, it } from 'vitest';
import { workerLines } from '../src/commands/doctor.js';
import { runJob, type JobOptions } from '../src/commands/job.js';
import { runProject, runProjects } from '../src/commands/project.js';
import { runWorkerCommand, transportWarning, WORKER_TOKEN_ENV, workerStatus, type WorkerOptions } from '../src/commands/worker.js';
import { resolveNotifier } from '../src/notify/resolve.js';
import { rolesDir } from '../src/paths.js';
import { makeHarness } from './harness.js';

const stops: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const s of stops.splice(0).reverse()) await s();
});

const git = (cwd: string, ...args: string[]): string => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', ...args], { cwd, encoding: 'utf8' }).trim();
const tmp = async (): Promise<string> => realpath(await mkdtemp(join(tmpdir(), 'mind-worker-cli-')));
const base = (home: string, over: Partial<WorkerOptions>): WorkerOptions => ({ home, action: undefined, args: [], ...over });

async function until<T>(what: string, read: () => Promise<T | undefined>, ms = 10_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await read();
    if (v !== undefined) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 40));
  }
}

describe('mind worker add, list and remove', () => {
  it('shows the token once and keeps only its hash', async () => {
    const { deps, home } = await makeHarness();
    const out: string[] = [];
    expect(await runWorkerCommand(base(home, { action: 'add', args: ['vm1'] }), deps, (l) => out.push(l))).toBe(0);
    const token = out.find((l) => l.startsWith('  vm1:'))?.trim() as string;
    expect(token).toMatch(/^vm1:[0-9a-f]{48}$/);
    const stored = await readFile(join(home, 'state', 'workers', 'vm1', 'worker.json'), 'utf8');
    expect(stored).not.toContain(token.split(':')[1]);
    expect(await runWorkerCommand(base(home, { action: 'add', args: ['vm1'] }), deps, () => undefined).catch((e: Error) => e.message)).toMatch(/already exists/);
  });

  it('writes the token to a file only its owner can read, and does not print it', async () => {
    const { deps, home } = await makeHarness();
    const file = join(await tmp(), 'vm1.token');
    const out: string[] = [];
    await runWorkerCommand(base(home, { action: 'add', args: ['vm1'], tokenFile: file }), deps, (l) => out.push(l));
    const token = (await readFile(file, 'utf8')).trim();
    expect(((await stat(file)).mode & 0o777).toString(8)).toBe('600');
    expect(out.join('\n')).not.toContain(token);
    expect(await openWorkers(home).authenticate(token)).toMatchObject({ id: 'vm1' });
  });

  it('lists each worker with whether it is connected and the projects bound to it, and says what a removal leaves', async () => {
    const { deps, home } = await makeHarness();
    const out: string[] = [];
    await runWorkerCommand(base(home, { action: 'list' }), deps, (l) => out.push(l));
    expect(out).toEqual(['No workers. Add one with: mind worker add <id>']);
    await runWorkerCommand(base(home, { action: 'add', args: ['vm1'] }), deps, () => undefined);
    await openProjects(home).add({ name: 'app', repo: '/srv/app', worker: 'vm1' });
    out.length = 0;
    await runWorkerCommand(base(home, { action: 'list' }), deps, (l) => out.push(l));
    expect(out).toEqual(['vm1  never connected  projects: app']);
    out.length = 0;
    expect(await runWorkerCommand(base(home, { action: 'remove', args: ['vm1'] }), deps, (l) => out.push(l))).toBe(0);
    expect(out.join('\n')).toContain('Projects still bound to it: app');
    expect(await runWorkerCommand(base(home, { action: 'remove', args: ['vm1'] }), deps, () => undefined)).toBe(1);
  });
});

describe('mind worker serve', () => {
  it('refuses every interface unless asked, and a half pair of TLS files', async () => {
    const { deps, home } = await makeHarness();
    const out: string[] = [];
    expect(await runWorkerCommand(base(home, { action: 'serve', bind: '0.0.0.0' }), deps, (l) => out.push(l))).toBe(2);
    expect(out[0]).toContain('Refusing to listen on 0.0.0.0');
    expect(await runWorkerCommand(base(home, { action: 'serve', tlsCert: '/x' }), deps, () => undefined)).toBe(2);
  });

  it('listens on loopback by default and stops when told', async () => {
    const { deps, home } = await makeHarness();
    const out: string[] = [];
    const stop = new AbortController();
    const done = runWorkerCommand(base(home, { action: 'serve', port: '0', signal: stop.signal }), deps, (l) => out.push(l));
    await until('the listening line', async () => out.find((l) => l.startsWith('Listening')));
    expect(out.find((l) => l.startsWith('Listening'))).toMatch(/^Listening for workers on http:\/\/127\.0\.0\.1:\d+$/);
    expect(out.join('\n')).toContain('Not messaging you');
    stop.abort();
    expect(await done).toBe(0);
  });
});

describe('who speaks for a worker\'s jobs', () => {
  it('is the coordinator: a home that is a worker sends no notice of its own, even with a notifier configured', async () => {
    const { deps, home } = await makeHarness();
    const env = { MIND_NOTIFY_FILE: join(await tmp(), 'notices.jsonl') };
    expect(await resolveNotifier(home, { ...deps, env })).toBeDefined();
    await saveLink(home, { url: 'http://127.0.0.1:1', token: 'vm1:0123456789abcdef' });
    expect(await resolveNotifier(home, { ...deps, env })).toBeUndefined();
  });
});

describe('transport warnings', () => {
  it('accepts https and private or loopback addresses, and warns about plain HTTP to a public one', () => {
    for (const ok of ['https://hub.example.com', 'http://127.0.0.1:4710', 'http://localhost:4710', 'http://192.168.64.1:4710', 'http://10.1.2.3:1', 'http://172.20.0.5:1', 'http://100.101.2.3:1', 'http://mac.local:4710', 'http://[fd00::1]:4710']) {
      expect(transportWarning(ok), ok).toBeUndefined();
    }
    for (const bad of ['http://203.0.113.9:4710', 'http://hub.example.com', 'http://172.32.0.1:1']) expect(transportWarning(bad), bad).toMatch(/plain HTTP to a public address/);
    expect(transportWarning('not a url')).toMatch(/not a URL/);
  });
});

describe('mind worker connect and status', () => {
  async function coordinator() {
    const home = join(await tmp(), 'coordinator');
    const hub = await serveHub({ home, host: '127.0.0.1', port: 0 });
    stops.push(() => hub.close());
    const token = await hub.hub.workers.add('vm1');
    return { home, hub, token, url: `http://127.0.0.1:${hub.port}` };
  }
  const workerSide = async (token: string) => {
    const h = await makeHarness();
    const tokenFile = join(await tmp(), 'token');
    await writeFile(tokenFile, `${token}\n`, { mode: 0o600 });
    return { ...h, tokenFile };
  };
  const runner = (home: string) => ({ harness: () => openHarness({ home, rolesDir, runners: { stub: createStubRunner(), claude: createStubRunner() } }), launch: () => undefined });

  it('says what to run when the worker does not know its coordinator', async () => {
    const { deps, home } = await makeHarness();
    const out: string[] = [];
    expect(await runWorkerCommand(base(home, { action: 'connect' }), deps, (l) => out.push(l), runner(home))).toBe(2);
    expect(out[0]).toContain('mind worker connect --url <address> --token-file <file>');
  });

  it('saves the link readable by its owner only, connects out, and is seen by the coordinator', async () => {
    const c = await coordinator();
    const w = await workerSide(c.token);
    const stop = new AbortController();
    const out: string[] = [];
    const done = runWorkerCommand(base(w.home, { action: 'connect', url: c.url, tokenFile: w.tokenFile, signal: stop.signal }), w.deps, (l) => out.push(l), runner(w.home));
    const seen = await until('the coordinator to see the worker', async () => ((await c.hub.hub.workers.read('vm1'))?.info === undefined ? undefined : (await c.hub.hub.workers.read('vm1'))));
    expect(seen.info?.platform).toBe(process.platform);
    expect(await readLink(w.home)).toEqual({ url: c.url, token: c.token });
    expect(((await stat(join(w.home, 'state', 'worker-link.json'))).mode & 0o777).toString(8)).toBe('600');
    expect(out.join('\n')).not.toContain(c.token);
    // later runs need no flags
    stop.abort();
    expect(await done).toBe(0);
    const again = new AbortController();
    const second = runWorkerCommand(base(w.home, { action: 'connect', signal: again.signal }), w.deps, () => undefined, runner(w.home));
    await until('the second connection', async () => (Date.now() - Date.parse((await c.hub.hub.workers.read('vm1'))?.lastSeenAt ?? '') < 2000 ? true : undefined));
    again.abort();
    expect(await second).toBe(0);
  });

  it('reads the token from the environment, never from an argument', async () => {
    const c = await coordinator();
    const w = await workerSide(c.token);
    w.deps.env = { [WORKER_TOKEN_ENV]: c.token };
    const stop = new AbortController();
    const done = runWorkerCommand(base(w.home, { action: 'connect', url: c.url, signal: stop.signal }), w.deps, () => undefined, runner(w.home));
    await until('a connection', () => c.hub.hub.workers.read('vm1').then((r) => r?.info));
    stop.abort();
    expect(await done).toBe(0);
  });

  it('stops with an exit code and the fix when the coordinator refuses the token', async () => {
    const c = await coordinator();
    const w = await workerSide(`vm1:${'0'.repeat(48)}`);
    const out: string[] = [];
    expect(await runWorkerCommand(base(w.home, { action: 'connect', url: c.url, tokenFile: w.tokenFile }), w.deps, (l) => out.push(l), runner(w.home))).toBe(1);
    expect(out.join('\n')).toContain('refused this worker\'s token');
  });

  it('status checks the machine, the address and the token, and names the fix for each failure', async () => {
    const c = await coordinator();
    const w = await workerSide(c.token);
    w.deps.claudeCode = async () => ({ kind: 'logged-in' });
    const out: string[] = [];
    expect(await workerStatus(base(w.home, {}), w.deps, (l) => out.push(l))).toBe(1);
    expect(out.join('\n')).toContain('FAIL  This worker has no coordinator address and token yet');
    await runWorkerCommand(base(w.home, { action: 'connect', url: c.url, tokenFile: w.tokenFile, signal: AbortSignal.abort() }), w.deps, () => undefined, runner(w.home));
    out.length = 0;
    expect(await workerStatus(base(w.home, {}), w.deps, (l) => out.push(l))).toBe(0);
    expect(out).toEqual(expect.arrayContaining([expect.stringMatching(/^ok {4}Platform /), 'ok    Claude Code is installed and logged in', `ok    Coordinator address ${c.url}`, 'ok    The coordinator answers and accepts this worker\'s token']));
    await c.hub.hub.workers.remove('vm1');
    out.length = 0;
    expect(await workerStatus(base(w.home, {}), w.deps, (l) => out.push(l))).toBe(1);
    expect(out.join('\n')).toContain('FAIL  The coordinator refused this worker\'s token');
    w.deps.claudeCode = async () => ({ kind: 'logged-out' });
    out.length = 0;
    await workerStatus(base(w.home, {}), w.deps, (l) => out.push(l));
    expect(out.join('\n')).toContain('Claude Code is not logged in');
    await c.hub.close();
    out.length = 0;
    await workerStatus(base(w.home, {}), w.deps, (l) => out.push(l));
    expect(out.join('\n')).toMatch(/FAIL {2}Cannot reach the coordinator/);
  });

  it('status on Linux asks for the sandbox', async () => {
    const w = await workerSide('vm1:x'.padEnd(20, 'x'));
    w.deps.platform = 'linux';
    w.deps.claudeCode = async () => ({ kind: 'not-installed' });
    w.deps.sandbox = async () => ({ kind: 'missing', tools: ['bwrap'] });
    const out: string[] = [];
    expect(await workerStatus(base(w.home, {}), w.deps, (l) => out.push(l))).toBe(1);
    expect(out.join('\n')).toMatch(/Sandbox: Claude Code's Linux sandbox needs bwrap/);
    expect(out.join('\n')).toContain('Claude Code is not installed');
  });
});

describe('projects bound to a worker', () => {
  it('registers without a local repository and says where the job runs', async () => {
    const { home } = await makeHarness();
    const out: string[] = [];
    expect(await runProject({ home, action: 'add', args: ['app'], repo: '/srv/app', maxActive: undefined, policy: undefined, worker: 'vm1' }, (l) => out.push(l))).toBe(0);
    expect(out).toEqual(['Created project app.', 'Its jobs run on worker vm1, in /srv/app on that machine. Register the repository there too: mind project add app --repo <path>.']);
    out.length = 0;
    await runProjects({ home }, (l) => out.push(l));
    expect(out).toEqual(['app  0/1 running, 0 queued, 0 waiting for you', '    runs on worker vm1', '    repo /srv/app (on vm1)']);
    await expect(runProject({ home, action: 'add', args: ['app'], repo: '/local', maxActive: undefined, policy: undefined }, () => undefined)).rejects.toThrow(/bound to worker vm1/);
    await expect(runProject({ home, action: 'add', args: ['rel'], repo: 'relative/path', maxActive: undefined, policy: undefined, worker: 'vm1' }, () => undefined)).rejects.toThrow(/must be absolute/);
  });

  it('shows a mirrored job with its worker in mind job status, and refuses to run it here', async () => {
    const { home } = await makeHarness();
    const root = await tmp();
    const repo = join(root, 'repo');
    await mkdir(repo);
    git(repo, 'init', '-q', '-b', 'main');
    await writeFile(join(repo, 'a'), 'a');
    git(repo, 'add', '.');
    git(repo, 'commit', '-q', '-m', 'i');
    const local = openHarness({ home, rolesDir, runners: { stub: createStubRunner(), claude: createStubRunner() } });
    const job = await local.create({ repo, title: 'Mirror me', runner: 'stub', project: 'app' });
    const file = join(home, 'state', 'jobs', job.id, 'job.json');
    await writeFile(file, JSON.stringify({ ...JSON.parse(await readFile(file, 'utf8')), worker: 'vm1' }));
    const out: string[] = [];
    const opts: JobOptions = { home, action: 'status', args: [], repo: undefined, title: undefined, type: undefined, project: undefined, tags: undefined, planFirst: false, runner: undefined, issue: undefined, base: undefined, olderThan: undefined, apply: false };
    const { withWorkers } = await import('@openclaw-mind/harness');
    await runJob(opts, (l) => out.push(l), (h) => withWorkers(openHarness({ home: h, rolesDir, runners: { stub: createStubRunner(), claude: createStubRunner() } }), { home: h }));
    expect(out[0]).toContain('app@vm1');
    out.length = 0;
    await runJob({ ...opts, args: [job.id] }, (l) => out.push(l), (h) => withWorkers(openHarness({ home: h, rolesDir, runners: { stub: createStubRunner(), claude: createStubRunner() } }), { home: h }));
    expect(out.join('\n')).toContain(', on worker vm1');
    expect(out.join('\n')).toContain('a read-only copy');
    await expect(runJob({ ...opts, action: 'run', args: [job.id] }, () => undefined, (h) => withWorkers(openHarness({ home: h, rolesDir, runners: { stub: createStubRunner(), claude: createStubRunner() } }), { home: h }))).rejects.toThrow(/runs on worker vm1/);
    expect((await openJobs(home).read(job.id)).worker).toBe('vm1');
  });
});

describe('doctor on a coordinator', () => {
  it('reports a connected worker, warns about a missing one, and fails a project bound to a worker that is not registered', async () => {
    const { home } = await makeHarness();
    const workers = openWorkers(home);
    await workers.add('vm1');
    await workers.add('vm2');
    await openProjects(home).add({ name: 'a', repo: '/srv/a', worker: 'vm1' });
    await openProjects(home).add({ name: 'b', repo: '/srv/b', worker: 'ghost' });
    await workers.seen((await workers.read('vm1'))!, { platform: 'linux', node: 'v24.0.0', mindVersion: '0.1.0' });
    const lines = await workerLines(home);
    expect(lines).toEqual([
      'ok    Worker vm1 is connected (linux, MIND 0.1.0)',
      'warn  Worker vm2 is not connected: it has never connected.',
      '      Jobs for its projects cannot start. Fix: run `mind worker serve` here and `mind worker connect` on vm2.',
      'FAIL  Project b is bound to worker ghost, which is not registered here.',
      '      Fix: mind worker add ghost, or bind the project to another worker.',
    ]);
  });
});
