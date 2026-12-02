import { answersOf } from '@openclaw-mind/contracts';
import { openProjects, openWorkers, readHarnessConfig } from '@openclaw-mind/harness';
import { readConfig } from '../config-io.js';
import { buildContext } from '../context.js';
import type { Deps } from '../deps.js';
import { machineBlockers } from '../plan.js';
import { platformOf } from '../platform.js';
import { probeSandbox, sandboxFindings } from '../sandbox.js';
import { minimumOpenClaw, probeMachine } from '../probe.js';
import { checkSteps } from '../step.js';
import { stepsFor } from '../steps/index.js';

export interface DoctorOptions {
  home: string;
  profile: string | undefined;
}

/** Runs every check and applies nothing. Exit 1 when anything fails. */
export async function runDoctor(opts: DoctorOptions, deps: Deps): Promise<number> {
  const read = await readConfig(opts.home);
  if (read.kind !== 'ok') {
    deps.print(`FAIL  MIND home: ${read.kind === 'absent' ? `no mind.config.json in ${opts.home}` : `mind.config.json is invalid: ${read.reason}`}`);
    deps.print('      Fix: run `mind setup`.');
    return 1;
  }
  const answers = answersOf(read.config);
  const profile = opts.profile ?? answers.profile;
  const openclaw = deps.makeOpenClaw(profile);
  let failures = 0;
  const fail = (title: string, reason: string, fix: string): void => {
    failures++;
    deps.print(`FAIL  ${title}`);
    deps.print(`      ${reason}`);
    deps.print(`      Fix: ${fix}`);
  };

  const machine = await probeMachine({
    openclaw,
    nodeVersion: deps.nodeVersion,
    minimum: minimumOpenClaw(deps.env),
    claudeCode: deps.claudeCode,
  });
  const blockers = machineBlockers(machine);
  for (const b of blockers) fail('Prerequisites', b.message, b.fix);
  const platform = platformOf(deps.platform ?? process.platform);
  if (platform === undefined) fail('Platform', `MIND runs on macOS and Linux, not ${deps.platform ?? process.platform}.`, 'use a Mac or a Linux machine.');
  if (blockers.length === 0 && platform !== undefined) deps.print('ok    Prerequisites');
  if (platform === 'linux') {
    if (!(await readHarnessConfig(opts.home)).sandbox.enabled) deps.print('warn  Sandbox is switched off in harness.json: job agents run their shell commands unconfined.');
    else {
      const found = sandboxFindings(await (deps.sandbox ?? probeSandbox)(), true);
      for (const f of found) fail(f.title, f.reason, f.fix);
      if (found.length === 0) deps.print('ok    Sandbox');
    }
  }

  const ctx = buildContext({ deps, openclaw, claudeCode: machine.claudeCode, answers, config: read.config });
  if (machine.openclaw.kind !== 'ok') {
    deps.print('      Skipping OpenClaw checks.');
    return 1;
  }
  if (machine.gateway.kind === 'running') deps.print('ok    Gateway');
  else {
    const start = profile === undefined ? 'openclaw gateway start' : `openclaw --profile ${profile} gateway start`;
    fail('Gateway', 'The OpenClaw Gateway is not running, so the persona cannot receive messages.', `run \`${start}\`.`);
  }
  if (platform === 'darwin') for (const line of protectedFolderWarning(await projectRepos(opts.home), deps.homeDir)) deps.print(line);
  const workers = await workerLines(opts.home);
  for (const line of workers) deps.print(line);
  failures += workers.filter((l) => l.startsWith('FAIL')).length;
  for (const r of await checkSteps(stepsFor(answers), ctx)) {
    if (r.state.kind === 'satisfied') deps.print(`ok    ${r.title}`);
    else if (r.state.kind === 'needed') fail(r.title, r.state.reason, r.state.fix ?? 'run `mind setup`');
    else fail(r.title, r.state.reason, r.state.fix);
  }
  return failures === 0 ? 0 : 1;
}

const PROTECTED = ['Documents', 'Desktop', 'Downloads'];

/** The repositories of the projects MIND knows. A project that is not registered yet is not seen. */
async function projectRepos(home: string): Promise<string[]> {
  try {
    return (await openProjects(home).list()).flatMap((p) => p.repos);
  } catch {
    return [];
  }
}

/**
 * The Gateway runs as a macOS background service, and macOS keeps such services out of Documents, Desktop and
 * Downloads until the user allows it. Jobs run from the copy of MIND in MIND home, so only the repositories they work
 * on can be in the way: the `node` that runs a job must be allowed Full Disk Access to read them. MIND cannot read
 * the permission, so it warns for every project whose repository sits in one of those folders.
 */
export function protectedFolderWarning(repos: readonly string[], homeDir: string): string[] {
  const folders = [...new Set(repos.flatMap((r) => PROTECTED.filter((f) => r === `${homeDir}/${f}` || r.startsWith(`${homeDir}/${f}/`))))];
  if (folders.length === 0) return [];
  return [
    `warn  A project's repository is in ${folders.map((f) => `~/${f}`).join(', ')}, which macOS keeps from background services until you allow it.`,
    '      Jobs on those repositories wait forever without that permission.',
    `      Fix: System Settings > Privacy & Security > Full Disk Access, add ${process.execPath}, then run \`openclaw gateway restart\`.`,
  ];
}

/**
 * The coordinator's workers: whether each is connected, and projects bound to one that is not registered. A worker
 * that is away is a warning, not a failure: the jobs of its projects wait for it, and nothing else is affected.
 */
export async function workerLines(home: string, now: () => Date = () => new Date()): Promise<string[]> {
  const workers = openWorkers(home, now);
  const known = await workers.list();
  const bound = (await openProjects(home).list()).filter((p) => p.worker !== undefined);
  const lines: string[] = [];
  for (const w of known) {
    const seen = w.lastSeenAt === undefined ? undefined : Math.max(0, Math.round((now().getTime() - Date.parse(w.lastSeenAt)) / 1000));
    if (workers.online(w)) lines.push(`ok    Worker ${w.id} is connected${w.info === undefined ? '' : ` (${w.info.platform}, MIND ${w.info.mindVersion})`}`);
    else {
      lines.push(`warn  Worker ${w.id} is not connected${seen === undefined ? ': it has never connected' : `: last seen ${seen < 120 ? `${seen}s` : `${Math.round(seen / 60)} min`} ago`}.`);
      lines.push(`      Jobs for its projects cannot start. Fix: run \`mind worker serve\` here and \`mind worker connect\` on ${w.id}.`);
    }
  }
  for (const p of bound) {
    if (!known.some((w) => w.id === p.worker)) {
      lines.push(`FAIL  Project ${p.name} is bound to worker ${p.worker}, which is not registered here.`);
      lines.push(`      Fix: mind worker add ${p.worker}, or bind the project to another worker.`);
    }
  }
  return lines;
}
