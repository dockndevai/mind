import { rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import { resolve, sep } from 'node:path';
import { MIND_VERSION, STEP_IDS, type StepId } from '@openclaw-mind/contracts';
import { readConfig, writeConfig } from '../config-io.js';
import type { Deps } from '../deps.js';
import { undoSteps, type StepContext } from '../step.js';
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
  const { answers } = read.config;
  const ctx: StepContext = {
    answers,
    openclaw: deps.makeOpenClaw(opts.profile ?? answers.profile),
    mindVersion: MIND_VERSION,
    templatesDir: deps.templatesDir,
    extensions: deps.extensions,
    allowlistFile: deps.allowlistFile,
    mcpPolicyFile: deps.mcpPolicyFile,
    claudeConfigFile: deps.claudeConfigFile,
    claudeCode: await deps.claudeCode(),
    telegramToken: undefined,
    applied: new Set<StepId>(read.config.applied),
    restore: { ...read.config.restore },
  };
  const record = async (): Promise<void> =>
    writeConfig(opts.home, {
      ...read.config,
      applied: STEP_IDS.filter((id) => ctx.applied.has(id)),
      restore: Object.fromEntries(Object.entries(ctx.restore).filter(([, v]) => v !== '')),
    });

  const reports = await undoSteps(stepsFor(answers), ctx, record);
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
