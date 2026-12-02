import { spawn } from 'node:child_process';
import { access, mkdir } from 'node:fs/promises';
import { closeSync, openSync } from 'node:fs';
import { dirname } from 'node:path';

/** Starts `mind job run <id>` detached from the caller, so a job outlives the tool call and the Gateway's turn. */
export interface JobRunner {
  /** Fails early, before a job is created, when the `mind` CLI is not where setup recorded it. */
  ensureAvailable(): Promise<void>;
  start(jobId: string, logFile: string): Promise<void>;
}

/**
 * `node <mindCli> job run <id> --home <home>`. The arguments are a fixed array and the job id has been validated
 * by the caller, so nothing from the model reaches a shell.
 */
export function detachedRunner(opts: { mindCli: string; home: string; node?: string }): JobRunner {
  const node = opts.node ?? process.execPath;
  return {
    async ensureAvailable() {
      await access(opts.mindCli).catch(() => {
        throw new Error(`The mind CLI is not at ${opts.mindCli}. Run \`pnpm build\` in the MIND checkout, then \`mind setup\`.`);
      });
    },
    async start(jobId, logFile) {
      await mkdir(dirname(logFile), { recursive: true });
      const log = openSync(logFile, 'a');
      try {
        const child = spawn(node, [opts.mindCli, 'job', 'run', jobId, '--home', opts.home], { detached: true, stdio: ['ignore', log, log] });
        child.on('error', () => undefined);
        child.unref();
      } finally {
        closeSync(log);
      }
    },
  };
}
