import { spawn } from 'node:child_process';

export interface RunResult {
  stdout: string;
  stderr: string;
  /** The exit code, `missing` when the program does not exist, `timeout` when it was killed for running too long. */
  status: number | 'missing' | 'timeout';
}

export interface RunOptions {
  timeoutMs?: number;
}

/** Runs a program without a shell. Tests pass a fake. */
export type Run = (file: string, args: readonly string[], options?: RunOptions) => Promise<RunResult>;

export const DEFAULT_TIMEOUT_MS = 8_000;
const MAX_OUTPUT = 4_000_000;

/** Where Homebrew and the usual toolchains put binaries. A service started by launchd has a bare PATH. */
const extraPath = (home: string): string[] => ['/opt/homebrew/bin', '/opt/homebrew/sbin', '/usr/local/bin', `${home}/.cargo/bin`, `${home}/go/bin`, `${home}/.local/bin`];

/**
 * The real runner. The child gets a minimal environment, never prompts, and is killed at the timeout.
 * Nothing it prints is kept beyond what the caller extracts.
 */
export function execRun(home: string, base: NodeJS.ProcessEnv = process.env): Run {
  const env: NodeJS.ProcessEnv = {
    PATH: [...(base['PATH'] ?? '/usr/bin:/bin:/usr/sbin:/sbin').split(':'), ...extraPath(home)].join(':'),
    HOME: home,
    LANG: 'C',
    LC_ALL: 'C',
    GIT_TERMINAL_PROMPT: '0',
    GIT_OPTIONAL_LOCKS: '0',
    HOMEBREW_NO_AUTO_UPDATE: '1',
    HOMEBREW_NO_ANALYTICS: '1',
    HOMEBREW_NO_ENV_HINTS: '1',
    NO_COLOR: '1',
  };
  return (file, args, options) =>
    new Promise((resolve) => {
      const child = spawn(file, [...args], { stdio: ['ignore', 'pipe', 'pipe'], env });
      let stdout = '';
      let stderr = '';
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        child.kill('SIGKILL');
      }, options?.timeoutMs ?? DEFAULT_TIMEOUT_MS);
      const keep = (current: string, chunk: string): string => (current.length >= MAX_OUTPUT ? current : current + chunk);
      child.stdout.setEncoding('utf8').on('data', (d: string) => (stdout = keep(stdout, d)));
      child.stderr.setEncoding('utf8').on('data', (d: string) => (stderr = keep(stderr, d)));
      child.on('error', (e: NodeJS.ErrnoException) => {
        clearTimeout(timer);
        resolve({ stdout, stderr: e.message, status: e.code === 'ENOENT' ? 'missing' : 1 });
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        resolve({ stdout, stderr, status: timedOut ? 'timeout' : (code ?? 1) });
      });
    });
}

/** The output of a command that succeeded, or undefined. Some tools print their version on stderr. */
export const outputOf = (r: RunResult): string | undefined => (r.status === 0 ? (r.stdout.trim() === '' ? r.stderr.trim() : r.stdout.trim()) || undefined : undefined);

/** Runs `fn` over `items`, `limit` at a time. */
export async function mapPool<T, R>(items: readonly T[], limit: number, fn: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i] as T, i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}
