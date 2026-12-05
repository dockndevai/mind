import { open, readdir, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

/** A log of MIND's own past this size is cut to its last lines. */
export const LOG_LIMIT_BYTES = 20 * 1024 * 1024;
/** A state file past this size is reported. MIND never trims it: it is data. */
export const STATE_LIMIT_BYTES = 200 * 1024 * 1024;
/** Lines a rotated log keeps. */
export const KEEP_LINES = 5000;
/** A file written this recently has a writer, so rotation leaves it for later. */
export const ACTIVE_MS = 2 * 60_000;
const TAIL_BYTES = 4 * 1024 * 1024;
const MAX_DEPTH = 5;
const SKIP = new Set(['worktrees', 'node_modules', '.git']);

export interface BigFile {
  path: string;
  bytes: number;
  /** `log`: output MIND may cut. `data`: records MIND keeps. */
  kind: 'log' | 'data';
  /** Written within `ACTIVE_MS`. */
  active: boolean;
}

async function walk(dir: string, now: number, depth = 0): Promise<BigFile[]> {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  const out: BigFile[] = [];
  for (const e of entries) {
    const full = join(dir, e.name);
    if (e.isDirectory()) {
      if (depth < MAX_DEPTH && !SKIP.has(e.name)) out.push(...(await walk(full, now, depth + 1)));
      continue;
    }
    if (!e.isFile()) continue;
    const kind = e.name.endsWith('.log') ? 'log' : /\.(jsonl|json|txt|md)$/.test(e.name) ? 'data' : undefined;
    if (kind === undefined) continue;
    const s = await stat(full).catch(() => undefined);
    if (s === undefined || s.size <= (kind === 'log' ? LOG_LIMIT_BYTES : STATE_LIMIT_BYTES)) continue;
    out.push({ path: full, bytes: s.size, kind, active: now - s.mtimeMs < ACTIVE_MS });
  }
  return out;
}

/** Files under `<MIND home>/state` past their size limit, biggest first. */
export async function findBigFiles(home: string, now: Date): Promise<BigFile[]> {
  return (await walk(join(home, 'state'), now.getTime())).sort((a, b) => b.bytes - a.bytes);
}

/** The last `KEEP_LINES` lines of a log, read from its end. */
async function tailOf(path: string, size: number): Promise<string> {
  const fh = await open(path, 'r');
  try {
    const length = Math.min(size, TAIL_BYTES);
    const buf = Buffer.alloc(length);
    await fh.read(buf, 0, length, size - length);
    const lines = buf.toString('utf8').split('\n');
    // A window that starts mid-file starts mid-line.
    if (size > length) lines.shift();
    return lines.slice(-KEEP_LINES).join('\n');
  } finally {
    await fh.close();
  }
}

/**
 * Cuts each oversized log of MIND's own to its last lines, in place, so a process that still holds it open keeps
 * writing to the same file. Data files and logs with a writer are left. Returns what it cut.
 */
export async function rotateLogs(home: string, now: Date): Promise<{ path: string; before: number; after: number }[]> {
  const out: { path: string; before: number; after: number }[] = [];
  for (const f of (await findBigFiles(home, now)).filter((x) => x.kind === 'log' && !x.active)) {
    const tail = await tailOf(f.path, f.bytes);
    const text = `[mind ops ${now.toISOString()}: older output dropped, last ${KEEP_LINES} lines kept]\n${tail}\n`;
    await writeFile(f.path, text);
    out.push({ path: f.path, before: f.bytes, after: Buffer.byteLength(text) });
  }
  return out;
}
