import { withLock } from '@openclaw-mind/agents';
import { readJsonFile, writeJsonAtomic } from '@openclaw-mind/memory';
import { join } from 'node:path';
import { queueSchema, seenSchema, type Queue, type QueueItem, type Seen } from './schema.js';

/** Where triage keeps its files, under `<MIND home>`. */
export const triagePaths = (home: string) => ({
  dir: join(home, 'state', 'triage'),
  queue: join(home, 'state', 'triage', 'queue.json'),
  lock: join(home, 'state', 'triage', 'run.lock'),
  runs: join(home, 'state', 'triage', 'runs'),
  runLog: join(home, 'state', 'triage', 'runs.jsonl'),
  seen: (repo: string): string => join(home, 'state', 'triage', `${repo.replace('/', '__')}.json`),
});

export const readQueue = (home: string): Promise<Queue> => readJsonFile(triagePaths(home).queue, queueSchema, queueSchema.parse({}));

/** Read, change and write the queue under its lock, so a run, an act and a settle in three processes cannot lose each other's change. */
export async function changeQueue<T>(home: string, fn: (queue: Queue) => T | Promise<T>): Promise<T> {
  const file = triagePaths(home).queue;
  return withLock(file, async () => {
    const queue = await readQueue(home);
    const out = await fn(queue);
    await writeJsonAtomic(file, queue);
    return out;
  });
}

export const readSeen = (home: string, repo: string): Promise<Seen> => readJsonFile(triagePaths(home).seen(repo), seenSchema, seenSchema.parse({}));

export async function changeSeen<T>(home: string, repo: string, fn: (seen: Seen) => T | Promise<T>): Promise<T> {
  const file = triagePaths(home).seen(repo);
  return withLock(file, async () => {
    const seen = await readSeen(home, repo);
    const out = await fn(seen);
    await writeJsonAtomic(file, seen);
    return out;
  });
}

/** The item `T12` names, or `t12`, or just `12`. */
export function findItem(queue: Queue, id: string): QueueItem | undefined {
  const n = /^t?(\d+)$/i.exec(id.trim())?.[1];
  return n === undefined ? undefined : queue.items.find((i) => i.id === `T${Number(n)}`);
}
