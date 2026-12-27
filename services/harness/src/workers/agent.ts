import { isActive, jobSchema, MAX_MIRRORED_FILE_BYTES, MIRRORED_FILE, workerCommandSchema, workerResultSchema, type WorkerCommand, type WorkerReport, type WorkerResult } from '@openclaw-mind/contracts';
import { readJsonFile, stateDir, writeJsonAtomic } from '@openclaw-mind/memory';
import { openPolicy } from '@openclaw-mind/policy';
import { chmod, mkdir, open, readdir, realpath, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { openAlerts } from '../alerts.js';
import { paths } from '../files.js';
import type { Harness } from '../harness.js';
import { openProjects } from '../projects.js';
import { openWatcher } from '../watcher.js';
import { MAX_WAIT_SECONDS } from './hub.js';

/** Where a worker keeps the address of its coordinator and its token. Under MIND home's state, readable by its owner only, and never in `mind.config.json`. */
export const linkFile = (home: string): string => join(home, 'state', 'worker-link.json');
export const linkSchema = z.object({ url: z.url(), token: z.string().min(8) });
export type WorkerLink = z.infer<typeof linkSchema>;

export async function saveLink(home: string, link: WorkerLink): Promise<void> {
  linkSchema.parse(link);
  await mkdir(join(home, 'state'), { recursive: true, mode: 0o700 });
  await writeJsonAtomic(linkFile(home), link);
  await chmod(linkFile(home), 0o600);
}
export const readLink = (home: string): Promise<WorkerLink | null> => readJsonFile(linkFile(home), linkSchema.nullable(), null);

/** Where a worker remembers what it already did, so a command handed to it twice runs once. */
const doneDir = (home: string): string => join(stateDir(home), 'worker', 'done');

export interface Executor {
  home: string;
  harness: Harness;
  /** Starts `mind job run <id>` detached, as the Gateway's extension does for a job started from chat. */
  launch: (jobId: string) => void | Promise<void>;
}

const working = (phase: Parameters<typeof isActive>[0]): boolean => isActive(phase) && phase !== 'intake';

async function carryOut(cmd: WorkerCommand, ex: Executor): Promise<Omit<WorkerResult, 'id' | 'at'>> {
  const { home, harness } = ex;
  const start = async (id: string): Promise<boolean> => {
    const job = await harness.jobs.read(id);
    if (!working(job.phase) || (await harness.runnerOf(id)) !== undefined) return false;
    await ex.launch(id);
    return true;
  };
  switch (cmd.type) {
    case 'job.new': {
      const p = cmd.params;
      // The worker decides which repositories agents may work in: only the ones registered here, for the project named.
      const entry = await openProjects(home).read(p.project);
      if (entry === undefined || entry.repos.length === 0) return { ok: false, message: `project ${p.project} has no repository on this worker. Register it here: mind project add ${p.project} --repo <path> --home ${home}` };
      const real = async (path: string): Promise<string> => realpath(path).catch(() => path);
      const registered = await Promise.all(entry.repos.map(real));
      if (p.repo !== undefined && !registered.includes(await real(p.repo))) return { ok: false, message: `${p.repo} is not a repository registered for project ${p.project} on this worker. Register it here first: mind project add ${p.project} --repo ${p.repo}` };
      const repo = p.repo ?? (entry.repos[0] as string);
      const job = await harness.create({
        repo,
        title: p.title,
        project: p.project,
        tags: p.tags,
        planFirst: p.planFirst,
        ...(p.type === undefined ? {} : { type: p.type }),
        ...(p.runner === undefined ? {} : { runner: p.runner }),
        ...(p.issue === undefined ? {} : { issue: p.issue }),
        ...(p.orchestrator === undefined ? {} : { orchestrator: p.orchestrator }),
        ...(p.baseRef === undefined ? {} : { baseRef: p.baseRef }),
        ...(p.brief === undefined ? {} : { brief: p.brief }),
        // A remote job keeps its agents in worktrees on this machine: the coordinator cannot be asked about this checkout.
        workMode: 'worktree',
      });
      const started = await start(job.id);
      return { ok: true, job: job.id, message: started ? `Started job ${job.id} on this worker.` : `Created job ${job.id}. It is ${job.phase} and starts when the project has a free slot.` };
    }
    case 'job.answer': {
      const job = await harness.answer(cmd.params.job, cmd.params.text, cmd.params.budgetUsd === undefined ? {} : { budgetUsd: cmd.params.budgetUsd });
      const started = await start(job.id);
      return { ok: true, job: job.id, message: started ? `Answer recorded. Job ${job.id} is running again in ${job.phase}.` : `Answer recorded. Job ${job.id} is ${job.phase}.` };
    }
    case 'job.cancel': {
      const job = await harness.cancel(cmd.params.job);
      return { ok: true, job: job.id, message: `Job ${job.id} is ${job.phase}.` };
    }
    case 'approval.answer': {
      const approvals = await openPolicy(home).approvals();
      const found = await approvals.get(cmd.params.approval);
      if (found === undefined) return { ok: false, message: `this worker has no request ${cmd.params.approval}` };
      if (found.status !== 'pending') return { ok: true, message: `Request ${found.id} was already ${found.status}.` };
      const done = await approvals.resolve(found.id, cmd.params.answer, 'user via coordinator');
      const resumed: string[] = [];
      for (const id of await harness.resumeApproved()) if (await start(id)) resumed.push(id);
      return { ok: true, message: `Request ${done.id} is ${done.status}.${resumed.length === 0 ? '' : ` Job ${resumed.join(', ')} is running again.`}` };
    }
  }
}

/** Does what a command says, once. A command already done is answered again from the record, not run again. */
export async function execute(raw: unknown, ex: Executor, now: () => Date = () => new Date()): Promise<WorkerResult | undefined> {
  const parsed = workerCommandSchema.safeParse(raw);
  const id = parsed.success ? parsed.data.id : z.object({ id: z.string() }).safeParse(raw).data?.id;
  if (id === undefined || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(id)) return undefined;
  const file = join(doneDir(ex.home), `${id}.json`);
  const before = await readJsonFile(file, workerResultSchema.nullable(), null).catch(() => null);
  if (before !== null) return before;
  let outcome: Omit<WorkerResult, 'id' | 'at'>;
  if (!parsed.success) outcome = { ok: false, message: `this worker does not understand the command: ${parsed.error.issues[0]?.message ?? 'invalid'}` };
  else {
    try {
      outcome = await carryOut(parsed.data, ex);
    } catch (e) {
      outcome = { ok: false, message: e instanceof Error ? e.message.slice(0, 1000) : String(e) };
    }
  }
  const result: WorkerResult = { id, at: now().toISOString(), ...outcome };
  await writeJsonAtomic(file, result);
  return result;
}

/** What changed in the job directories since `known`. Reads a job's files only when their sizes or times moved. */
export async function snapshotJobs(home: string, known: Map<string, string>): Promise<WorkerReport['jobs']> {
  const p = paths(home);
  const out: WorkerReport['jobs'] = [];
  for (const id of await readdir(p.jobs).catch(() => [] as string[])) {
    const dir = p.jobDir(id);
    const names = (await readdir(dir, { withFileTypes: true }).catch(() => [])).filter((e) => e.isFile() && MIRRORED_FILE.test(e.name)).map((e) => e.name).sort();
    const stats = await Promise.all(names.map((n) => stat(join(dir, n)).then((s) => `${n}:${s.size}:${Math.floor(s.mtimeMs)}`, () => n)));
    const signature = stats.join('|');
    if (names.includes('job.json') === false || known.get(id) === signature) continue;
    const files: Record<string, string> = {};
    for (const n of names) {
      const handle = await open(join(dir, n), 'r').catch(() => undefined);
      if (handle === undefined) continue;
      try {
        const buf = Buffer.alloc(MAX_MIRRORED_FILE_BYTES);
        const { bytesRead } = await handle.read(buf, 0, buf.length, 0);
        files[n] = buf.subarray(0, bytesRead).toString('utf8');
      } finally {
        await handle.close();
      }
    }
    // A job.json that does not parse (caught half-written, or hand-edited) is left for the next pass.
    try {
      if (!jobSchema.safeParse(JSON.parse(files['job.json'] ?? '')).success) continue;
    } catch {
      continue;
    }
    known.set(id, signature);
    out.push({ id, files });
  }
  return out;
}

export interface WorkerLoop {
  home: string;
  link: WorkerLink;
  harness: Harness;
  launch: (jobId: string) => void | Promise<void>;
  signal: AbortSignal;
  print: (line: string) => void;
  info: NonNullable<WorkerReport['info']>;
  fetchImpl?: typeof fetch;
  now?: () => Date;
  /** How often the job directories are looked at. */
  reportEveryMs?: number;
  /** How often the worker's own watcher sweeps (stalls, dead agents, queued jobs). */
  sweepEveryMs?: number;
}

/** The token was refused: the worker was removed, or its token replaced. Retrying cannot help. */
export class Unauthorized extends Error {}

/**
 * `mind worker connect`: the machine's only link to its coordinator, and always an outbound one. It reports the
 * state of its jobs, long-polls for commands, carries them out with the same harness `mind job` uses, and runs the
 * watcher's sweep for the jobs it holds. Returns when `signal` aborts, or throws `Unauthorized`.
 */
export async function runWorker(loop: WorkerLoop): Promise<void> {
  const { home, link, harness, print } = loop;
  // One failing task stops the others, and so does the caller's signal.
  const stop = new AbortController();
  const signal = stop.signal;
  if (loop.signal.aborted) stop.abort();
  else loop.signal.addEventListener('abort', () => stop.abort(), { once: true });
  const doFetch = loop.fetchImpl ?? fetch;
  const base = link.url.replace(/\/+$/, '');
  const headers = { authorization: `Bearer ${link.token}`, 'content-type': 'application/json' };
  const known = new Map<string, string>();
  const lastApprovals = new Map<string, string>();
  let lastAlerts = '';
  let first = true;

  const call = async (path: string, init: RequestInit = {}, timeoutMs = 15_000): Promise<unknown> => {
    const res = await doFetch(`${base}${path}`, { ...init, headers, signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) });
    if (res.status === 401) throw new Unauthorized('the coordinator refused this worker\'s token. It was removed or replaced: run `mind worker add` again there and `mind worker connect --token-file ...` here.');
    if (!res.ok) throw new Error(`the coordinator answered ${res.status}`);
    return res.json();
  };

  /** Sends what changed, with the results of commands finished so far. */
  async function flush(results: WorkerResult[]): Promise<void> {
    const jobs = await snapshotJobs(home, known);
    const approvals = (await (await openPolicy(home).approvals()).list()).filter((a) => lastApprovals.get(a.id) !== JSON.stringify(a));
    const alerts = (await openAlerts(home).active()).filter((a) => a.job !== undefined).map((a) => ({ subject: a.subject, kind: a.kind, message: a.message, ...(a.job === undefined ? {} : { job: a.job }) }));
    const alertsKey = JSON.stringify(alerts);
    if (!first && jobs.length === 0 && approvals.length === 0 && results.length === 0 && alertsKey === lastAlerts) return;
    const chunks = Math.max(1, Math.ceil(jobs.length / 50));
    for (let i = 0; i < chunks; i++) {
      const last = i === chunks - 1;
      const body = { ...(first ? { info: loop.info } : {}), jobs: jobs.slice(i * 50, i * 50 + 50), approvals: last ? approvals : [], ...(last && alertsKey !== lastAlerts ? { alerts } : {}), results: last ? results : [] };
      const reply = (await call('/v1/report', { method: 'POST', body: JSON.stringify(body) }, 30_000)) as { problems?: string[] };
      for (const p of reply.problems ?? []) print(`coordinator: ${p}`);
    }
    for (const a of approvals) lastApprovals.set(a.id, JSON.stringify(a));
    lastAlerts = alertsKey;
    first = false;
  }

  const sleep = (ms: number): Promise<void> => new Promise((resolve) => (signal.aborted ? resolve() : (setTimeout(resolve, ms), signal.addEventListener('abort', () => resolve(), { once: true }))));
  /** Runs `step` until the signal aborts, backing off after a failure. A refused token ends everything. */
  async function forever(name: string, every: number, step: () => Promise<void>): Promise<void> {
    let backoff = 0;
    let down = false;
    while (!signal.aborted) {
      try {
        await step();
        if (down) print(`${name}: the coordinator is reachable again`);
        down = false;
        backoff = 0;
        await sleep(every);
      } catch (e) {
        if (e instanceof Unauthorized) throw e;
        if (signal.aborted) return;
        if (!down) print(`${name}: ${e instanceof Error ? e.message : String(e)}. Trying again.`);
        down = true;
        backoff = Math.min(30_000, Math.max(1000, backoff * 2));
        await sleep(backoff);
      }
    }
  }

  const failures: unknown[] = [];
  const guard = (p: Promise<void>): Promise<void> => p.catch((e: unknown) => (failures.push(e), stop.abort()));

  const watcher = openWatcher({ home, harness, launch: loop.launch, ...(loop.now === undefined ? {} : { now: loop.now }) });
  await Promise.all([
    guard(forever('report', loop.reportEveryMs ?? 2000, () => flush([]))),
    guard(
      forever('commands', 0, async () => {
        const reply = (await call(`/v1/commands?wait=${MAX_WAIT_SECONDS}`, {}, (MAX_WAIT_SECONDS + 10) * 1000)) as { commands?: unknown[] };
        const results: WorkerResult[] = [];
        for (const c of reply.commands ?? []) {
          const r = await execute(c, { home, harness, launch: loop.launch }, loop.now);
          if (r !== undefined) results.push(r);
        }
        if (results.length > 0) await flush(results);
      }),
    ),
    guard(forever('sweep', loop.sweepEveryMs ?? 30_000, async () => void (await watcher.sweep()))),
  ]);
  const refused = failures.find((f) => f instanceof Unauthorized);
  if (refused !== undefined) throw refused;
}
