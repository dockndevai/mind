import { execFile } from 'node:child_process';
import { z } from 'zod';
import { repoName } from './schema.js';

const login = z.object({ login: z.string().default('') }).nullable().optional();

/** One issue as `gh issue list --json` gives it. Only the fields triage reads. */
export const ghIssueSchema = z.object({
  number: z.number().int().positive(),
  title: z.string(),
  body: z.string().nullable().default(''),
  labels: z.array(z.object({ name: z.string() })).default([]),
  author: login,
  createdAt: z.string(),
  updatedAt: z.iso.datetime({ offset: true }),
  comments: z.array(z.object({ body: z.string().nullable().default(''), author: login })).default([]),
});
export type GhIssue = z.infer<typeof ghIssueSchema>;

/**
 * All MIND does on GitHub, behind one port. The first two read. The last two write, and only `act` and `settle` ever
 * call them, after the user's yes. Tests give a fake; the real one is `gh`.
 */
export interface GitHub {
  listIssues(repo: string, limit: number): Promise<GhIssue[]>;
  listLabels(repo: string): Promise<string[]>;
  addLabels(repo: string, number: number, labels: readonly string[]): Promise<void>;
  comment(repo: string, number: number, body: string): Promise<void>;
}

/** Runs `gh` with these arguments and returns its stdout. Rejects with gh's own message when it fails. */
export type GhExec = (args: string[]) => Promise<string>;

export const defaultGhExec: GhExec = (args) =>
  new Promise((resolve, reject) => {
    execFile('gh', args, { timeout: 90_000, maxBuffer: 64 * 1024 * 1024, env: { ...process.env, GH_PROMPT_DISABLED: '1', NO_COLOR: '1' } }, (err, stdout, stderr) => {
      if (err === null) return resolve(stdout);
      const missing = (err as NodeJS.ErrnoException).code === 'ENOENT';
      const why = missing ? 'the gh CLI is not installed' : ((stderr.trim() || err.message).split('\n')[0] ?? 'gh failed');
      reject(new Error(`gh ${args.slice(0, 2).join(' ')} failed: ${why}`));
    });
  });

const checked = (repo: string): string => {
  if (!repoName.safeParse(repo).success) throw new Error(`"${repo}" is not a GitHub repository name (owner/name).`);
  return repo;
};

/** The `gh` implementation. Arguments are a fixed array, so nothing from an issue reaches a shell. */
export function ghCli(exec: GhExec = defaultGhExec): GitHub {
  return {
    async listIssues(repo, limit) {
      const out = await exec(['issue', 'list', '--repo', checked(repo), '--state', 'open', '--json', 'number,title,body,labels,author,createdAt,updatedAt,comments', '--limit', String(limit)]);
      const raw: unknown = JSON.parse(out === '' ? '[]' : out);
      if (!Array.isArray(raw)) throw new Error(`gh issue list for ${repo} did not return a list.`);
      // One odd issue costs only itself.
      return raw.flatMap((r): GhIssue[] => {
        const p = ghIssueSchema.safeParse(r);
        return p.success ? [p.data] : [];
      });
    },
    async listLabels(repo) {
      const out = await exec(['label', 'list', '--repo', checked(repo), '--json', 'name', '--limit', '200']);
      const parsed = z.array(z.object({ name: z.string() })).safeParse(JSON.parse(out === '' ? '[]' : out));
      return parsed.success ? parsed.data.map((l) => l.name) : [];
    },
    async addLabels(repo, number, labels) {
      if (labels.length === 0) return;
      await exec(['issue', 'edit', String(number), '--repo', checked(repo), ...labels.flatMap((l) => ['--add-label', l])]);
    },
    async comment(repo, number, body) {
      await exec(['issue', 'comment', String(number), '--repo', checked(repo), '--body', body]);
    },
  };
}
