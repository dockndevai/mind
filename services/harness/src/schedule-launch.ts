import { spawn } from 'node:child_process';
import { closeSync, mkdirSync, openSync } from 'node:fs';
import { join } from 'node:path';
import type { ScheduleCommandName } from '@openclaw-mind/contracts';
import { schedulePaths, type ScheduleLaunchers } from './schedules.js';

/** Starts `node <cli> <args>` detached, with its output appended to `log`, and returns at once. Every argument is its own array element, so nothing reaches a shell. */
function detach(node: string, cli: string, args: readonly string[], log: string): void {
  mkdirSync(join(log, '..'), { recursive: true });
  const fd = openSync(log, 'a');
  try {
    const child = spawn(node, [cli, ...args], { detached: true, stdio: ['ignore', fd, fd] });
    child.on('error', () => undefined);
    child.unref();
  } finally {
    closeSync(fd);
  }
}

/**
 * The launchers a schedule uses in production: each runs the `mind` CLI at `cli` in a detached process, so the work
 * outlives the sweep or tool call that started it. A command's arguments come from the fixed registry in the contracts.
 * Output goes to `state/schedules/logs/<name>.log`.
 */
export function detachedScheduleLaunchers(opts: { home: string; cli: string; node?: string; job?: boolean }): ScheduleLaunchers {
  const node = opts.node ?? process.execPath;
  const logs = schedulePaths(opts.home).logs;
  return {
    ...(opts.job === false ? {} : { job: (jobId: string) => detach(node, opts.cli, ['job', 'run', jobId, '--home', opts.home], join(opts.home, 'state', 'jobs', jobId, 'run.log')) }),
    agent: (scheduleId, slot) => detach(node, opts.cli, ['schedule', 'exec', scheduleId, '--slot', slot, '--home', opts.home], join(logs, `${scheduleId}.log`)),
    command: (name: ScheduleCommandName, args) => detach(node, opts.cli, [...args, '--home', opts.home], join(logs, `${name}.log`)),
  };
}
