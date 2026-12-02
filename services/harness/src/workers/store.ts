import { workerCommandSchema, workerRecordSchema, workerResultSchema, WORKER_ONLINE_MS, type WorkerCommand, type WorkerRecord, type WorkerResult } from '@openclaw-mind/contracts';
import { withLock } from '@openclaw-mind/agents';
import { readJsonFile, writeJsonAtomic } from '@openclaw-mind/memory';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdir, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';

/** A command before the store gives it an id and a time. */
export type NewCommand = WorkerCommand extends infer C ? (C extends unknown ? Omit<C, 'id' | 'createdAt'> : never) : never;

const sha256 = (s: string): string => createHash('sha256').update(s).digest('hex');
const RESULT_KEEP_MS = 24 * 3_600_000;
/** What the hub remembers about the approvals a worker reported, so it can tell which local answers still have to reach the worker. */
const mirrorSchema = z.object({ approvals: z.record(z.string(), z.enum(['pending', 'approved', 'denied', 'expired'])).default({}) });
export type WorkerMirror = z.infer<typeof mirrorSchema>;

/**
 * The coordinator's side of its workers, as files under `<MIND home>/state/workers/<id>/` (ADR-0016, ADR-0019):
 * `worker.json` (the SHA-256 of the token, never the token), `queue/<command>.json` for what the worker has yet
 * to do, `results/<command>.json` for what it did, and `mirror.json`.
 */
export function openWorkers(home: string, now: () => Date = () => new Date()) {
  const root = join(home, 'state', 'workers');
  const dir = (id: string): string => join(root, id);
  const recordFile = (id: string): string => join(dir(id), 'worker.json');
  const queueDir = (id: string): string => join(dir(id), 'queue');
  const resultsDir = (id: string): string => join(dir(id), 'results');
  const mirrorFile = (id: string): string => join(dir(id), 'mirror.json');

  async function read(id: string): Promise<WorkerRecord | undefined> {
    return (await readJsonFile(recordFile(id), workerRecordSchema.nullable(), null)) ?? undefined;
  }

  const names = async (d: string): Promise<string[]> => (await readdir(d).catch(() => [] as string[])).filter((n) => n.endsWith('.json')).sort();

  return {
    dir,
    read,
    /** Registers a worker and returns its token, which is shown once and kept nowhere on this machine. */
    async add(id: string): Promise<string> {
      workerRecordSchema.shape.id.parse(id);
      return withLock(recordFile(id), async () => {
        if ((await read(id)) !== undefined) throw new Error(`worker ${id} already exists. Remove it first to issue a new token.`);
        await mkdir(dir(id), { recursive: true });
        const token = `${id}:${randomBytes(24).toString('hex')}`;
        await writeJsonAtomic(recordFile(id), { id, createdAt: now().toISOString(), tokenHash: sha256(token) } satisfies WorkerRecord);
        return token;
      });
    },
    async list(): Promise<WorkerRecord[]> {
      const found = await Promise.all((await readdir(root).catch(() => [] as string[])).map((n) => read(n).catch(() => undefined)));
      return found.filter((w): w is WorkerRecord => w !== undefined).sort((a, b) => a.id.localeCompare(b.id));
    },
    async remove(id: string): Promise<boolean> {
      if ((await read(id)) === undefined) return false;
      await rm(dir(id), { recursive: true, force: true });
      return true;
    },
    /** The worker a bearer token belongs to. The comparison does not depend on how much of the token matched. */
    async authenticate(token: string | undefined): Promise<WorkerRecord | undefined> {
      const id = token?.split(':', 1)[0];
      if (token === undefined || id === undefined || !workerRecordSchema.shape.id.safeParse(id).success) return undefined;
      const record = await read(id);
      const want = Buffer.from(record?.tokenHash ?? '0'.repeat(64), 'hex');
      const got = Buffer.from(sha256(token), 'hex');
      return timingSafeEqual(want, got) && record !== undefined ? record : undefined;
    },
    /** Notes that the worker just spoke. The file is rewritten at most every few seconds. */
    async seen(record: WorkerRecord, info?: WorkerRecord['info']): Promise<void> {
      const at = now();
      const stale = record.lastSeenAt === undefined || at.getTime() - Date.parse(record.lastSeenAt) > 5_000;
      if (!stale && info === undefined) return;
      await withLock(recordFile(record.id), async () => {
        const current = await read(record.id);
        if (current !== undefined) await writeJsonAtomic(recordFile(record.id), { ...current, lastSeenAt: at.toISOString(), ...(info === undefined ? {} : { info }) });
      });
    },
    online: (record: WorkerRecord): boolean => record.lastSeenAt !== undefined && now().getTime() - Date.parse(record.lastSeenAt) <= WORKER_ONLINE_MS,
    /** Queues a command. Its id is the file name, so the same command is never queued twice under one id. */
    async enqueue(workerId: string, command: NewCommand, id: string = `c${now().getTime().toString(36)}${randomBytes(3).toString('hex')}`): Promise<WorkerCommand> {
      const full = workerCommandSchema.parse({ ...command, id, createdAt: now().toISOString() });
      await mkdir(queueDir(workerId), { recursive: true });
      const file = join(queueDir(workerId), `${id}.json`);
      if ((await readJsonFile(file, workerCommandSchema.nullable(), null)) === null && (await this.result(workerId, id)) === undefined) await writeJsonAtomic(file, full);
      return full;
    },
    /** What the worker has yet to do, oldest first. */
    async pending(workerId: string): Promise<WorkerCommand[]> {
      const out: WorkerCommand[] = [];
      for (const n of await names(queueDir(workerId))) {
        const c = await readJsonFile(join(queueDir(workerId), n), workerCommandSchema.nullable(), null).catch(() => null);
        if (c !== null) out.push(c);
      }
      return out.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
    },
    async result(workerId: string, id: string): Promise<WorkerResult | undefined> {
      return (await readJsonFile(join(resultsDir(workerId), `${id}.json`), workerResultSchema.nullable(), null).catch(() => null)) ?? undefined;
    },
    /** Files the worker's answer and takes the command off the queue. Old results are dropped on the way. */
    async record(workerId: string, result: WorkerResult): Promise<void> {
      await mkdir(resultsDir(workerId), { recursive: true });
      await writeJsonAtomic(join(resultsDir(workerId), `${result.id}.json`), result);
      await rm(join(queueDir(workerId), `${result.id}.json`), { force: true });
      for (const n of await names(resultsDir(workerId))) {
        const r = await readJsonFile(join(resultsDir(workerId), n), workerResultSchema.nullable(), null).catch(() => null);
        if (r !== null && now().getTime() - Date.parse(r.at) > RESULT_KEEP_MS) await rm(join(resultsDir(workerId), n), { force: true });
      }
    },
    async mirror(workerId: string): Promise<WorkerMirror> {
      return readJsonFile(mirrorFile(workerId), mirrorSchema, mirrorSchema.parse({}));
    },
    setMirror: (workerId: string, m: WorkerMirror): Promise<void> => writeJsonAtomic(mirrorFile(workerId), m),
  };
}
export type Workers = ReturnType<typeof openWorkers>;
