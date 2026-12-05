import { isActive } from '@openclaw-mind/contracts';
import { readStop, resumeAll, stopAll, type Harness } from '@openclaw-mind/harness';
import type { EventSink } from '@openclaw-mind/harness';

type Print = (line: string) => void;

export interface StopOptions {
  home: string;
  /** `all` for `mind stop all`. */
  target: string | undefined;
  reason?: string | undefined;
  harness: Harness;
  /** Where the stopped or resumed notice goes. */
  onEvent?: EventSink | undefined;
}

/** `mind stop all [--reason text]`: the kill switch. Halts every running agent and holds everything else until `mind resume`. */
export async function runStop(opts: StopOptions, print: Print): Promise<number> {
  if (opts.target !== 'all') {
    print('Usage: mind stop all [--reason "<text>"]   stop every running agent, scheduled fire, recovery and new launch until "mind resume"');
    return 2;
  }
  const r = await stopAll({ home: opts.home, harness: opts.harness, by: 'user-cli', reason: opts.reason, ...(opts.onEvent === undefined ? {} : { onEvent: opts.onEvent }) });
  print(r.alreadyStopped ? `MIND was already stopped (since ${r.state.stoppedAt}).` : 'MIND is STOPPED.');
  for (const j of r.halted) print(`  halted ${j.job} (${j.title}) in ${j.phase}: its session is kept`);
  if (r.halted.length === 0) print('  no agent was running.');
  if (r.queued > 0) print(`  ${r.queued} queued job${r.queued === 1 ? '' : 's'} stay queued.`);
  print('Nothing launches until you run "mind resume". Branches, worktrees and sessions are untouched.');
  return 0;
}

export interface ResumeOptions {
  home: string;
  harness: Harness;
  launch?: ((jobId: string) => void | Promise<void>) | undefined;
  onEvent?: EventSink | undefined;
}

/** `mind resume`: lifts the switch. Stopped jobs go back to the queue at the phase they left and continue their sessions. */
export async function runResume(opts: ResumeOptions, print: Print): Promise<number> {
  const r = await resumeAll({ home: opts.home, harness: opts.harness, ...(opts.launch === undefined ? {} : { launch: opts.launch }), ...(opts.onEvent === undefined ? {} : { onEvent: opts.onEvent }) });
  print(r.wasStopped ? 'MIND is running again.' : 'MIND was not stopped.');
  for (const j of r.resumed) print(`  resumed ${j.job} (${j.title}) from ${j.phase}`);
  return 0;
}

/** `mind status`: whether MIND is stopped, and what is running. */
export async function runStatus(opts: { home: string; harness: Harness }, print: Print): Promise<number> {
  const stop = await readStop(opts.home);
  if (stop !== undefined) {
    print(`*** MIND IS STOPPED *** since ${stop.stoppedAt} by ${stop.by}${stop.reason === undefined ? '' : `: ${stop.reason}`}`);
    print('Nothing launches, recovers or fires until you run "mind resume".');
  } else print('MIND is running.');
  const { jobs } = await opts.harness.jobs.list();
  const count = (f: (j: (typeof jobs)[number]) => boolean): number => jobs.filter(f).length;
  print(`Jobs: ${count((j) => isActive(j.phase) && j.phase !== 'intake')} working, ${count((j) => j.park?.kind === 'stopped')} stopped, ${count((j) => j.phase === 'queued' || j.phase === 'intake')} queued, ${count((j) => j.phase === 'need_human' && j.park?.kind !== 'stopped')} waiting for you.`);
  return 0;
}
