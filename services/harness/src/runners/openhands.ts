import { mkdir, realpath, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { ensureDesk, openHandsPaths, openHandsReady } from '../openhands-desk.js';
import type { AgentRun, AgentRunner, RunHandle } from '../runner.js';
import { agentEnv, runAgentProcess, sandboxObject } from './claude.js';

/** What `openhands/driver.py` reads to run one agent. */
export interface OpenHandsSpec {
  job: string;
  agent: string;
  /** The board the run is shown on. */
  project: string;
  title: string;
  cwd: string;
  jobDir: string;
  promptFile: string;
  /** Where the driver keeps the Claude Code session id it was given, so a later run can resume it. */
  sessionFile: string;
  /** Where the driver writes the address the run can be watched at. */
  viewFile: string;
  /**
   * Where OpenHands keeps a run's own state when the desk cannot be reached. Without one it writes a `.openhands`
   * folder into the worktree, and a dirty checkout parks the job.
   */
  stateDir: string;
  deskFile: string;
  /** The command that speaks to Claude Code. */
  adapter: string[];
  resume: boolean;
  continuation?: string;
  model: string;
  maxBudgetUsd: number;
  timeoutSeconds: number;
  tools: string[];
  allow: string[];
  deny: string[];
  sandbox?: Record<string, unknown>;
}

/** The MIND home a job belongs to: its directory is `<home>/state/jobs/<id>`. */
const homeOf = (jobDir: string): string => join(jobDir, '..', '..', '..');

/** The driver's spec for a run. Paths are resolved first because permission rules compare real paths. */
export function openHandsSpec(run: AgentRun, real: { worktree: string; jobDir: string }, node: string = process.execPath): OpenHandsSpec {
  const swap = (rule: string): string => rule.split(run.cwd).join(real.worktree).split(run.jobDir).join(real.jobDir);
  const files = openHandsPaths(homeOf(real.jobDir));
  return {
    job: run.jobId,
    agent: run.agentId,
    project: run.project ?? 'mind',
    // The agent first: the screen cuts long titles off.
    title: `${run.agentId}: ${run.title}`,
    cwd: real.worktree,
    jobDir: real.jobDir,
    promptFile: run.promptFile,
    sessionFile: `${run.logFile}.session`,
    viewFile: `${run.logFile}.view`,
    stateDir: join(real.jobDir, '..', '..', 'openhands', `${run.jobId}-${run.agentId}-${run.attempt}-${Date.now()}`),
    deskFile: files.deskFile,
    adapter: [node, files.adapterEntry],
    resume: run.session.resume,
    ...(run.session.resume && run.continuation !== undefined ? { continuation: run.continuation } : {}),
    model: run.model,
    maxBudgetUsd: run.maxBudgetUsd,
    timeoutSeconds: Math.ceil(run.timeoutMs / 1000),
    tools: [...run.scope.tools],
    allow: run.scope.allow.map(swap),
    deny: run.scope.deny.map(swap),
    ...(run.sandbox === undefined ? {} : { sandbox: sandboxObject(run.sandbox, swap) }),
  };
}

export interface OpenHandsRunnerOptions {
  /** The Python to run the driver with. Defaults to the one setup installed in the job's MIND home. */
  python?: string;
  driver?: string;
  env?: NodeJS.ProcessEnv;
}

/**
 * Runs an agent through OpenHands, which hands the coding to Claude Code over the Agent Client Protocol and shows it on
 * the desk (ADR-0021). The driver gives the session the same tool rules, sandbox, spending cap and directories the
 * Claude runner passes as arguments, and refuses whatever those rules do not allow. The agent's environment is the
 * Claude runner's: no forge tokens, pushes blocked.
 */
export function createOpenHandsRunner(opts: OpenHandsRunnerOptions = {}): AgentRunner {
  const env = opts.env ?? process.env;
  return {
    id: 'openhands',
    async start(run: AgentRun): Promise<RunHandle> {
      const driver = opts.driver ?? env['MIND_OPENHANDS_DRIVER'];
      if (driver === undefined) throw new Error('The openhands runner needs its driver. Set MIND_OPENHANDS_DRIVER to services/harness/openhands/driver.py.');
      const real = { worktree: await realpath(run.cwd), jobDir: await realpath(run.jobDir) };
      const home = homeOf(real.jobDir);
      if (opts.python === undefined && !(await openHandsReady(home))) throw new Error(`OpenHands is not installed in ${home}. Run \`mind setup\` to install it.`);
      const specFile = `${run.logFile}.spec.json`;
      await mkdir(dirname(specFile), { recursive: true });
      await writeFile(specFile, JSON.stringify(openHandsSpec(run, real), null, 2));
      await ensureDesk(home, driver, env);
      return runAgentProcess(run, { bin: opts.python ?? openHandsPaths(home).python, args: [driver, specFile], cwd: real.worktree, env: { ...agentEnv(env, run.agentId), ...run.env } });
    },
  };
}
