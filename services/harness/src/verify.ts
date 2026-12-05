import { spawn } from 'node:child_process';
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { sectionBody } from './checks.js';
import { redactSecrets } from './secrets.js';

/**
 * ARCHITECTURE: Jobs and phases, Verified done. The harness runs the plan's test commands itself and keeps what they
 * printed in the job directory, so a job reaches review on evidence and not on an agent's word.
 */

/** Characters of each stream kept in an evidence file. */
export const TAIL_CHARS = 4000;
/** Characters of each stream held while a command runs. */
const HOLD_CHARS = 256 * 1024;

/** The commands under the plan's "Test commands" section, in order. A bullet, a numbered line or a code fence line is one command; a backticked span in prose is the command. */
export function parseTestCommands(plan: string): string[] {
  const body = sectionBody(plan, 'Test commands') ?? '';
  const commands: string[] = [];
  let inFence = false;
  for (const raw of body.split('\n')) {
    const line = raw.trim();
    if (line.startsWith('```')) {
      inFence = !inFence;
      continue;
    }
    if (line === '' || (inFence && line.startsWith('#'))) continue;
    const bare = line.replace(/^(?:[-*+]|\d+[.)])\s+/, '');
    const span = inFence ? undefined : /`([^`]+)`/.exec(bare)?.[1];
    const command = (span ?? bare.replace(/^\$\s+/, '')).trim();
    if (command === '' || /^(?:none|n\/a|na|no (?:automated )?tests?|tbd|-+)\.?$/i.test(command)) continue;
    if (!commands.includes(command)) commands.push(command);
  }
  return commands;
}

/** One command's record, `evidence/verify-<n>.json`. `exitCode` is null for a command that was skipped, timed out or was killed. */
export interface VerifyEvidence {
  command: string;
  exitCode: number | null;
  durationMs: number;
  stdoutTail: string;
  stderrTail: string;
  /** Why the command was not run. */
  skipped?: 'policy';
  /** What policy said, for a skipped command. */
  reason?: string;
  timedOut?: boolean;
}

/** `evidence/verify.json`. `head` is the commit that was tested, so the same commit is not tested again. */
export interface VerifySummary {
  passed: boolean;
  ran: number;
  failed: number;
  skipped: number;
  at: string;
  head?: string;
}

export interface CommandResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  durationMs: number;
}

export type CommandRunner = (req: { command: string; cwd: string; env: NodeJS.ProcessEnv; timeoutMs: number }) => Promise<CommandResult>;

const SECRET_NAME = /(secret|token|password|passwd|credential|private|api_?key|access_?key|auth|cookie|session)/i;

/** The environment a test command gets: the machine's, without any variable that looks like a credential or holds a value that looks like one. `values` are the values taken out, for scrubbing output. */
export function scrubbedEnv(env: NodeJS.ProcessEnv): { env: NodeJS.ProcessEnv; values: string[] } {
  const kept: NodeJS.ProcessEnv = {};
  const values: string[] = [];
  for (const [name, value] of Object.entries(env)) {
    if (value === undefined) continue;
    if (SECRET_NAME.test(name) || redactSecrets(value) !== value) values.push(value);
    else kept[name] = value;
  }
  return { env: kept, values };
}

const tail = (text: string, max = TAIL_CHARS): string => (text.length <= max ? text : `[...${text.length - max} characters cut]\n${text.slice(-max)}`);
const hold = (text: string): string => (text.length <= HOLD_CHARS ? text : text.slice(-HOLD_CHARS));

/** Runs `command` through `/bin/sh -c` in `cwd`. A command that outlives `timeoutMs` has its whole process group killed. */
export const runShell: CommandRunner = ({ command, cwd, env, timeoutMs }) =>
  new Promise((resolve) => {
    const started = Date.now();
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let settled = false;
    const child = spawn('/bin/sh', ['-c', command], { cwd, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    const finish = (exitCode: number | null): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ exitCode, stdout, stderr, timedOut, durationMs: Date.now() - started });
    };
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        if (child.pid !== undefined) process.kill(-child.pid, 'SIGKILL');
      } catch {
        child.kill('SIGKILL');
      }
    }, timeoutMs);
    child.stdout.on('data', (d: Buffer) => (stdout = hold(stdout + d.toString('utf8'))));
    child.stderr.on('data', (d: Buffer) => (stderr = hold(stderr + d.toString('utf8'))));
    child.on('error', (e) => {
      stderr += `could not start: ${e.message}`;
      finish(null);
    });
    child.on('close', (code) => finish(timedOut ? null : code));
  });

export interface PolicyVerdict {
  allow: boolean;
  reason: string;
}

export interface VerifyOptions {
  commands: readonly string[];
  cwd: string;
  timeoutMs: number;
  /** Asks policy whether a command may run. A command it refuses is recorded and never run. */
  authorize: (command: string) => Promise<PolicyVerdict>;
  evidenceDir: string;
  head?: string;
  now?: () => Date;
  env?: NodeJS.ProcessEnv;
  runner?: CommandRunner;
}

export interface VerifyRun {
  summary: VerifySummary;
  evidence: VerifyEvidence[];
  /** The first command that ran and failed. */
  failure?: VerifyEvidence;
}

/**
 * Runs each command in order, one at a time, and writes `verify-<n>.json` for each plus `verify.json`. Older evidence
 * is removed first, so the directory always describes one run. Every command runs even after one fails, so the
 * builder is told all that is wrong at once.
 */
export async function runVerify(opts: VerifyOptions): Promise<VerifyRun> {
  const runner = opts.runner ?? runShell;
  const now = opts.now ?? ((): Date => new Date());
  const { env, values } = scrubbedEnv(opts.env ?? process.env);
  await mkdir(opts.evidenceDir, { recursive: true });
  for (const f of (await readdir(opts.evidenceDir)).filter((n) => /^verify(-\d+)?\.json$/.test(n))) await rm(join(opts.evidenceDir, f));
  const evidence: VerifyEvidence[] = [];
  for (const [i, command] of opts.commands.entries()) {
    const verdict = await opts.authorize(command);
    // A command can carry a credential in its own text, so what is kept of it is scrubbed too.
    const shown = redactSecrets(command, values);
    const record: VerifyEvidence = verdict.allow
      ? await (async (): Promise<VerifyEvidence> => {
          const r = await runner({ command, cwd: opts.cwd, env, timeoutMs: opts.timeoutMs });
          return {
            command: shown,
            exitCode: r.exitCode,
            durationMs: r.durationMs,
            stdoutTail: tail(redactSecrets(r.stdout, values)),
            stderrTail: tail(redactSecrets(r.stderr, values)),
            ...(r.timedOut ? { timedOut: true } : {}),
          };
        })()
      : { command: shown, exitCode: null, durationMs: 0, stdoutTail: '', stderrTail: '', skipped: 'policy', reason: verdict.reason };
    evidence.push(record);
    await writeFile(join(opts.evidenceDir, `verify-${i + 1}.json`), `${JSON.stringify(record, null, 2)}\n`);
  }
  const ran = evidence.filter((e) => e.skipped === undefined);
  const failed = ran.filter((e) => e.exitCode !== 0);
  const summary: VerifySummary = {
    passed: ran.length > 0 && failed.length === 0,
    ran: ran.length,
    failed: failed.length,
    skipped: evidence.length - ran.length,
    at: now().toISOString(),
    ...(opts.head === undefined ? {} : { head: opts.head }),
  };
  await writeFile(join(opts.evidenceDir, 'verify.json'), `${JSON.stringify(summary, null, 2)}\n`);
  const failure = failed[0];
  return { summary, evidence, ...(failure === undefined ? {} : { failure }) };
}

export async function readVerifySummary(evidenceDir: string): Promise<VerifySummary | undefined> {
  try {
    return JSON.parse(await readFile(join(evidenceDir, 'verify.json'), 'utf8')) as VerifySummary;
  } catch {
    return undefined;
  }
}

/** What a failure tells the builder: the command and what it printed, scrubbed already. */
export const failureTail = (e: VerifyEvidence): string => tail([e.stderrTail.trim(), e.stdoutTail.trim()].filter((t) => t !== '').join('\n---- stdout ----\n') || '(no output)');

/** The line the reviewer's instructions carry about what the harness ran, from `verify.json`. */
export function evidenceNotes(summary: VerifySummary | undefined, evidenceDir: string, unverified: string | undefined): string[] {
  const lines: string[] = [];
  if (summary === undefined) lines.push('The harness has no verification evidence for this job.');
  else {
    lines.push(
      `The harness ran the plan's test commands itself. ${summary.ran} ran, ${summary.failed} failed, ${summary.skipped} skipped by policy; ${summary.passed ? 'all that ran passed' : 'it did not pass'}. The evidence is in ${evidenceDir}: verify.json, and verify-<n>.json with each command's exit code and output.`,
    );
  }
  if (unverified !== undefined) lines.push(`This job is marked unverified: ${unverified}. Say in your review whether that matters for this change.`);
  return lines;
}
