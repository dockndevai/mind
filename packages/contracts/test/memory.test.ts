import { describe, expect, it } from 'vitest';
import { decisionSchema, ledgerEntrySchema, lessonSchema } from '../src/index.js';

const entry = {
  ts: '2026-12-02T10:00:00.000Z',
  job: 'j1',
  project: 'mind',
  type: 'feature',
  outcome: 'completed',
  planRounds: 1,
  role: 'planner',
  kind: 'phase',
  model: 'opus',
  skills: ['planning'],
  scope: 'phase',
  outputLines: 12,
  skillsUsed: [],
};

describe('memory schemas', () => {
  it('accepts a complete ledger entry and rejects unknown outcomes or negative counts', () => {
    expect(ledgerEntrySchema.safeParse(entry).success).toBe(true);
    expect(ledgerEntrySchema.safeParse({ ...entry, outcome: 'won' }).success).toBe(false);
    expect(ledgerEntrySchema.safeParse({ ...entry, outputLines: -1 }).success).toBe(false);
    expect(ledgerEntrySchema.safeParse({ ...entry, skillsUsed: undefined }).success).toBe(false);
  });

  it('keeps shownAt, project and supersedes optional', () => {
    expect(lessonSchema.safeParse({ text: 'x', addedAt: entry.ts }).success).toBe(true);
    const d = { id: 'd1', ts: entry.ts, title: 't', decision: 'd', rationale: 'r' };
    expect(decisionSchema.safeParse(d).success).toBe(true);
    expect(decisionSchema.safeParse({ ...d, rationale: '' }).success).toBe(false);
  });
});
