import { bootedAt } from '@openclaw-mind/harness';
import { readFile, readdir, rm, stat } from 'node:fs/promises';
import { join, relative } from 'node:path';
import type { OpsContext } from './types.js';

/** A lock directory (`withLock`) is held for milliseconds. One this old has no owner left to release it. */
export const DIR_LOCK_STALE_MS = 10 * 60_000;
/** A lock file that names no readable pid is left alone this long, in case its owner is still writing it. */
export const FILE_LOCK_STALE_MS = 60 * 60_000;
const MAX_DEPTH = 5;
const SKIP = new Set(['worktrees', 'node_modules', '.git']);

export interface StaleLock {
  path: string;
  kind: 'file' | 'dir';
  /** The owner the lock names, when it names one. */
  pid?: number;
  why: string;
}

/** The first integer in `text`, as a pid. */
const pidOf = (text: string | undefined): number | undefined => {
  const n = Number(text?.trim().split(/\s+/)[0]);
  return Number.isInteger(n) && n > 0 ? n : undefined;
};

async function lockPaths(dir: string, depth = 0): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  const out: string[] = [];
  for (const e of entries) {
    const full = join(dir, e.name);
    if (e.name.endsWith('.lock')) out.push(full);
    else if (e.isDirectory() && depth < MAX_DEPTH && !SKIP.has(e.name)) out.push(...(await lockPaths(full, depth + 1)));
  }
  return out;
}

/**
 * Locks under `<MIND home>/state` whose owner is gone. A lock is never stale while the pid it names is alive and began
 * after the last boot. A lock directory names no owner (`withLock` makes it with `mkdir`), so it is stale by age alone.
 */
export async function findStaleLocks(ctx: Pick<OpsContext, 'home' | 'now' | 'isAlive' | 'uptimeSeconds'>): Promise<StaleLock[]> {
  const now = ctx.now.getTime();
  const booted = bootedAt(now, ctx.uptimeSeconds?.());
  const out: StaleLock[] = [];
  for (const path of await lockPaths(join(ctx.home, 'state'))) {
    const s = await stat(path).catch(() => undefined);
    if (s === undefined) continue;
    const age = now - s.mtimeMs;
    const minutes = Math.round(age / 60_000);
    const text = s.isDirectory()
      ? await readFile(join(path, 'pid'), 'utf8').catch(() => undefined)
      : await readFile(path, 'utf8').catch(() => undefined);
    const pid = pidOf(text);
    const live = pid !== undefined && ctx.isAlive(pid) && s.mtimeMs >= booted;
    if (live) continue;
    const kind = s.isDirectory() ? 'dir' : 'file';
    if (pid !== undefined) out.push({ path, kind, pid, why: `its owner, process ${pid}, is gone` });
    else if (kind === 'dir' && age > DIR_LOCK_STALE_MS) out.push({ path, kind, why: `held for ${minutes} minutes by nobody` });
    else if (kind === 'file' && age > FILE_LOCK_STALE_MS) out.push({ path, kind, why: `names no owner and is ${minutes} minutes old` });
  }
  return out.sort((a, b) => a.path.localeCompare(b.path));
}

/**
 * Removes the stale locks, found afresh so a lock whose owner has just come back is left alone. Only paths under
 * `<MIND home>/state` are touched.
 */
export async function removeStaleLocks(ctx: Pick<OpsContext, 'home' | 'now' | 'isAlive' | 'uptimeSeconds'>): Promise<StaleLock[]> {
  const root = join(ctx.home, 'state');
  const removed: StaleLock[] = [];
  for (const lock of await findStaleLocks(ctx)) {
    if (relative(root, lock.path).startsWith('..')) continue;
    await rm(lock.path, { recursive: lock.kind === 'dir', force: true });
    removed.push(lock);
  }
  return removed;
}
