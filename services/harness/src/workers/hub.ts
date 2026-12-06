import { approvalSchema, jobSchema, POLICY_FILES, workerReportSchema, type Approval, type Job, type WorkerRecord, type WorkerReport } from '@openclaw-mind/contracts';
import { readJsonFile, stateDir, writeJsonAtomic } from '@openclaw-mind/memory';
import { createServer as createHttpServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { openAlerts } from '../alerts.js';
import { transitionEvents, type EventSink } from '../events.js';
import { paths } from '../files.js';
import { openJobs } from '../store.js';
import { openWorkers } from './store.js';

const MAX_BODY_BYTES = 8 * 1024 * 1024;
/** How long a request for commands is held open when there are none. Short enough for any proxy to leave it alone. */
export const MAX_WAIT_SECONDS = 25;

export interface HubOptions {
  home: string;
  now?: () => Date;
  /** Told when a mirrored job parks for the user or ends, the moment its worker says so. */
  onEvent?: EventSink;
}

/**
 * The coordinator's end of the worker connection (ADR-0019). `accept` files what a worker reported: its jobs as
 * read-only copies in `state/jobs/` (marked with `worker`), its approval requests in `state/approvals/`, its open
 * alerts, and the results of commands. Answers given here to a request that waits on a worker are queued for it.
 */
export function openHub(opts: HubOptions) {
  const { home } = opts;
  const now = opts.now ?? ((): Date => new Date());
  const workers = openWorkers(home, now);
  const jobs = openJobs(home, now);
  const alerts = openAlerts(home, now);
  const approvalDir = join(stateDir(home), POLICY_FILES.approvalsDir);
  const readApproval = (id: string): Promise<Approval | null> => readJsonFile(join(approvalDir, `${id}.json`), approvalSchema.nullable(), null).catch(() => null);

  /**
   * Files the worker's approval requests. Only requests about the worker's own jobs are taken: a worker cannot
   * write over a request that belongs to the coordinator, or to another worker, by reusing its id.
   */
  async function mirrorApprovals(worker: WorkerRecord, reported: readonly Approval[]): Promise<string[]> {
    if (reported.length === 0) return [];
    await mkdir(approvalDir, { recursive: true });
    const mirror = await workers.mirror(worker.id);
    const problems: string[] = [];
    for (const a of reported) {
      const job = a.jobId === undefined ? undefined : await jobs.read(a.jobId).catch(() => undefined);
      if (job?.worker !== worker.id) {
        problems.push(`request ${a.id} is not about one of this worker's jobs, so it was not filed`);
        continue;
      }
      const local = await readApproval(a.id);
      // An answer given here that the worker has not heard yet wins over a request it still shows as waiting.
      const keepLocal = local !== null && local.status !== 'pending' && a.status === 'pending';
      if (!keepLocal) await writeJsonAtomic(join(approvalDir, `${a.id}.json`), a);
      mirror.approvals[a.id] = a.status;
    }
    await workers.setMirror(worker.id, mirror);
    return problems;
  }

  /** Writes a job's files as the coordinator's read-only copy. Returns what it could not file, and the move to announce once the job's requests are filed too. */
  async function mirrorJob(worker: WorkerRecord, entry: WorkerReport['jobs'][number]): Promise<{ problems: string[]; moved?: { before: Job; after: Job } }> {
    const raw = entry.files['job.json'];
    let after: Job | undefined;
    if (raw !== undefined) {
      const parsed = jobSchema.safeParse(JSON.parse(raw));
      if (!parsed.success) return { problems: [`job ${entry.id}: job.json does not parse`] };
      if (parsed.data.id !== entry.id) return { problems: [`job ${entry.id}: job.json names another job`] };
      after = { ...parsed.data, worker: worker.id };
    }
    const before = await jobs.read(entry.id).catch(() => undefined);
    if (before !== undefined && before.worker !== worker.id) return { problems: [`job ${entry.id} already exists here and is not this worker's, so its copy was not written`] };
    if (before === undefined && after === undefined) return { problems: [] };
    // The worker's report and command loops each send snapshots, so an older one can land after a newer one. Filing it
    // would move the copy back, and the next report would move it forward again and tell the user twice.
    if (before !== undefined && after !== undefined && (after.history.length < before.history.length || after.updatedAt < before.updatedAt)) return { problems: [] };
    const dir = paths(home).jobDir(entry.id);
    await mkdir(dir, { recursive: true });
    for (const [name, text] of Object.entries(entry.files)) if (name !== 'job.json') await writeFile(join(dir, name), text);
    if (after !== undefined) await writeJsonAtomic(join(dir, 'job.json'), after);
    return { problems: [], ...(before !== undefined && after !== undefined ? { moved: { before, after } } : {}) };
  }

  async function mirrorAlerts(worker: WorkerRecord, reported: NonNullable<WorkerReport['alerts']>): Promise<void> {
    const mine = new Set((await jobs.list()).jobs.filter((j) => j.worker === worker.id).map((j) => j.id));
    const want = new Set(reported.filter((a) => a.job !== undefined && mine.has(a.job)).map((a) => `${a.subject}\u0000${a.kind}`));
    for (const a of await alerts.active()) if (a.job !== undefined && mine.has(a.job) && !want.has(`${a.subject}\u0000${a.kind}`)) await alerts.clear(a.subject, [a.kind]);
    for (const a of reported) if (a.job !== undefined && mine.has(a.job)) await alerts.raise({ subject: a.subject, kind: a.kind, message: a.message, job: a.job });
  }

  /** Queues, for each request a worker still shows as waiting, the answer someone gave here. */
  async function forwardAnswers(workerId: string): Promise<void> {
    const mirror = await workers.mirror(workerId);
    let changed = false;
    for (const [id, status] of Object.entries(mirror.approvals)) {
      if (status !== 'pending') continue;
      const local = await readApproval(id);
      if (local === null || (local.status !== 'approved' && local.status !== 'denied') || local.answer === undefined) continue;
      await workers.enqueue(workerId, { type: 'approval.answer', params: { approval: id, answer: local.answer } }, `ap-${id}`);
      mirror.approvals[id] = local.status;
      changed = true;
    }
    if (changed) await workers.setMirror(workerId, mirror);
  }

  /** Each worker's reports are filed one at a time: two at once would both read a job's old phase and both tell the user of the move. */
  const filing = new Map<string, Promise<unknown>>();

  async function fileReport(worker: WorkerRecord, report: WorkerReport): Promise<string[]> {
    await workers.seen(worker, report.info);
    const problems: string[] = [];
    const moves: Array<{ before: Job; after: Job }> = [];
    for (const entry of report.jobs) {
      const filed = await mirrorJob(worker, entry).catch((e: unknown) => ({ problems: [`job ${entry.id}: ${e instanceof Error ? e.message : String(e)}`] }) as Awaited<ReturnType<typeof mirrorJob>>);
      problems.push(...filed.problems);
      if (filed.moved !== undefined) moves.push(filed.moved);
    }
    problems.push(...(await mirrorApprovals(worker, report.approvals)));
    // Told after the files and the requests are in place: what a notice says can depend on both.
    if (opts.onEvent !== undefined) {
      for (const { before, after } of moves) {
        try {
          for (const e of await transitionEvents(home, before, after)) await opts.onEvent(e);
        } catch (e) {
          problems.push(`could not tell the user about job ${after.id}: ${e instanceof Error ? e.message : String(e)}`);
        }
      }
    }
    if (report.alerts !== undefined) await mirrorAlerts(worker, report.alerts);
    for (const r of report.results) await workers.record(worker.id, r);
    await forwardAnswers(worker.id);
    return problems;
  }

  return {
    workers,
    forwardAnswers,
    /** Files one report. Returns what it could not file, one line each. */
    accept(worker: WorkerRecord, report: WorkerReport): Promise<string[]> {
      const filed = (filing.get(worker.id) ?? Promise.resolve()).catch(() => undefined).then(() => fileReport(worker, report));
      filing.set(worker.id, filed);
      return filed;
    },
  };
}
export type Hub = ReturnType<typeof openHub>;

export interface ServeOptions extends HubOptions {
  host: string;
  /** 0 picks a free port. */
  port: number;
  /** Serve HTTPS. Without it the connection is plain HTTP, which is only for loopback, a private network or a tunnel. */
  tls?: { cert: string; key: string };
}

const send = (res: ServerResponse, status: number, body: unknown): void => {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
};

async function readBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > MAX_BODY_BYTES) throw new Error('the report is larger than 8 MB');
    chunks.push(c as Buffer);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
}

