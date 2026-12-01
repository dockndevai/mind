import type { LedgerEntry } from '@openclaw-mind/contracts';
import { mkdtemp, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const tempHome = async (): Promise<string> => join(await realpath(await mkdtemp(join(tmpdir(), 'mind-memory-'))), 'mind-home');

let n = 0;
/** A completed planner entry, one minute after the previous call, overridden by `over`. */
export function entry(over: Partial<LedgerEntry> = {}): LedgerEntry {
  n++;
  return {
    ts: new Date(Date.UTC(2026, 11, 2, 10, n)).toISOString(),
    job: `job-${n}`,
    project: 'mind',
    type: 'feature',
    outcome: 'completed',
    planRounds: 1,
    role: 'planner',
    kind: 'phase',
    model: 'opus',
    skills: [],
    scope: 'phase',
    outputLines: 10,
    skillsUsed: [],
    ...over,
  };
}
