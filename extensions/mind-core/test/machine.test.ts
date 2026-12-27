import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { ReposFile } from '@openclaw-mind/contracts';
import { machinePaths, type LiveSnapshot, type ScanSummary } from '@openclaw-mind/inventory';
import { describe, expect, it } from 'vitest';
import { machineLive, machineScan, repoFind } from '../src/machine.js';

const tmp = (): Promise<string> => mkdtemp(join(tmpdir(), 'mind-core-'));

const SUMMARY: ScanSummary = {
  scannedAt: '2026-12-05T10:00:00.000Z',
  reposFile: '/h/state/machine/repos.json',
  written: ['/h/agents/banner/memory/machine.md', '/h/agents/banner/memory/repos.md'],
  skipped: [],
  counts: { repos: 12, registered: 2, apps: 40, brewFormulae: 100, brewCasks: 9, tools: 11 },
  unavailable: [],
  truncated: false,
};

const reposFile = (): ReposFile => ({
  version: 1,
  scannedAt: '2026-12-05T10:00:00.000Z',
  roots: ['/Users/ada'],
  maxDepth: 4,
  unreadable: 0,
  truncated: false,
  repos: [
    { path: '/Users/ada/code/mind', name: 'mind', kind: 'repo', branch: 'main', dirty: false, changedFiles: 0, lastCommitAt: '2026-12-04T00:00:00Z', lastCommitSubject: 'fix', remoteName: 'acme/mind', project: 'mind' },
    { path: '/Users/ada/code/other', name: 'other', kind: 'repo' },
  ],
});

describe('mind_machine_scan', () => {
  it('scans and returns the paths and counts', async () => {
    const calls: unknown[] = [];
    const r = await machineScan('/h', {}, async (o) => (calls.push(o), SUMMARY));
    expect(calls).toEqual([{ home: '/h' }]);
    expect(r).toMatchObject({ written: SUMMARY.written, reposFile: SUMMARY.reposFile, counts: { repos: 12 } });
    expect(r.message).toContain('12 git repositories');
  });

  it('refuses unknown input', async () => {
    await expect(machineScan('/h', { roots: ['/'] }, async () => SUMMARY)).rejects.toThrow(/Invalid input/);
  });
});

describe('mind_repo_find', () => {
  it('finds the checkout by name in the last scan', async () => {
    const home = await tmp();
    await mkdir(dirname(machinePaths(home).repos), { recursive: true });
    await writeFile(machinePaths(home).repos, JSON.stringify(reposFile()));
    const r = await repoFind(home, { name: 'Mind' });
    expect(r.matches[0]).toMatchObject({ path: '/Users/ada/code/mind', branch: 'main', dirty: false, lastCommitSubject: 'fix', project: 'mind' });
    expect(r.scannedAt).toBe('2026-12-05T10:00:00.000Z');
  });

  it('reads from git now what is not pushed, whatever the last scan said', async () => {
    const home = await tmp();
    const repo = join(home, 'mind');
    const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', ...args], { cwd: home });
    git('init', '-q', '--bare', '-b', 'main', 'remote.git');
    git('init', '-q', '-b', 'main', 'mind');
    git('-C', repo, 'commit', '-q', '--allow-empty', '-m', 'one');
    git('-C', repo, 'remote', 'add', 'origin', join(home, 'remote.git'));
    const file = reposFile();
    await mkdir(dirname(machinePaths(home).repos), { recursive: true });
    await writeFile(machinePaths(home).repos, JSON.stringify({ ...file, repos: [{ ...file.repos[0], path: repo }] }));
    expect((await repoFind(home, { name: 'mind' })).matches[0]).toMatchObject({ unpushed: [{ branch: 'main', commits: 1 }] });
    git('-C', repo, 'push', '-q', 'origin', 'main');
    expect((await repoFind(home, { name: 'mind' })).matches[0]).toMatchObject({ unpushed: [] });
  });

  it('says so when nothing matches, and asks for a scan when there is none', async () => {
    const home = await tmp();
    await expect(repoFind(home, { name: 'mind' })).rejects.toThrow(/mind_machine_scan/);
    await mkdir(dirname(machinePaths(home).repos), { recursive: true });
    await writeFile(machinePaths(home).repos, JSON.stringify(reposFile()));
    const r = await repoFind(home, { name: 'kubernetes-operator' });
    expect(r.matches).toEqual([]);
    expect(r.message).toContain('No repository');
  });

  it('rejects a bad query', async () => {
    await expect(repoFind('/h', { name: '' })).rejects.toThrow(/Invalid input/);
  });
});

describe('mind_machine_live', () => {
  const live: LiveSnapshot = { takenAt: '2026-12-05T10:00:00.000Z', uptimeSeconds: 3600, battery: 'unavailable' };

  it('passes the sections to the snapshot and returns text plus the structured snapshot', async () => {
    const calls: unknown[] = [];
    const r = await machineLive({ sections: ['uptime', 'battery'] }, async (o) => (calls.push(o), live));
    expect(calls).toEqual([{ sections: ['uptime', 'battery'] }]);
    expect(r.snapshot).toBe(live);
    expect(r.text).toContain('Uptime: 1h 0m');
    expect(r.text).toContain('Battery: unavailable');
  });

  it('reads everything when no sections are given, and refuses unknown input', async () => {
    const calls: unknown[] = [];
    await machineLive({}, async (o) => (calls.push(o), live));
    expect(calls).toEqual([{}]);
    await expect(machineLive({ sections: ['shell'] }, async () => live)).rejects.toThrow(/Invalid input/);
    await expect(machineLive({ command: 'df' }, async () => live)).rejects.toThrow(/Invalid input/);
  });
});
