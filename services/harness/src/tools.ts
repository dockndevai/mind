import { join } from 'node:path';

/** What an agent may use. `tools` is the built-in set offered; `allow` and `deny` are permission rules. */
export interface ToolScope {
  tools: string[];
  allow: string[];
  deny: string[];
}

export interface ScopeInput {
  role: string;
  /** Absolute, symlinks resolved, because permission rules compare real paths. */
  worktree: string;
  jobDir: string;
  /** Files in the job directory this agent writes. */
  deliverables: readonly string[];
  /** The agent is on a team and may append to the bus. */
  team: boolean;
}

/** A command and anything after it: `Bash(git status)` and `Bash(git status *)`. */
const cmd = (c: string): string[] => [`Bash(${c})`, `Bash(${c} *)`];
const edit = (path: string): string => `Edit(/${path})`;

const GIT_READ = ['git status', 'git diff', 'git log', 'git show', 'git ls-files', 'git rev-parse', 'git blame', 'git branch --show-current', 'git grep'];
const GIT_WRITE = ['git add', 'git commit', 'git rm', 'git mv', 'git restore'];
const SEARCH = ['ls', 'pwd', 'rg', 'grep', 'find', 'head', 'tail', 'wc', 'diff'];
/** Ordinary development commands: run the project's tests and builds. */
const DEV = ['npm', 'pnpm', 'yarn', 'npx', 'node', 'tsc', 'vitest', 'jest', 'python', 'python3', 'pytest', 'make', 'cargo', 'go', 'mkdir'];
/** Never allowed, whatever else matches. Git's own side is also blocked in the environment (see claude runner). */
const DENIED_BASH = [
  'git push', 'git merge', 'git rebase', 'git reset', 'git clean', 'git worktree', 'git remote', 'git config', 'git fetch', 'git pull', 'git clone',
  'git branch -D', 'git branch -d', 'git branch --delete', 'git tag', 'git update-ref', 'git checkout', 'git switch',
  'gh', 'curl', 'wget', 'ssh', 'scp', 'sudo', 'rm', 'rmdir', 'kill', 'pkill', 'docker', 'open',
];

/** Roles that only read the code and write their own review file. Everything else works in a checkout. */
const REVIEW_ONLY = new Set(['planner', 'plan-reviewer', 'reviewer']);
/** Review-only roles that may still run the project's tests. */
const RUNS_TESTS = new Set(['reviewer']);

/**
 * The tool set for one agent. Edits are limited by path: the agent's own deliverable, its worktree when
 * its job is to change code, and the bus. Nothing can write `job.json`, `notes.md`, prompts or logs.
 * A shell command is not confined by these rules, so the environment blocks pushing as well.
 */
export function toolScope(input: ScopeInput): ToolScope {
  const reviewOnly = REVIEW_ONLY.has(input.role);
  const shell = [...GIT_READ, ...SEARCH, ...(reviewOnly ? [] : GIT_WRITE), ...(reviewOnly && !RUNS_TESTS.has(input.role) ? [] : DEV)];
  const allow = ['Read', 'Glob', 'Grep', ...input.deliverables.map(edit), ...(reviewOnly ? [] : [edit(`${input.worktree}/**`)]), ...(input.team ? [edit(join(input.jobDir, 'a2a', '**'))] : []), ...shell.flatMap(cmd)];
  const deny = [
    ...['job.json', 'notes.md', 'agents/**', 'logs/**'].map((f) => edit(join(input.jobDir, f))),
    ...DENIED_BASH.flatMap(cmd),
  ];
  return { tools: ['Read', 'Glob', 'Grep', 'Write', ...(reviewOnly ? [] : ['Edit']), 'Bash'], allow, deny };
}
