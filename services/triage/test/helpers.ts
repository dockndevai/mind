import type { AgentRun, AgentRunner } from '@openclaw-mind/harness';
import { mkdir, mkdtemp, realpath, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { GhIssue, GitHub } from '../src/github.js';

export async function mindHome(triage: Record<string, unknown> = { repos: ['acme/widgets'] }): Promise<string> {
  const home = join(await realpath(await mkdtemp(join(tmpdir(), 'mind-triage-'))), 'mind-home');
  await mkdir(home, { recursive: true });
  await writeFile(join(home, 'harness.json'), JSON.stringify({ triage }));
  return home;
}

export const issue = (number: number, over: Partial<GhIssue> = {}): GhIssue => ({
  number,
  title: `Issue ${number}`,
  body: `Body of ${number}`,
  labels: [],
  author: { login: 'someone' },
  createdAt: '2026-12-01T10:00:00Z',
  updatedAt: '2026-12-02T10:00:00Z',
  comments: [],
  ...over,
});

export interface FakeGitHub extends GitHub {
  issues: Record<string, GhIssue[]>;
  labels: Record<string, string[]>;
  /** Every write, in order. Triage's own run must leave it empty. */
  writes: string[];
  reads: string[];
  failWrites: number;
}

export function fakeGitHub(issues: Record<string, GhIssue[]>, labels: Record<string, string[]> = {}): FakeGitHub {
  const g: FakeGitHub = {
    issues,
    labels,
    writes: [],
    reads: [],
    failWrites: 0,
    async listIssues(repo) {
      g.reads.push(`issues ${repo}`);
      const found = g.issues[repo];
      if (found === undefined) throw new Error(`gh issue list failed: no such repository ${repo}`);
      return found;
    },
    async listLabels(repo) {
      g.reads.push(`labels ${repo}`);
      return g.labels[repo] ?? [];
    },
    async addLabels(repo, number, labels) {
      if (g.failWrites > 0) {
        g.failWrites -= 1;
        throw new Error('gh issue edit failed: HTTP 502');
      }
      g.writes.push(`label ${repo}#${number} ${labels.join(',')}`);
    },
    async comment(repo, number, body) {
      if (g.failWrites > 0) {
        g.failWrites -= 1;
        throw new Error('gh issue comment failed: HTTP 502');
      }
      g.writes.push(`comment ${repo}#${number} ${body}`);
    },
  };
  return g;
}

export interface FakeRunner extends AgentRunner {
  runs: AgentRun[];
  prompts: string[];
}

type Entry = Record<string, unknown>;

/** Reads the issues the prompt carries, and writes the draft `answer` gives for them. `answer` undefined writes nothing. */
export function fakeRunner(answer: (issues: { repo: string; number: number; title: string }[]) => Entry[] | string | undefined, result: { code?: number; costUsd?: number } = {}): FakeRunner {
  const r: FakeRunner = {
    id: 'claude',
    runs: [],
    prompts: [],
    async start(run) {
      const { readFile } = await import('node:fs/promises');
      const prompt = await readFile(run.promptFile, 'utf8');
      r.runs.push(run);
      r.prompts.push(prompt);
      const block = /## Issues\n(`{3,})json\n([\s\S]*?)\n\1\n/.exec(prompt);
      const issues = block === null ? [] : (JSON.parse(block[2] as string) as { repo: string; number: number; title: string }[]);
      const out = answer(issues);
      if (out !== undefined) await writeFile(run.deliverables[0] as string, typeof out === 'string' ? out : JSON.stringify({ issues: out }));
      return { pid: undefined, stop: () => undefined, done: Promise.resolve({ code: result.code ?? 0, timedOut: false, costUsd: result.costUsd ?? 0.02, model: 'fake-low' }) };
    },
  };
  return r;
}

export const entry = (repo: string, number: number, over: Entry = {}): Entry => ({
  repo,
  number,
  type: 'bug',
  severity: 'high',
  area: 'sync',
  summary: `Sync breaks for #${number}`,
  suggestedLabels: [],
  fixable: true,
  ...over,
});
