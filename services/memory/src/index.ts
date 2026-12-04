import { join } from 'node:path';
import { openDecisions } from './decisions.js';
import { openLedger } from './ledger.js';
import { openLessons } from './lessons.js';
import { openRouting } from './routing.js';

export * from './decisions.js';
export * from './ledger.js';
export * from './lessons.js';
export * from './routing.js';
export * from './render.js';
export * from './append-line.js';
export * from './files.js';

/** `<MIND home>/state`, where every memory file lives. */
export const stateDir = (home: string): string => join(home, 'state');

/** The four stores for one MIND home. */
export function openMemory(home: string, now: () => Date = () => new Date()) {
  const dir = stateDir(home);
  return { ledger: openLedger(dir), lessons: openLessons(dir, now), decisions: openDecisions(dir, now), routing: openRouting(dir, now) };
}
