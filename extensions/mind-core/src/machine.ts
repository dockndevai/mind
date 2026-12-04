import { findRepos, machinePaths, readRepos, runMachineScan, type ScanOptions } from '@openclaw-mind/inventory';
import { z } from 'zod';

const noInput = z.object({}).strict();
const findInput = z.object({ name: z.string().trim().min(1).max(200), limit: z.number().int().min(1).max(20).optional() }).strict();

function parse<S extends z.ZodType>(schema: S, input: unknown): z.output<S> {
  const parsed = schema.safeParse(input);
  if (parsed.success) return parsed.data;
  throw new Error(`Invalid input: ${parsed.error.issues.map((i) => `${i.path.join('.') || '(input)'}: ${i.message}`).join('; ')}`);
}

/** `mind_machine_scan`: refresh `machine.md`, `repos.md` and `repos.json` now. `scan` is replaced in tests. */
export async function machineScan(home: string, input: unknown, scan: (o: ScanOptions) => ReturnType<typeof runMachineScan> = runMachineScan) {
  parse(noInput, input);
  const started = Date.now();
  const summary = await scan({ home });
  return {
    ...summary,
    seconds: Math.round((Date.now() - started) / 100) / 10,
    message: `Scanned this machine: ${summary.counts.repos} git repositories (${summary.counts.registered} registered as MIND projects), ${summary.counts.apps} apps. Wrote ${summary.written.length === 0 ? 'no workspace files' : summary.written.join(', ')}; the repository list is in ${summary.reposFile}.`,
  };
}

/** `mind_repo_find`: where does the checkout of project X live? */
export async function repoFind(home: string, input: unknown) {
  const { name, limit } = parse(findInput, input);
  const file = await readRepos(home);
  if (file === undefined) {
    throw new Error(`No repository list yet (${machinePaths(home).repos}). Call mind_machine_scan first.`);
  }
  const matches = findRepos(file, name, limit ?? 5);
  return {
    scannedAt: file.scannedAt,
    matches,
    message:
      matches.length === 0
        ? `No repository on this machine matches "${name}" (${file.repos.length} known, scanned ${file.scannedAt}). Call mind_machine_scan if it was cloned recently, then ask the user where it lives before you clone it.`
        : `${matches.length} match${matches.length === 1 ? '' : 'es'} for "${name}", best first. Use the existing checkout instead of cloning.`,
  };
}
