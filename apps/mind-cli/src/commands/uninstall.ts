import { rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import { resolve, sep } from 'node:path';
import { answersOf } from '@openclaw-mind/contracts';
import { readConfig, remainingConfig, writeConfig } from '../config-io.js';
import { buildContext } from '../context.js';
import type { Deps } from '../deps.js';
import { undoSteps } from '../step.js';
import { stepsFor } from '../steps/index.js';

export interface UninstallOptions {
  home: string;
  profile: string | undefined;
  purge: boolean;
}

/** Refuse to delete anything that is not clearly a directory MIND set up. */
function safeToPurge(home: string): boolean {
  const path = resolve(home);
  return path !== sep && path !== homedir() && path.split(sep).filter(Boolean).length >= 2;
}

export async function runUninstall(opts: UninstallOptions, deps: Deps): Promise<number> {
  const read = await readConfig(opts.home);
  if (read.kind !== 'ok') {
    deps.print(read.kind === 'absent' ? `Nothing to uninstall: no mind.config.json in ${opts.home}.` : `mind.config.json is invalid: ${read.reason}`);
    return read.kind === 'absent' ? 0 : 1;
  }
  const answers = answersOf(read.config);
  const ctx = buildContext({ deps, openclaw: deps.makeOpenClaw(opts.profile ?? answers.profile), claudeCode: await deps.claudeCode(), answers, config: read.config });

  const reports = await undoSteps(stepsFor(answers), ctx, () => writeConfig(opts.home, remainingConfig(ctx, read.config)));
  for (const r of reports) deps.print(r.result === 'undone' ? `  removed ${r.title}` : `  FAILED  ${r.title}: ${r.reason}`);
  if (reports.length === 0) deps.print('  Nothing MIND added is left in OpenClaw.');

  const failed = reports.some((r) => r.result === 'failed');
  if (opts.purge && !failed) {
    if (!safeToPurge(opts.home)) {
      deps.print(`Refusing to delete ${opts.home}.`);
      return 1;
    }
    await rm(opts.home, { recursive: true, force: true });
    deps.print(`Deleted ${opts.home}.`);
  } else {
    deps.print(failed ? 'Some steps could not be undone; MIND home was kept.' : `Kept ${opts.home}. Use --purge to delete it.`);
  }
  return failed ? 1 : 0;
}