/**
 * The HTTP surface a worker talks to: `GET /v1/ping`, `GET /v1/commands?wait=<seconds>` (held open until there is
 * something to do) and `POST /v1/report`. Every request carries `Authorization: Bearer <token>`. Nothing else is served,
 * and nothing in it runs a command: the worker is only told which of a few verbs to carry out.
 */
export async function serveHub(opts: ServeOptions): Promise<{ port: number; hub: Hub; close: () => Promise<void> }> {
  const hub = openHub(opts);
  const sleeping = new Set<() => void>();
  const wake = (): void => sleeping.forEach((f) => f());
  const pause = (ms: number): Promise<void> =>
    new Promise((resolve) => {
      const done = (): void => (clearTimeout(t), sleeping.delete(done), resolve());
      const t = setTimeout(done, ms);
      sleeping.add(done);
    });
  let closing = false;

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://hub');
    const header = req.headers.authorization;
    const worker = await hub.workers.authenticate(header?.startsWith('Bearer ') ? header.slice(7).trim() : undefined);
    if (worker === undefined) return send(res, 401, { error: 'unauthorized' });
    if (req.method === 'GET' && url.pathname === '/v1/ping') {
      await hub.workers.seen(worker);
      return send(res, 200, { ok: true, worker: worker.id });
    }
    if (req.method === 'GET' && url.pathname === '/v1/commands') {
      await hub.workers.seen(worker);
      const wait = Math.min(MAX_WAIT_SECONDS, Math.max(0, Number(url.searchParams.get('wait') ?? 0) || 0));
      const until = Date.now() + wait * 1000;
      let gone = false;
      res.on('close', () => ((gone = true), wake()));
      for (;;) {
        // A worker removed while it waits learns so now, not after the wait.
        if ((await hub.workers.read(worker.id)) === undefined) return send(res, 401, { error: 'unauthorized' });
        await hub.forwardAnswers(worker.id);
        const commands = await hub.workers.pending(worker.id);
        if (commands.length > 0 || Date.now() >= until || gone || closing) return gone ? undefined : send(res, 200, { commands });
        await pause(300);
      }
    }
    if (req.method === 'POST' && url.pathname === '/v1/report') {
      const parsed = workerReportSchema.safeParse(await readBody(req));
      if (!parsed.success) return send(res, 400, { error: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).slice(0, 5).join('; ') });
      return send(res, 200, { ok: true, problems: await hub.accept(worker, parsed.data) });
    }
    return send(res, 404, { error: 'not found' });
  }

  const listener = (req: IncomingMessage, res: ServerResponse): void => {
    handle(req, res).catch((e: unknown) => {
      if (!res.headersSent) send(res, e instanceof SyntaxError ? 400 : 500, { error: e instanceof SyntaxError ? 'the body is not JSON' : 'the coordinator could not handle the request' });
      else res.end();
    });
  };
  const server: Server = opts.tls === undefined ? createHttpServer(listener) : createHttpsServer(opts.tls, listener);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(opts.port, opts.host, () => resolve());
  });
  const address = server.address();
  return {
    port: typeof address === 'object' && address !== null ? address.port : opts.port,
    hub,
    close: () =>
      new Promise<void>((resolve) => {
        closing = true;
        wake();
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}
