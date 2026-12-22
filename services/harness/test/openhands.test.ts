import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { claudeToolRules, defaultPolicy } from '@openclaw-mind/policy';
import type { AgentRun } from '../src/runner.js';
import { createOpenHandsRunner, openHandsSpec } from '../src/runners/openhands.js';

const scope = claudeToolRules(defaultPolicy(), 'builder', '/w/wt', { jobDir: '/h/jobs/j1', deliverables: ['/h/jobs/j1/plan.md'], team: false });
const base: AgentRun = {
  jobId: 'j1', agentId: 'builder', role: 'builder', phase: 'build', attempt: 1, round: 0, title: 't', cwd: '/w/wt', jobDir: '/h/jobs/j1', promptFile: '/p', logFile: '/l/builder.log', pidFile: '/l/builder.pid',
  model: 'claude-sonnet-5-5', timeoutMs: 10_000, maxBudgetUsd: 2, scope, session: { id: '11111111-1111-4111-8111-111111111111', resume: false }, deliverables: [],
};

describe('what the OpenHands driver is told', () => {
  it('gets the job\'s own tool rules, model and spending cap, with paths resolved to their real locations', () => {
    const spec = openHandsSpec(base, { worktree: '/real/wt', jobDir: '/real/jobs/j1' });
    expect(spec).toMatchObject({ cwd: '/real/wt', jobDir: '/real/jobs/j1', model: 'claude-sonnet-5-5', maxBudgetUsd: 2, resume: false });
    expect(spec.tools).toEqual(scope.tools);
    expect(spec.allow).toContain('Edit(//real/wt/**)');
    expect(spec.deny.length).toBe(scope.deny.length);
    expect(JSON.stringify(spec)).not.toContain('/w/wt');
    expect(spec.sandbox).toBeUndefined();
  });

  it('keeps OpenHands\' own state under MIND home, never in the worktree, where it would make the checkout dirty', () => {
    const spec = openHandsSpec(base, { worktree: '/real/wt', jobDir: '/home/state/jobs/j1' });
    expect(spec.stateDir.startsWith('/home/state/openhands/j1-builder-1-')).toBe(true);
  });

  it('gets the sandbox plan as Claude Code settings: confined writes, no way out, network from policy', () => {
    const spec = openHandsSpec({ ...base, sandbox: { allowWrite: ['/w/wt', '/h/jobs/j1'], denyWrite: ['/h/jobs/j1/job.json'], allowedDomains: ['registry.npmjs.org'] } }, { worktree: '/real/wt', jobDir: '/real/jobs/j1' });
    expect(spec.sandbox).toEqual({
      sandbox: {
        enabled: true,
        failIfUnavailable: true,
        autoAllowBashIfSandboxed: false,
        allowUnsandboxedCommands: false,
        filesystem: { allowWrite: ['/real/wt', '/real/jobs/j1'], denyWrite: ['/real/jobs/j1/job.json'] },
        network: { allowedDomains: ['registry.npmjs.org'] },
      },
    });
  });

  it('resumes the session a stopped run left, with only what to tell it', () => {
    const spec = openHandsSpec({ ...base, session: { ...base.session, resume: true }, continuation: 'carry on' }, { worktree: '/real/wt', jobDir: '/real/jobs/j1' });
    expect(spec).toMatchObject({ resume: true, continuation: 'carry on', sessionFile: '/l/builder.log.session' });
  });
});

describe('an OpenHands run', () => {
  /** A stand-in for Python: prints what the driver would, and records the environment it was given. */
  async function fakeRun(resultLine: string, exit = 0): Promise<{ run: AgentRun; python: string; dir: string }> {
    const dir = await mkdtemp(join(tmpdir(), 'mind-oh-'));
    const [wt, jobDir] = [join(dir, 'wt'), join(dir, 'job')];
    await mkdir(wt);
    await mkdir(jobDir);
    await writeFile(join(jobDir, 'prompt.md'), 'do it');
    const python = join(dir, 'python');
    await writeFile(python, `#!/bin/sh\nenv > "${dir}/env.txt"\necho "$2" > "${dir}/spec-path.txt"\necho '{"type":"system","subtype":"init","model":"claude-sonnet-5-5"}'\necho '${resultLine}'\nexit ${exit}\n`, { mode: 0o755 });
    const run = { ...base, cwd: wt, jobDir, promptFile: join(jobDir, 'prompt.md'), logFile: join(jobDir, 'logs', 'builder.log'), pidFile: join(jobDir, 'logs', 'builder.pid') };
    return { run, python, dir };
  }

  it('reports cost, tokens, turns and the tool calls that were refused, and withholds forge tokens from the agent', async () => {
    const { run, python, dir } = await fakeRun('{"type":"result","subtype":"success","is_error":false,"total_cost_usd":0.25,"num_turns":3,"usage":{"input_tokens":10,"cache_read_input_tokens":90,"output_tokens":7},"permission_denials":[{"tool_name":"Bash","tool_input":{"command":"git push"}}]}');
    const handle = await createOpenHandsRunner({ python, driver: '/driver.py', env: { PATH: process.env['PATH'], GH_TOKEN: 'secret' } }).start(run);
    expect(await handle.done).toEqual({ code: 0, timedOut: false, model: 'claude-sonnet-5-5', costUsd: 0.25, inputTokens: 100, outputTokens: 7, turns: 3, denials: [{ tool: 'Bash', target: 'git push' }] });

    const env = await readFile(join(dir, 'env.txt'), 'utf8');
    expect(env).not.toContain('GH_TOKEN');
    expect(env).toContain('GIT_AUTHOR_NAME=builder (MIND)');
    const spec = JSON.parse(await readFile((await readFile(join(dir, 'spec-path.txt'), 'utf8')).trim(), 'utf8')) as { allow: string[]; maxBudgetUsd: number };
    expect(spec.maxBudgetUsd).toBe(2);
    expect(spec.allow.some((rule) => rule.startsWith('Edit('))).toBe(true);
  });

  it('fails the run when the driver says it stopped at the spending cap', async () => {
    const { run, python } = await fakeRun('{"type":"result","subtype":"error_max_budget_usd","is_error":true,"total_cost_usd":2.1}', 1);
    const handle = await createOpenHandsRunner({ python, driver: '/driver.py', env: { PATH: process.env['PATH'] } }).start(run);
    expect(await handle.done).toMatchObject({ code: 1, costUsd: 2.1, budget: 'agent_cost' });
  });

  it('says what is missing when no Python with OpenHands is configured', async () => {
    const { run } = await fakeRun('{}');
    await expect(createOpenHandsRunner({ env: {} }).start(run)).rejects.toThrow(/MIND_OPENHANDS_PYTHON/);
  });
});
