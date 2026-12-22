import { mkdir, realpath, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { AgentRun, AgentRunner, RunHandle } from '../runner.js';
import { agentEnv, runAgentProcess, sandboxObject } from './claude.js';

/** What `openhands/driver.py` reads to run one agent. */
export interface OpenHandsSpec {
  cwd: string;
  jobDir: string;
  promptFile: string;
  /** Where the driver keeps the Claude Code session id it was given, so a later run can resume it. */
  sessionFile: string;
  /**
   * Where OpenHands keeps a run's own state. Without one it writes a `.openhands` folder into the worktree, and a
   * dirty checkout parks the job. Its parent holds the npm cache for the Claude Code adapter, shared by every job.
   */
  stateDir: string;
  resume: boolean;
  continuation?: string;
  model: string;
  maxBudgetUsd: number;
  tools: string[];
  allow: string[];
  deny: string[];
  sandbox?: Record<string, unknown>;
}

/** The driver's spec for a run. Paths are resolved first because permission rules compare real paths. */
export function openHandsSpec(run: AgentRun, real: { worktree: string; jobDir: string }): OpenHandsSpec {
  const swap = (rule: string): string => rule.split(run.cwd).join(real.worktree).split(run.jobDir).join(real.jobDir);
  return {
    cwd: real.worktree,
    jobDir: real.jobDir,
    promptFile: run.promptFile,
    sessionFile: `${run.logFile}.session`,
    stateDir: join(real.jobDir, '..', '..', 'openhands', `${run.jobId}-${run.agentId}-${run.attempt}-${Date.now()}`),
    resume: run.session.resume,
    ...(run.session.resume && run.continuation !== undefined ? { continuation: run.continuation } : {}),
    model: run.model,
    maxBudgetUsd: run.maxBudgetUsd,
    tools: [...run.scope.tools],
    allow: run.scope.allow.map(swap),
    deny: run.scope.deny.map(swap),
    ...(run.sandbox === undefined ? {} : { sandbox: sandboxObject(run.sandbox, swap) }),
  };
}

export interface OpenHandsRunnerOptions {
  /** A Python that has `openhands-sdk` installed. Defaults to `$MIND_OPENHANDS_PYTHON`. */
  python?: string;
  driver?: string;
  env?: NodeJS.ProcessEnv;
}

/**
 * Runs an agent through the OpenHands SDK, which hands the coding to Claude Code over the Agent Client Protocol.
 * The driver gives the session the same tool rules, sandbox, spending cap and directories the Claude runner passes as
 * arguments, and refuses whatever those rules do not allow. The agent's environment is the Claude runner's: no forge
 * tokens, pushes blocked.
 */
export function createOpenHandsRunner(opts: OpenHandsRunnerOptions = {}): AgentRunner {
  const env = opts.env ?? process.env;
  const driver = opts.driver ?? env['MIND_OPENHANDS_DRIVER'];
  return {
    id: 'openhands',
    async start(run: AgentRun): Promise<RunHandle> {
      const python = opts.python ?? env['MIND_OPENHANDS_PYTHON'];
      if (python === undefined || python === '') throw new Error('The openhands runner needs a Python with openhands-sdk installed. Set MIND_OPENHANDS_PYTHON to it.');
      if (driver === undefined) throw new Error('The openhands runner needs its driver. Set MIND_OPENHANDS_DRIVER to services/harness/openhands/driver.py.');
      const real = { worktree: await realpath(run.cwd), jobDir: await realpath(run.jobDir) };
      const specFile = `${run.logFile}.spec.json`;
      await mkdir(dirname(specFile), { recursive: true });
      await writeFile(specFile, JSON.stringify(openHandsSpec(run, real), null, 2));
      return runAgentProcess(run, { bin: python, args: [driver, specFile], cwd: real.worktree, env: agentEnv(env, run.agentId) });
    },
  };
}
