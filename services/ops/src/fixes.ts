import { appendJsonl, readJsonl } from '@openclaw-mind/memory';
import { opsPaths } from './files.js';
import { removeStaleLocks } from './locks.js';
import { KEEP_LINES, rotateLogs } from './logs.js';
import { fixLineSchema, type FixLine, type OpsContext, type SafeFix } from './types.js';

const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

/**
 * ARCHITECTURE: System steward. The safe fixes: a fixed list, each a thing that only removes what is already dead or
 * redundant. None restarts the Gateway, kills a process, edits OpenClaw's config, or deletes a user's data, repository
 * or branch. `ops.autoFix` in harness.json picks which of them the watcher may apply by itself.
 */
export const SAFE_FIXES: readonly SafeFix[] = [
  {
    id: 'clear-stale-locks',
    title: 'Remove stale locks',
    description: 'Removes lock files and directories under state/ whose owner process is gone. A lock whose owner is alive is never touched.',
    async run(ctx) {
      const removed = await removeStaleLocks(ctx);
      return { ok: true, detail: removed.length === 0 ? 'No stale lock was left.' : `Removed ${plural(removed.length, 'stale lock')}: ${removed.map((l) => l.path).join(', ')}.` };
    },
  },
  {
    id: 'prune-worktrees',
    title: 'Prune worktrees of ended jobs',
    description: 'Removes the worktrees of jobs that ended more than pruneWorktreesAfterDays ago, the way the watcher does. Branches and job directories stay.',
    async run(ctx) {
      const done = await ctx.probes.prune({ olderThanDays: ctx.config.pruneWorktreesAfterDays, apply: true });
      return { ok: true, detail: done.length === 0 ? 'No ended job had worktrees to remove.' : `Removed the worktrees of ${plural(done.length, 'ended job')}: ${done.map((d) => d.job).join(', ')}. Their branches are kept.` };
    },
  },
  {
    id: 'rotate-logs',
    title: 'Rotate oversized logs',
    description: `Cuts MIND's own .log files under state/ that are over their size limit to their last ${KEEP_LINES} lines. Records such as .jsonl files and logs with a writer are left.`,
    async run(ctx) {
      const cut = await rotateLogs(ctx.home, ctx.now);
      return { ok: true, detail: cut.length === 0 ? 'No log needed cutting.' : `Cut ${plural(cut.length, 'log')} to their last ${KEEP_LINES} lines: ${cut.map((c) => c.path).join(', ')}.` };
    },
  },
  {
    id: 'rescan-machine',
    title: 'Re-run the machine scan',
    description: 'Runs the machine scan again. It reads the Mac and git metadata and writes the inventory files.',
    async run(ctx) {
      await ctx.probes.rescan();
      return { ok: true, detail: 'The machine scan ran again.' };
    },
  },
];

export const SAFE_FIX_IDS: readonly string[] = SAFE_FIXES.map((f) => f.id);

/** Every line of `state/ops/fixes.jsonl` that parses, oldest first. */
export async function readFixes(home: string): Promise<FixLine[]> {
  return (await readJsonl(opsPaths(home).fixes, fixLineSchema)).items;
}

/**
 * Applies one fix from the registry and records it. An id that is not in the registry is refused and nothing runs.
 * A fix that throws is recorded as failed, not thrown.
 */
export async function applyFix(ctx: OpsContext, id: string, by: FixLine['by'], check?: string): Promise<{ ok: boolean; detail: string }> {
  const fix = SAFE_FIXES.find((f) => f.id === id);
  if (fix === undefined) return { ok: false, detail: `"${id}" is not a safe fix. The safe fixes are: ${SAFE_FIX_IDS.join(', ')}.` };
  let result: { ok: boolean; detail: string };
  try {
    result = await fix.run(ctx);
  } catch (e) {
    result = { ok: false, detail: `${fix.title} failed: ${e instanceof Error ? e.message : String(e)}` };
  }
  await appendJsonl(opsPaths(ctx.home).fixes, fixLineSchema, { ts: ctx.now.toISOString(), fix: id, by, ok: result.ok, detail: result.detail, ...(check === undefined ? {} : { check }) });
  return result;
}
