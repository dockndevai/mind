import { spawn } from 'node:child_process';
import { closeSync, openSync } from 'node:fs';
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { AgentRun, AgentRunner, Denial, RunHandle, RunResult } from '../runner.js';
import { redactSecrets } from '../secrets.js';
import { USUAL_UMASK } from '../verify.js';

/** Credentials a coding agent has no business holding. */
const WITHHELD = ['GH_TOKEN', 'GITHUB_TOKEN', 'GITLAB_TOKEN', 'GH_ENTERPRISE_TOKEN', 'NPM_TOKEN', 'NODE_AUTH_TOKEN'];
const GRACE_MS = 10_000;

/**
 * Git config handed to the agent through the environment: every URL a push could use is rewritten to a
 * protocol that does not exist, so `git push` fails whatever the agent types. Fetching is unaffected.
 */
export function pushBlockEnv(): Record<string, string> {
  const prefixes = ['https://', 'http://', 'ssh://', 'git://', 'git@', 'file://', '/'];
  const env: Record<string, string> = { GIT_CONFIG_COUNT: String(prefixes.length) };
  prefixes.forEach((p, i) => {
    env[`GIT_CONFIG_KEY_${i}`] = 'url.mind-push-blocked://.pushInsteadOf';
    env[`GIT_CONFIG_VALUE_${i}`] = p;
  });
  return env;
}

/** The process environment an agent gets: no forge tokens, a name on its commits, pushes blocked, no prompts. */
export function agentEnv(base: NodeJS.ProcessEnv, agentId: string): Record<string, string> {
  const kept = Object.fromEntries(Object.entries(base).filter((e): e is [string, string] => e[1] !== undefined && !WITHHELD.includes(e[0])));
  return {
    ...kept,
    ...pushBlockEnv(),
    GIT_TERMINAL_PROMPT: '0',
    GIT_AUTHOR_NAME: `${agentId} (MIND)`,
    GIT_AUTHOR_EMAIL: `${agentId}@mind.local`,
    GIT_COMMITTER_NAME: `${agentId} (MIND)`,
    GIT_COMMITTER_EMAIL: `${agentId}@mind.local`,
  };
}

/**
 * Claude Code's sandbox settings for a run, passed through `--settings`. `autoAllowBashIfSandboxed` stays off so the
 * allow list from policy still decides what runs, and the sandbox only limits what an allowed command can touch.
 * `allowUnsandboxedCommands` is off so the agent cannot ask for a command to run outside it, and `failIfUnavailable`
 * makes a machine that cannot sandbox fail the run instead of quietly running unconfined.
 */
export function sandboxSettings(plan: NonNullable<AgentRun['sandbox']>, swap: (path: string) => string = (p) => p): string {
  return JSON.stringify(sandboxObject(plan, swap));
}

/** The same settings as an object, for a runner that hands them over as data and not as a `--settings` argument. */
export function sandboxObject(plan: NonNullable<AgentRun['sandbox']>, swap: (path: string) => string = (p) => p): Record<string, unknown> {
  return {
    sandbox: {
      enabled: true,
      failIfUnavailable: true,
      autoAllowBashIfSandboxed: false,
      allowUnsandboxedCommands: false,
      filesystem: { allowWrite: plan.allowWrite.map(swap), denyWrite: plan.denyWrite.map(swap), ...(plan.denyRead === undefined ? {} : { denyRead: plan.denyRead }) },
      network: { allowedDomains: plan.allowedDomains },
    },
  };
}

/** The `claude` arguments for a run. Paths are resolved first because permission rules compare real paths. */
export function claudeArgs(run: AgentRun, real: { worktree: string; jobDir: string }): string[] {
  const swap = (rule: string): string => rule.split(run.cwd).join(real.worktree).split(run.jobDir).join(real.jobDir);
  return [
    '-p',
    '--output-format', 'stream-json',
    '--verbose',
    '--safe-mode',
    // The name is the row's title in OpenClaw's Claude Code session list (ADR-0018).
    '--name', `MIND: ${run.title} (${run.agentId})`,
    ...(run.session.resume ? ['--resume', run.session.id] : ['--session-id', run.session.id]),
    ...(run.sandbox === undefined ? [] : ['--settings', sandboxSettings(run.sandbox, swap)]),
    '--model', run.model,
    '--max-budget-usd', String(run.maxBudgetUsd),
    '--permission-mode', 'dontAsk',
    '--permission-prompts', 'none',
    '--add-dir', real.jobDir,
    '--tools', run.scope.tools.join(','),
    '--allowedTools', ...run.scope.allow.map(swap),
    '--disallowedTools', ...run.scope.deny.map(swap),
  ];
}

