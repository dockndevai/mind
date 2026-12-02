import type { LedgerEntry, Resident } from '@openclaw-mind/contracts';
import { mkdtemp, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const tempHome = async (): Promise<string> => join(await realpath(await mkdtemp(join(tmpdir(), 'mind-agents-'))), 'mind-home');

/** A clock that moves one minute per call, so records have an order. */
export function clock(start = Date.UTC(2026, 11, 2, 9, 0)): () => Date {
  let t = start;
  return () => new Date((t += 60_000));
}

let n = 0;
/** A completed helper entry filed under a resident's id, overridden by `over`. */
export function entry(over: Partial<LedgerEntry> = {}): LedgerEntry {
  n++;
  return {
    ts: new Date(Date.UTC(2026, 11, 2, 10, n)).toISOString(),
    job: `job-${n}`,
    project: 'mind',
    type: 'feature',
    outcome: 'completed',
    planRounds: 1,
    role: 'nobody',
    kind: 'helper',
    model: 'sonnet',
    skills: [],
    scope: 'phase',
    outputLines: 10,
    skillsUsed: [],
    ...over,
  };
}

export function resident(id: string, skills: string[], over: Partial<Resident> = {}): Resident {
  return {
    id,
    name: id,
    role: 'helper',
    persona: `/h/agents/${id}/PERSONA.md`,
    skills,
    equipped: [],
    tier: 'mid',
    workspace: `/h/agents/${id}/workspace`,
    movedInAt: '2026-12-01T00:00:00.000Z',
    kind: 'resident',
    ...over,
  };
}

/** A reviewer that ran on the high tier. */
export const HIGH = { tier: 'high', model: 'opus', verified: true } as const;
