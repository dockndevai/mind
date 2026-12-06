import { mkdir, readFile, stat, truncate, utimes, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { applyFix, findBigFiles, findStaleLocks, KEEP_LINES, readFixes, SAFE_FIX_IDS, SAFE_FIXES } from '../src/index.js';
import { fakeProbes, fixture } from './fake.js';

const exists = (p: string): Promise<boolean> => stat(p).then(() => true, () => false);
const put = async (file: string, text: string | Buffer): Promise<string> => {
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, text);
  return file;
};
const longAgo = async (file: string): Promise<void> => {
  const t = new Date(Date.now() - 3 * 3_600_000);
  await utimes(file, t, t);
};

describe('the safe fix registry', () => {
  it('is exactly the four fixes, and none of them restarts, kills or edits configuration', () => {
    expect(SAFE_FIX_IDS).toEqual(['clear-stale-locks', 'prune-worktrees', 'rotate-logs', 'rescan-machine']);
    for (const f of SAFE_FIXES) expect(f.description.length).toBeGreaterThan(20);
  });

  it('refuses an id that is not in it, runs nothing and records nothing', async () => {
    const f = await fixture();
    const probes = fakeProbes();
    for (const id of ['restart-gateway', 'kill-process', '../etc', '']) {
      const r = await applyFix(f.ctx({ probes, now: new Date() }), id, 'user');
      expect(r.ok).toBe(false);
      expect(r.detail).toContain('is not a safe fix');
    }
    expect(await readFixes(f.home)).toEqual([]);
    expect(probes.calls).toEqual({ prune: 0, pruneApplied: 0, rescan: 0 });
  });

  it('records each applied fix with who asked', async () => {
    const f = await fixture();
    await applyFix(f.ctx({ now: new Date() }), 'clear-stale-locks', 'user');
    expect(await readFixes(f.home)).toMatchObject([{ fix: 'clear-stale-locks', by: 'user', ok: true }]);
  });

  it('records a fix that throws as failed instead of throwing', async () => {
    const f = await fixture();
    const probes = fakeProbes({ rescan: async () => Promise.reject(new Error('git is missing')) });
    const r = await applyFix(f.ctx({ probes, now: new Date() }), 'rescan-machine', 'user');
    expect(r).toMatchObject({ ok: false });
    expect(r.detail).toContain('git is missing');
    expect(await readFixes(f.home)).toMatchObject([{ fix: 'rescan-machine', ok: false }]);
  });
});

describe('clear-stale-locks', () => {
  it('removes locks of dead processes and never touches one whose owner is alive', async () => {
    const f = await fixture();
    const live = await put(join(f.home, 'state', 'jobs', 'a', 'run.lock'), `${process.pid}\n`);
    const dead = await put(join(f.home, 'state', 'jobs', 'b', 'run.lock'), '999999\n');
    const liveDir = join(f.home, 'state', 'jobs', 'c', 'run.lock.lock');
    await put(join(liveDir, 'pid'), `${process.pid}\n`);
    await longAgo(liveDir);
    const deadDir = join(f.home, 'state', 'projects.json.lock');
    await mkdir(deadDir, { recursive: true });
    await longAgo(deadDir);

    const r = await applyFix({ ...f.ctx({ now: new Date() }), uptimeSeconds: () => 86_400 }, 'clear-stale-locks', 'user');
    expect(r.detail).toContain('Removed 2 stale locks');
    expect(await exists(dead)).toBe(false);
    expect(await exists(deadDir)).toBe(false);
    expect(await exists(live)).toBe(true);
    expect(await exists(liveDir)).toBe(true);
  });

  it('treats a lock from before the last boot as stale even if a new process has its pid', async () => {
    const f = await fixture();
    const lock = await put(join(f.home, 'state', 'jobs', 'a', 'run.lock'), `${process.pid}\n`);
    await longAgo(lock);
    const found = await findStaleLocks({ ...f.ctx({ now: new Date() }), uptimeSeconds: () => 60 });
    expect(found.map((l) => l.path)).toEqual([lock]);
  });

  it('only looks under state/', async () => {
    const f = await fixture();
    const outside = await put(join(f.home, 'projects', 'shop', 'x.lock'), '999999\n');
    await applyFix(f.ctx({ now: new Date() }), 'clear-stale-locks', 'user');
    expect(await exists(outside)).toBe(true);
  });
});

describe('prune-worktrees', () => {
  it('asks the harness prune to apply, with the retention from harness.json', async () => {
    const f = await fixture();
    const seen: { olderThanDays: number; apply: boolean }[] = [];
    const probes = fakeProbes({ prune: async (o) => (seen.push(o), [{ job: 'old-1', worktrees: ['/w'] }]) });
    const r = await applyFix(f.ctx({ probes, now: new Date(), config: { pruneWorktreesAfterDays: 21 } }), 'prune-worktrees', 'user');
    expect(seen).toEqual([{ olderThanDays: 21, apply: true }]);
    expect(r.detail).toContain('old-1');
    expect(r.detail).toContain('branches are kept');
  });
});

describe('rotate-logs', () => {
  const lines = (n: number): string => Array.from({ length: n }, (_, i) => `line ${i}`).join('\n');
  const pad = (n: number): Buffer => Buffer.from(`${lines(n)}\n`.padEnd(21 * 1024 * 1024, 'x'));

  it('cuts an oversized log to its last lines in place, and keeps the newest', async () => {
    const f = await fixture();
    const log = await put(join(f.home, 'state', 'watcher', 'launchd.log'), `${Array.from({ length: 2_200_000 }, (_, i) => `line ${i}`).join('\n')}\nlast line\n`);
    await longAgo(log);
    expect((await findBigFiles(f.home, new Date())).map((b) => b.path)).toEqual([log]);
    const r = await applyFix(f.ctx({ now: new Date() }), 'rotate-logs', 'user');
    expect(r.ok).toBe(true);
    const text = await readFile(log, 'utf8');
    const kept = text.trimEnd().split('\n');
    expect(kept.length).toBeLessThanOrEqual(KEEP_LINES + 1);
    expect(kept[0]).toContain('older output dropped');
    expect(kept.at(-1)).toBe('last line');
    expect(await findBigFiles(f.home, new Date())).toEqual([]);
  });

  it('leaves a log that is being written, and records MIND keeps', async () => {
    const f = await fixture();
    const busy = await put(join(f.home, 'state', 'jobs', 'a', 'logs', 'builder.log'), pad(10));
    const record = join(f.home, 'state', 'notify', 'sent.jsonl');
    await mkdir(dirname(record), { recursive: true });
    await writeFile(record, '{"k":1}\n');
    await truncate(record, 201 * 1024 * 1024);
    await longAgo(record);
    const before = (await stat(busy)).size;
    const r = await applyFix(f.ctx({ now: new Date() }), 'rotate-logs', 'user');
    expect(r.detail).toBe('No log needed cutting.');
    expect((await stat(busy)).size).toBe(before);
    expect((await stat(record)).size).toBe(201 * 1024 * 1024);
  });
});

describe('rescan-machine', () => {
  it('runs the scan', async () => {
    const f = await fixture();
    const probes = fakeProbes();
    expect((await applyFix(f.ctx({ probes, now: new Date() }), 'rescan-machine', 'user')).ok).toBe(true);
    expect(probes.calls.rescan).toBe(1);
  });
});