/** The model Claude Code says it started the session on: `model` on the `system` `init` line of a stream-json log. */
export function readInitModel(log: string): string | undefined {
  for (const line of log.split('\n')) {
    if (!line.startsWith('{') || !line.includes('"subtype":"init"')) continue;
    try {
      const e = JSON.parse(line) as { type?: unknown; subtype?: unknown; model?: unknown };
      if (e.type === 'system' && e.subtype === 'init' && typeof e.model === 'string' && e.model !== '') return e.model;
    } catch {
      // not a JSON line
    }
  }
  return undefined;
}

/** What the final `result` line of a stream-json log says about the run. */
export interface ResultLine {
  costUsd?: number;
  isError: boolean;
  /** Fresh input, cache writes and cache reads together. */
  inputTokens?: number;
  outputTokens?: number;
  turns?: number;
  /** Claude Code stopped the run at `--max-budget-usd`. */
  budgetHit?: boolean;
  /** Why the run failed, in a line for the user. */
  error?: string;
  denials?: Denial[];
}

const ERROR_CHARS = 200;
/** What to say when Claude Code has no usable login: its own words name a slash command that nobody can type into a job. */
export const SIGNED_OUT = 'Claude Code is not signed in on the machine that runs this job. Run `claude auth login` there first';

/** Why a failed run failed, from its `result` line. Undefined when the line does not say. */
function errorOf(r: { api_error?: unknown; result?: unknown }): string | undefined {
  const text = typeof r.result === 'string' ? (r.result.split('\n').find((l) => l.trim() !== '') ?? '').trim() : '';
  if (r.api_error === 'no_credential' || /^not logged in\b|please run \/login/i.test(text)) return SIGNED_OUT;
  return text === '' ? undefined : redactSecrets(text).slice(0, ERROR_CHARS);
}

const count = (n: unknown): number => (typeof n === 'number' && Number.isFinite(n) && n >= 0 ? Math.round(n) : 0);

function denialsOf(raw: unknown): Denial[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((d: unknown): Denial[] => {
    if (typeof d !== 'object' || d === null) return [];
    const { tool_name: tool, tool_input: input } = d as { tool_name?: unknown; tool_input?: unknown };
    if (typeof tool !== 'string') return [];
    const fields = typeof input === 'object' && input !== null ? (input as Record<string, unknown>) : {};
    const target = [fields['command'], fields['file_path'], fields['path']].find((v): v is string => typeof v === 'string') ?? '';
    return [{ tool, target }];
  });
}

/** The cost, token counts, error flag and refused tool calls on the final `result` line of a stream-json log. */
export function readResultLine(log: string): ResultLine | undefined {
  for (const line of log.split('\n').reverse()) {
    if (!line.startsWith('{') || !line.includes('"type":"result"')) continue;
    try {
      const r = JSON.parse(line) as { type?: unknown; subtype?: unknown; total_cost_usd?: unknown; is_error?: unknown; num_turns?: unknown; usage?: Record<string, unknown>; permission_denials?: unknown; api_error?: unknown; result?: unknown };
      if (r.type !== 'result') continue;
      const u = r.usage;
      const denials = denialsOf(r.permission_denials);
      const error = r.is_error === true && r.subtype !== 'error_max_budget_usd' ? errorOf(r) : undefined;
      return {
        isError: r.is_error === true,
        ...(typeof r.total_cost_usd === 'number' ? { costUsd: r.total_cost_usd } : {}),
        ...(u === undefined || typeof u !== 'object' ? {} : { inputTokens: count(u['input_tokens']) + count(u['cache_creation_input_tokens']) + count(u['cache_read_input_tokens']), outputTokens: count(u['output_tokens']) }),
        ...(typeof r.num_turns === 'number' ? { turns: count(r.num_turns) } : {}),
        ...(r.subtype === 'error_max_budget_usd' ? { budgetHit: true } : {}),
        ...(error === undefined ? {} : { error }),
        ...(denials.length === 0 ? {} : { denials }),
      };
    } catch {
      // not a JSON line
    }
  }
  return undefined;
}

/**
 * What the session that a log ends in has cost so far. Claude Code reports a session's running total on every
 * `result` line, also after a resume, and each attempt of an agent appends to the same log.
 */
