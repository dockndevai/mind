import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AgentRecord, Job } from '@openclaw-mind/contracts';
import { createStubRunner, openHandsPaths, openHarness, type EventSink, type StubConfig } from '../src/index.js';

const IDENTITY = ['-c', 'user.name=Test', '-c', 'user.email=test@example.com'];
export const git = (cwd: string, ...args: string[]): string => execFileSync('git', [...IDENTITY, ...args], { cwd, encoding: 'utf8' }).trim();

/** A temp directory holding a MIND home and a git repository with one commit. */
export async function fixture(): Promise<{ root: string; home: string; repo: string }> {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'mind-harness-')));
  const repo = join(root, 'repo');
  await mkdir(repo);
  git(repo, 'init', '-q', '-b', 'main');
  await writeFile(join(repo, 'README.md'), 'hello\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'init');
  return { root, home: join(root, 'mind-home'), repo };
}

/** A fake clock that only moves when told to. */
export function clock(start = Date.UTC(2026, 11, 2, 9, 0)) {
  let t = start;
  return { now: (): Date => new Date(t), advance: (minutes: number): void => void (t += minutes * 60_000) };
}

export const rolesDir = fileURLToPath(new URL('../../../templates/roles/', import.meta.url));

export const harnessFor = (home: string, now?: () => Date, onEvent?: EventSink) =>
  openHarness({ home, rolesDir, runners: { stub: createStubRunner(), claude: createStubRunner() }, ...(now === undefined ? {} : { now }), ...(onEvent === undefined ? {} : { onEvent }) });

export async function writeStub(home: string, jobId: string, config: Partial<StubConfig> | Record<string, unknown>): Promise<void> {
  await writeFile(join(home, 'state', 'jobs', jobId, 'stub.json'), JSON.stringify(config));
}

export const jobFile = (home: string, jobId: string, file: string): Promise<string> => readFile(join(home, 'state', 'jobs', jobId, file), 'utf8');

export function agent(over: Partial<AgentRecord> = {}): AgentRecord {
  return {
    id: 'planner',
    role: 'planner',
    kind: 'phase',
    phase: 'plan',
    tier: 'high',
    model: 'opus',
    scope: 'phase',
    skills: [],
    skillsUsed: [],
    resident: false,
    status: 'running',
    attempts: 1,
    branch: 'mind/j/planner',
    worktree: '/w/planner',
    ...over,
  };
}

export function job(over: Partial<Job> = {}): Job {
  return {
    id: 'j1',
    type: 'feature',
    project: 'p',
    title: 'Add a thing',
    tags: [],
    phase: 'plan',
    planRounds: 0,
    planRejections: 0,
    planFirst: false,
    runner: 'stub',
    repo: '/r',
    baseRef: 'abc123',
    createdAt: '2026-12-02T09:00:00.000Z',
    updatedAt: '2026-12-02T09:00:00.000Z',
    agents: [],
    history: [],
    ...over,
  };
}

/** Makes a MIND home look like OpenHands is installed in it, without the download. Its Python does nothing. */
export async function installOpenHands(home: string): Promise<void> {
  const p = openHandsPaths(home);
  for (const f of [p.python, p.adapterEntry]) await mkdir(dirname(f), { recursive: true });
  await writeFile(p.python, '#!/bin/sh\n', { mode: 0o755 });
  await writeFile(p.adapterEntry, '');
  await writeFile(p.deskFile, JSON.stringify({ port: 1, viewKey: 'v', driverKey: 'd' }));
  await writeFile(p.installed, '{}');
}
