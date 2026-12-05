import { describe, expect, it } from 'vitest';
import type { ScanSummary } from '@openclaw-mind/inventory';
import { runMachine } from '../src/commands/machine.js';

const SUMMARY: ScanSummary = {
  scannedAt: '2026-12-05T10:00:00.000Z',
  reposFile: '/h/state/machine/repos.json',
  written: ['/h/agents/banner/memory/machine.md', '/h/agents/banner/memory/repos.md'],
  skipped: ['ghost'],
  counts: { repos: 12, registered: 2, apps: 40, brewFormulae: 100, brewCasks: 9, tools: 11 },
  unavailable: ['disks'],
  truncated: true,
};

describe('mind machine scan', () => {
  it('scans with the roots it was given and reports what it wrote', async () => {
    const lines: string[] = [];
    const seen: unknown[] = [];
    const code = await runMachine({ home: '/h', action: 'scan', roots: ['/work'] }, (l) => lines.push(l), async (o) => (seen.push(o), SUMMARY));
    expect(code).toBe(0);
    expect(seen).toEqual([{ home: '/h', roots: ['/work'] }]);
    expect(lines.join('\n')).toContain('12 git repositories (2 registered as MIND projects)');
    expect(lines).toContain('Wrote /h/agents/banner/memory/repos.md');
    expect(lines).toContain('Wrote /h/state/machine/repos.json');
    expect(lines.join('\n')).toMatch(/Skipped ghost/);
    expect(lines.join('\n')).toMatch(/ran out of time/);
    expect(lines.join('\n')).toContain('Could not read: disks.');
  });

  it('leaves the roots to the config when none are given', async () => {
    const seen: unknown[] = [];
    await runMachine({ home: '/h', action: 'scan', roots: [] }, () => undefined, async (o) => (seen.push(o), SUMMARY));
    expect(seen).toEqual([{ home: '/h' }]);
  });

  it('prints usage for no action and fails for an unknown one', async () => {
    const lines: string[] = [];
    expect(await runMachine({ home: '/h', action: undefined, roots: [] }, (l) => lines.push(l))).toBe(0);
    expect(await runMachine({ home: '/h', action: 'wipe', roots: [] }, (l) => lines.push(l))).toBe(2);
    expect(lines[0]).toContain('mind machine scan');
  });
});

describe('mind machine live', () => {
  it('prints the live snapshot', async () => {
    const lines: string[] = [];
    const code = await runMachine({ home: '/h', action: 'live', roots: [] }, (l) => lines.push(l), undefined, async () => ({ takenAt: '2026-12-05T10:00:00.000Z', uptimeSeconds: 7200 }));
    expect(code).toBe(0);
    expect(lines.join('\n')).toContain('Uptime: 2h 0m');
  });
});
