import { mkdir, rm, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { readJsonFile, writeJsonAtomic } from '@openclaw-mind/memory';
import type { z } from 'zod';

/** Parses a value and throws one readable line instead of zod's JSON dump. */
export function parse<T>(schema: z.ZodType<T>, value: unknown, what: string): T {
  const r = schema.safeParse(value);
  if (r.success) return r.data;
  throw new Error(`${what}: ${r.error.issues.map((i) => `${i.path.join('.') || '(root)'} ${i.message}`).join('; ')}`);
}

const STALE_MS = 30_000;
const WAIT_MS = 10_000;
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** Runs `fn` while holding `<file>.lock`, a directory only one process can create. A lock older than 30 seconds is taken over. */
export async function withLock<T>(file: string, fn: () => Promise<T>): Promise<T> {
  const lock = `${file}.lock`;
  await mkdir(dirname(file), { recursive: true });
  const start = Date.now();
  for (;;) {
    try {
      await mkdir(lock);
      break;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      const held = await stat(lock).catch(() => undefined);
      if (held !== undefined && Date.now() - held.mtimeMs > STALE_MS) await rm(lock, { recursive: true, force: true });
      else if (Date.now() - start > WAIT_MS) throw new Error(`${lock} has been held for ${WAIT_MS / 1000}s. If no mind command is running, remove it.`);
      else await sleep(15 + Math.random() * 15);
    }
  }
  try {
    return await fn();
  } finally {
    await rm(lock, { recursive: true, force: true });
  }
}

/**
 * Read-modify-write of a JSON file for concurrent writers: lock, read, apply, write atomically.
 * A missing file starts from `fallback`; a corrupt one throws before anything is written.
 */
export async function updateJson<T, R = void>(file: string, schema: z.ZodType<T>, fallback: T, fn: (current: T) => { next: T; result: R } | Promise<{ next: T; result: R }>): Promise<R> {
  return withLock(file, async () => {
    const { next, result } = await fn(await readJsonFile(file, schema, fallback));
    await writeJsonAtomic(file, next);
    return result;
  });
}

/** `<MIND home>` layout for this package. */
export const layout = (home: string) => ({
  state: join(home, 'state'),
  agents: join(home, 'agents'),
  skills: join(home, 'skills'),
  jobDir: (job: string): string => join(home, 'state', 'jobs', job),
});
export type Layout = ReturnType<typeof layout>;
