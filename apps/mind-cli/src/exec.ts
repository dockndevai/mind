import { spawn } from 'node:child_process';

export interface ExecResult {
  stdout: string;
  stderr: string;
  /** Exit code, or 'missing' when the executable does not exist. */
  status: number | 'missing';
}

const TIMEOUT_MS = 120_000;

/** Run a program without a shell and capture its output. Never throws for a non-zero exit. */
export function execCapture(file: string, args: string[], timeoutMs: number = TIMEOUT_MS): Promise<ExecResult> {
  return new Promise((resolve) => {
    const child = spawn(file, args, { stdio: ['ignore', 'pipe', 'pipe'], timeout: timeoutMs });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (d: string) => (stdout += d));
    child.stderr.setEncoding('utf8').on('data', (d: string) => (stderr += d));
    child.on('error', (e: NodeJS.ErrnoException) =>
      resolve({ stdout, stderr: e.message, status: e.code === 'ENOENT' ? 'missing' : 1 }),
    );
    child.on('close', (code) => resolve({ stdout, stderr, status: code ?? 1 }));
  });
}
