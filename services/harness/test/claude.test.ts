import { execFileSync, spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { agentEnv, claudeArgs, createClaudeRunner, pushBlockEnv, readResultLine, runCost, sessionTotal, SIGNED_OUT } from '../src/runners/claude.js';
import { claudeToolRules, defaultPolicy } from '@openclaw-mind/policy';
import type { AgentRun, RunResult } from '../src/runner.js';
import { runShell } from '../src/verify.js';
import { fixture, git } from './helpers.js';

const scope = (role: string, team = false) => claudeToolRules(defaultPolicy(), role, '/w/wt', { jobDir: '/h/jobs/j1', deliverables: ['/h/jobs/j1/plan.md'], team });

describe('claude arguments', () => {
  const run: AgentRun = {
    jobId: 'j1', agentId: 'builder', role: 'builder', phase: 'build', attempt: 1, round: 0, title: 't', cwd: '/w/wt', jobDir: '/h/jobs/j1', promptFile: '/p', logFile: '/l', pidFile: '/pid',
    model: 'claude-sonnet-5-5', timeoutMs: 1000, maxBudgetUsd: 2, scope: scope('builder'), session: { id: '11111111-1111-4111-8111-111111111111', resume: false }, deliverables: [],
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
    expect(args).not.toContain('--no-session-persistence');
    expect(at('--session-id')).toBe('11111111-1111-4111-8111-111111111111');
  });
  it('names the session after the job and agent so it reads well in OpenClaw\'s Claude Code session list', () => {
    const args = claudeArgs({ ...run, title: 'Fix login' }, { worktree: '/real/wt', jobDir: '/real/jobs/j1' });
    expect(args[args.indexOf('--name') + 1]).toBe('MIND: Fix login (builder)');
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
    // Claude Code 2.1.358 with no login, on Linux.
    expect(readResultLine('{"type":"result","subtype":"success","is_error":true,"api_error":"no_credential","result":"Not logged in \u00b7 Please run /login"}')?.error).toBe(SIGNED_OUT);
    expect(readResultLine('{"type":"result","is_error":true,"result":"API Error: 529 Overloaded\\nmore"}')?.error).toBe('API Error: 529 Overloaded');
    expect(readResultLine('{"type":"result","is_error":false,"result":"All done."}')?.error).toBeUndefined();
    expect(readResultLine('{"duration_ms":5,"total_cost_usd":0.1,"is_error":false,"type":"result"}\n')).toEqual({ costUsd: 0.1, isError: false });
    expect(readResultLine('nothing')).toBeUndefined();
  });
  it('reads token usage, summing fresh input, cache writes and cache reads', () => {
    const line = JSON.stringify({ type: 'result', is_error: false, total_cost_usd: 0.3, usage: { input_tokens: 10, cache_creation_input_tokens: 200, cache_read_input_tokens: 3000, output_tokens: 45 } });
    expect(readResultLine(line)).toEqual({ costUsd: 0.3, isError: false, inputTokens: 3210, outputTokens: 45 });
  });
  it('reads the tool calls Claude Code refused, naming the command or the file', () => {
    const denials = [
      { tool_name: 'Bash', tool_use_id: 'a', tool_input: { command: 'pnpm add left-pad' } },
      { tool_name: 'Write', tool_use_id: 'b', tool_input: { file_path: '/etc/hosts', content: 'x' } },
      { tool_name: 'WebFetch', tool_use_id: 'c', tool_input: {} },
    ];
    expect(readResultLine(JSON.stringify({ type: 'result', is_error: false, permission_denials: denials }))?.denials).toEqual([
      { tool: 'Bash', target: 'pnpm add left-pad' },
      { tool: 'Write', target: '/etc/hosts' },
      { tool: 'WebFetch', target: '' },
    ]);
  });
});

describe('resuming and confinement', () => {
  const base: AgentRun = {
    jobId: 'j1', agentId: 'builder', role: 'builder', phase: 'build', attempt: 2, round: 0, title: 't', cwd: '/w/wt', jobDir: '/h/jobs/j1', promptFile: '/p', logFile: '/l', pidFile: '/pid',
    model: 'claude-sonnet-5-5', timeoutMs: 1000, maxBudgetUsd: 2, scope: scope('builder'), session: { id: 'sess-9', resume: true }, continuation: 'carry on', deliverables: [],
  };
  const real = { worktree: '/real/wt', jobDir: '/real/jobs/j1' };

  it('continues a stopped session with --resume instead of starting one', () => {
    const args = claudeArgs(base, real);
    expect(args[args.indexOf('--resume') + 1]).toBe('sess-9');
    expect(args).not.toContain('--session-id');
  });

  it('adds no sandbox unless the run has a plan', () => {
    expect(claudeArgs(base, real)).not.toContain('--settings');
  });

  it('passes the sandbox as settings: confined writes, the allow list still deciding, no way out, network from policy', () => {
    const plan = { allowWrite: ['/repo/.git/objects', '/repo/.git/worktrees/wt'], denyWrite: ['/h/jobs/j1/job.json', '/h/jobs/j1/logs'], allowedDomains: ['registry.npmjs.org'] };
    const args = claudeArgs({ ...base, sandbox: plan }, real);
    const settings = JSON.parse(args[args.indexOf('--settings') + 1] as string) as { sandbox: Record<string, unknown> };
    expect(settings.sandbox).toEqual({
      enabled: true,
      failIfUnavailable: true,
      autoAllowBashIfSandboxed: false,
      allowUnsandboxedCommands: false,
      filesystem: { allowWrite: ['/repo/.git/objects', '/repo/.git/worktrees/wt'], denyWrite: ['/real/jobs/j1/job.json', '/real/jobs/j1/logs'] },
      network: { allowedDomains: ['registry.npmjs.org'] },
    });
  });

  it('hides the files a plan names from the shell', () => {
    const args = claudeArgs({ ...base, sandbox: { allowWrite: [], denyWrite: [], denyRead: ['/h/.m2/settings.xml'], allowedDomains: [] } }, real);
    expect(JSON.parse(args[args.indexOf('--settings') + 1] as string)).toMatchObject({ sandbox: { filesystem: { denyRead: ['/h/.m2/settings.xml'] } } });
  });

  it('reads the turns, and whether Claude Code stopped the run at its spending cap', () => {
    expect(readResultLine('{"type":"result","subtype":"error_max_budget_usd","is_error":true,"total_cost_usd":5.01,"num_turns":12}')).toEqual({ isError: true, costUsd: 5.01, turns: 12, budgetHit: true });
    expect(readResultLine('{"type":"result","subtype":"success","is_error":false,"num_turns":4}')).toEqual({ isError: false, turns: 4 });
  });
});

