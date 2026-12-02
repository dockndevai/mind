import { spawn } from 'node:child_process';
import { closeSync, mkdirSync, openSync } from 'node:fs';
import { join } from 'node:path';
import { mindCliFile } from './paths.js';

/**
 * Starts `mind job run <id>` detached from this process, so the job outlives the command that started it. The same
 * thing the execution extension does for a job started from chat: a fixed argument array, output to the job's `run.log`.
 */
export function detachedJobRunner(home: string, cli: string = mindCliFile): (jobId: string) => void {
  return (jobId) => {
    const dir = join(home, 'state', 'jobs', jobId);
    mkdirSync(dir, { recursive: true });
    const log = openSync(join(dir, 'run.log'), 'a');
    try {
      const child = spawn(process.execPath, [cli, 'job', 'run', jobId, '--home', home], { detached: true, stdio: ['ignore', log, log] });
      child.on('error', () => undefined);
      child.unref();
    } finally {
      closeSync(log);
    }
  };
}