export function sessionTotal(log: string): number {
  let total = 0;
  let session: string | undefined;
  for (const line of log.split('\n')) {
    if (!line.startsWith('{') || !(line.includes('"subtype":"init"') || line.includes('"type":"result"'))) continue;
    try {
      const e = JSON.parse(line) as { type?: unknown; subtype?: unknown; session_id?: unknown; total_cost_usd?: unknown };
      if (e.type === 'system' && e.subtype === 'init') {
        const id = typeof e.session_id === 'string' ? e.session_id : undefined;
        // Logs from before ADR-0022 name no session. What follows one carries it on.
        if (id !== undefined && session !== undefined && id !== session) total = 0;
        session = id ?? session;
      } else if (e.type === 'result' && typeof e.total_cost_usd === 'number') total = e.total_cost_usd;
    } catch {
      // not a JSON line
    }
  }
  return total;
}

/** What one run cost, from the log before it and what it added. */
export function runCost(before: string, added: string): number | undefined {
  const reported = readResultLine(added)?.costUsd;
  if (reported === undefined) return undefined;
  const init = added.split('\n').find((l) => l.startsWith('{') && l.includes('"subtype":"init"'));
  const earlier = sessionTotal(init === undefined ? before : `${before}\n${init}`);
  // A total below the earlier one can only belong to a new session.
  return reported >= earlier ? Math.round((reported - earlier) * 1e9) / 1e9 : reported;
}

/**
 * Starts an agent's process in its worktree and follows it to the end: output streams to `logs/<agent>.log`, the pid
 * goes to `logs/<agent>.pid`, the run is stopped at its timeout, and the result is read from the log's `result` line.
 */
async function runAgentProcess(run: AgentRun, proc: { bin: string; args: string[]; cwd: string; env: Record<string, string>; stdin?: string }): Promise<RunHandle> {
  await mkdir(dirname(run.logFile), { recursive: true });
  const before = await readFile(run.logFile).catch(() => Buffer.alloc(0));
  const log = openSync(run.logFile, 'a');
  const child = spawn('/bin/sh', ['-c', `${USUAL_UMASK}; exec "$0" "$@"`, proc.bin, ...proc.args], { cwd: proc.cwd, env: proc.env, stdio: ['pipe', log, log], detached: true });
  if (child.pid !== undefined) await writeFile(run.pidFile, `${child.pid}\n`);
  child.stdin?.on('error', () => undefined);
  child.stdin?.end(proc.stdin ?? '');
  let timedOut = false;
  const kill = (signal: NodeJS.Signals): void => {
    try {
      if (child.pid !== undefined) process.kill(-child.pid, signal);
    } catch {
      // already gone
    }
  };
  const stop = (): void => {
    kill('SIGTERM');
    setTimeout(() => kill('SIGKILL'), GRACE_MS).unref();
  };
  const timer = setTimeout(() => {
    timedOut = true;
    stop();
  }, run.timeoutMs);
  const done = new Promise<RunResult>((resolve) => {
    const finish = async (code: number | null): Promise<void> => {
      clearTimeout(timer);
      closeSync(log);
      // Only what this run wrote: without that, a run that was stopped early would report the attempt before it again.
      const text = await readFile(run.logFile).then((b) => b.subarray(before.length).toString('utf8'), () => '');
      const result = readResultLine(text);
      const model = readInitModel(text);
      const costUsd = runCost(before.toString('utf8'), text);
      resolve({
        code: code === 0 && result?.isError === true ? 1 : code,
        timedOut,
        ...(model === undefined ? {} : { model }),
        ...(costUsd === undefined ? {} : { costUsd }),
        ...(result?.inputTokens === undefined ? {} : { inputTokens: result.inputTokens, outputTokens: result.outputTokens ?? 0 }),
        ...(result?.turns === undefined ? {} : { turns: result.turns }),
        ...(result?.budgetHit === true ? { budget: 'agent_cost' as const } : {}),
        ...(result?.error === undefined ? {} : { error: result.error }),
        ...(result?.denials === undefined ? {} : { denials: result.denials }),
      });
    };
    child.once('error', () => void finish(127));
    child.once('close', (code) => void finish(code));
  });
  return { pid: child.pid, done, stop };
}

/**
 * Runs the `claude` CLI non-interactively in the agent's worktree. The prompt goes in on stdin. Permissions come from
 * `run.scope` in `dontAsk` mode, so anything not allowed is denied at once and nobody is asked.
 */
export function createClaudeRunner(bin = 'claude', baseEnv: NodeJS.ProcessEnv = process.env): AgentRunner {
  return {
    id: 'claude',
    async start(run: AgentRun): Promise<RunHandle> {
      const real = { worktree: await realpath(run.cwd), jobDir: await realpath(run.jobDir) };
      const stdin = run.session.resume && run.continuation !== undefined ? run.continuation : await readFile(run.promptFile, 'utf8');
      return runAgentProcess(run, { bin, args: claudeArgs(run, real), cwd: real.worktree, env: { ...agentEnv(baseEnv, run.agentId), ...run.env }, stdin });
    },
  };
}