describe('what a run cost', () => {
  const init = (fields: object): string => JSON.stringify({ type: 'system', subtype: 'init', ...fields });
  const result = (cost: number): string => JSON.stringify({ type: 'result', is_error: false, total_cost_usd: cost });

  it('counts only what a resumed run added to its session, also after a log that names none', () => {
    for (const first of [{ session_id: 'a' }, {}]) {
      const before = [init(first), result(0.71), init(first), result(0.76), ''].join('\n');
      expect(sessionTotal(before)).toBe(0.76);
      expect(runCost(before, [init({ session_id: 'a' }), result(2.53)].join('\n'))).toBeCloseTo(1.77, 6);
    }
  });
  it('counts a new session in full, also when it costs more than the one before it', () => {
    expect(runCost([init({ session_id: 'a' }), result(0.2)].join('\n'), [init({ session_id: 'b' }), result(0.9)].join('\n'))).toBe(0.9);
    expect(runCost(result(0.9), result(0.2))).toBe(0.2);
  });
  it('has no cost for a run that ended before it could report one', () => {
    expect(runCost(result(0.9), init({ session_id: 'a' }))).toBeUndefined();
  });
});

describe('a run', () => {
  /** A stand-in for `claude`: makes a file, records its environment and prints a result. */
  async function fakeRun(): Promise<(resultLine: string, exit?: number) => Promise<RunResult & { dir: string }>> {
    const dir = await mkdtemp(join(tmpdir(), "mind it's-"));
    const [wt, jobDir] = [join(dir, 'wt'), join(dir, 'job')];
    await mkdir(wt);
    await mkdir(jobDir);
    await writeFile(join(jobDir, 'prompt.md'), 'do it');
    const run: AgentRun = {
      jobId: 'j1', agentId: 'builder', role: 'builder', phase: 'build', attempt: 1, round: 0, title: 't', model: 'm', maxBudgetUsd: 2, scope: scope('builder'), deliverables: [], timeoutMs: 10_000,
      cwd: wt, jobDir, promptFile: join(jobDir, 'prompt.md'), logFile: join(jobDir, 'logs', 'builder.log'), pidFile: join(jobDir, 'logs', 'builder.pid'), session: { id: 'a', resume: false },
    };
    return async (resultLine, exit = 0) => {
      const bin = join(dir, 'claude');
      await writeFile(bin, `#!/bin/sh\nenv > ../env.txt\nrm -f built.jar\ntouch built.jar\necho '{"type":"system","subtype":"init","session_id":"a","model":"m"}'\necho '${resultLine}'\nexit ${exit}\n`, { mode: 0o755 });
      const handle = await createClaudeRunner(bin, { PATH: process.env['PATH'], GH_TOKEN: 'secret' }).start(run);
      return { ...(await handle.done), dir };
    };
  }

  it('makes files a container can read, whatever umask the service that started the job has', async () => {
    const start = await fakeRun();
    const old = process.umask(0o077);
    try {
      const r = await start('{"type":"result","is_error":false,"total_cost_usd":0.25,"num_turns":3}');
      expect(r).toMatchObject({ code: 0, model: 'm', costUsd: 0.25, turns: 3 });
      expect((await stat(join(r.dir, 'wt', 'built.jar'))).mode & 0o777).toBe(0o644);
      expect(await readFile(join(r.dir, 'env.txt'), 'utf8')).not.toContain('GH_TOKEN');
      expect((await runShell({ command: 'umask', cwd: r.dir, env: {}, timeoutMs: 5000 })).stdout.trim()).toMatch(/^0*22$/);
    } finally {
      process.umask(old);
    }
  });

  it('charges a second attempt for its own work, and reports nothing from the first when it is cut short', async () => {
    const start = await fakeRun();
    expect(await start('{"type":"result","is_error":false,"total_cost_usd":0.75,"permission_denials":[{"tool_name":"Bash","tool_input":{"command":"x"}}]}')).toMatchObject({ costUsd: 0.75 });
    expect(await start('{"type":"result","is_error":false,"total_cost_usd":1}')).toMatchObject({ costUsd: 0.25 });
    const cut = await start('stopped', 143);
    expect(cut).toMatchObject({ code: 143 });
    expect(cut.costUsd).toBeUndefined();
    expect(cut.denials).toBeUndefined();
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
