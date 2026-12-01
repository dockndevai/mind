import { execFileSync, spawnSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { agentEnv, claudeArgs, pushBlockEnv, readResultLine } from '../src/runners/claude.js';
import { toolScope } from '../src/tools.js';
import type { AgentRun } from '../src/runner.js';
import { fixture, git } from './helpers.js';

const scope = (role: string, team = false) => toolScope({ role, worktree: '/w/wt', jobDir: '/h/jobs/j1', deliverables: ['/h/jobs/j1/plan.md'], team });

describe('tool scope', () => {
  it('lets a builder edit its worktree and run tests, but not push, merge or touch job state', () => {
    const s = scope('builder', true);
    expect(s.tools).toEqual(['Read', 'Glob', 'Grep', 'Write', 'Edit', 'Bash']);
    expect(s.allow).toEqual(expect.arrayContaining(['Edit(//w/wt/**)', 'Edit(//h/jobs/j1/a2a/**)', 'Bash(git commit)', 'Bash(git commit *)', 'Bash(npm test *)'.replace('npm test', 'npm'), 'Bash(pnpm *)']));
    expect(s.deny).toEqual(expect.arrayContaining(['Edit(//h/jobs/j1/job.json)', 'Edit(//h/jobs/j1/notes.md)', 'Bash(git push *)', 'Bash(git merge *)', 'Bash(gh *)', 'Bash(rm *)', 'Bash(git branch -D *)']));
    expect(s.allow.some((r) => r.startsWith('Bash(git push'))).toBe(false);
  });
  it('lets a planner write only its own deliverable', () => {
    const s = scope('planner');
    expect(s.tools).not.toContain('Edit');
    expect(s.allow.filter((r) => r.startsWith('Edit('))).toEqual(['Edit(//h/jobs/j1/plan.md)']);
    expect(s.allow).not.toContain('Bash(npm)');
  });
  it('lets a reviewer run tests but not change the code', () => {
    const s = scope('reviewer');
    expect(s.allow).toContain('Bash(npm)');
    expect(s.allow.filter((r) => r.startsWith('Edit(')).every((r) => r.includes('plan.md'))).toBe(true);
  });
});

describe('claude arguments', () => {
  const run: AgentRun = {
    jobId: 'j1', agentId: 'builder', role: 'builder', phase: 'build', attempt: 1, round: 0, title: 't', cwd: '/w/wt', jobDir: '/h/jobs/j1', promptFile: '/p', logFile: '/l', pidFile: '/pid',
    model: 'claude-sonnet-5-5', timeoutMs: 1000, maxBudgetUsd: 2, scope: scope('builder'), deliverables: [],
  };
  it('runs non-interactively in dontAsk mode with the tier model, a budget, and nobody to ask', () => {
    const args = claudeArgs(run, { worktree: '/real/wt', jobDir: '/real/jobs/j1' });
    expect(args.slice(0, 3)).toEqual(['-p', '--output-format', 'stream-json']);
    const at = (flag: string): string | undefined => args[args.indexOf(flag) + 1];
    expect(at('--model')).toBe('claude-sonnet-5-5');
    expect(at('--permission-mode')).toBe('dontAsk');
    expect(at('--permission-prompts')).toBe('none');
    expect(at('--max-budget-usd')).toBe('2');
    expect(at('--add-dir')).toBe('/real/jobs/j1');
    expect(args).toContain('--safe-mode');
    expect(args).toContain('--no-session-persistence');
  });
  it('resolves the worktree and job paths inside permission rules to their real locations', () => {
    const args = claudeArgs(run, { worktree: '/real/wt', jobDir: '/real/jobs/j1' });
    expect(args).toContain('Edit(//real/wt/**)');
    expect(args).toContain('Edit(//real/jobs/j1/job.json)');
    expect(args.some((a) => a.includes('/w/wt'))).toBe(false);
  });
  it('reads cost and error from the final result line', () => {
    expect(readResultLine('{"type":"system"}\n{"type":"result","is_error":false,"total_cost_usd":0.42}\n')).toEqual({ costUsd: 0.42, isError: false });
    expect(readResultLine('{"type":"result","is_error":true}\n')).toEqual({ isError: true });
    expect(readResultLine('{"duration_ms":5,"total_cost_usd":0.1,"is_error":false,"type":"result"}\n')).toEqual({ costUsd: 0.1, isError: false });
    expect(readResultLine('nothing')).toBeUndefined();
  });
});

describe('environment', () => {
  it('withholds forge tokens, names the agent on its commits, and turns prompts off', () => {
    const env = agentEnv({ PATH: '/bin', GH_TOKEN: 'x', GITHUB_TOKEN: 'y', HOME: '/h' }, 'builder');
    expect(env['GH_TOKEN']).toBeUndefined();
    expect(env['GITHUB_TOKEN']).toBeUndefined();
    expect(env['PATH']).toBe('/bin');
    expect(env['GIT_AUTHOR_NAME']).toBe('builder (MIND)');
    expect(env['GIT_TERMINAL_PROMPT']).toBe('0');
  });

  it('makes git push fail for any remote while fetch and commit still work', async () => {
    const { root, repo } = await fixture();
    const bare = join(root, 'remote.git');
    await mkdir(bare);
    execFileSync('git', ['init', '--bare', '-q', bare]);
    git(repo, 'remote', 'add', 'origin', bare);
    await writeFile(join(repo, 'x.txt'), 'x');
    git(repo, 'add', '.');
    git(repo, 'commit', '-q', '-m', 'x');
    const env = { ...process.env, ...pushBlockEnv() };
    const blocked = spawnSync('git', ['push', 'origin', 'main'], { cwd: repo, env, encoding: 'utf8' });
    expect(blocked.status).not.toBe(0);
    expect(blocked.stderr).toMatch(/mind-push-blocked|remote helper/);
    expect(git(bare, 'branch', '--list')).toBe('');
    const blockedUrl = spawnSync('git', ['push', `file://${bare}`, 'main'], { cwd: repo, env, encoding: 'utf8' });
    expect(blockedUrl.status).not.toBe(0);
    expect(spawnSync('git', ['fetch', 'origin'], { cwd: repo, env, encoding: 'utf8' }).status).toBe(0);
    // control: without the block the same push works
    expect(spawnSync('git', ['push', 'origin', 'main'], { cwd: repo, encoding: 'utf8' }).status).toBe(0);
  });
});
