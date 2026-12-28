import { graphSimilarJobs } from '@openclaw-mind/graph';
import { approvalEvent, approvalEvents, defaultRunners, openHarness, openWatcher, readHarnessConfig, type Harness, type ScheduleLaunchers, type SweepReport } from '@openclaw-mind/harness';
import type { UserEvent } from '@openclaw-mind/contracts';
import { createDispatcher, type Delivery, type Notifier } from '@openclaw-mind/notify';
import { ASKED_IN_CHAT, openPolicy } from '@openclaw-mind/policy';
import { tellTogether } from '../notify/together.js';
import { rolesDir } from '../paths.js';

type Print = (line: string) => void;

export { approvalEvent };

export interface WatchOptions {
  home: string;
  once: boolean;
  signal?: AbortSignal;
  /** Where the user hears about it. Without one the watcher only detects and prints. */
  notifier?: Notifier | undefined;
  now?: () => Date;
  /** Whether a process exists. Tests say; the sweep asks the system when this is not given. */
  isAlive?: (pid: number) => boolean;
  /** Starts the detached process that runs a job. Without it the watcher promotes queued jobs and leaves them. */
  launch?: (jobId: string) => void | Promise<void>;
  /** How a due schedule starts its agent turn or command, detached. Without it the watcher fires no schedules. */
  schedules?: ScheduleLaunchers;
  /** Whether the machine is awake for more than a moment. While it is not, schedules and health checks wait. */
  awake?: () => Promise<boolean>;
  /** Puts this process on the machine's current time zone, before each sweep. */
  syncZone?: () => void;
  /** Refreshes the machine inventory when it is stale. Without it the watcher leaves the inventory alone. */
  rescan?: (home: string) => Promise<unknown>;
  /** Starts the nightly reflection when it is due. It only hands the work to a detached process, so a sweep does not wait on a reflection. Without it the watcher leaves learning alone. */
  reflect?: (home: string, now: Date) => Promise<unknown>;
  /** Carries out the GitHub writes the user has said yes to, wherever they said it. Without it the watcher leaves triage alone. */
  settleTriage?: (home: string) => Promise<unknown>;
  /** Rebuilds the knowledge graph when it is due. It is told every sweep and decides itself; a sweep never waits on it. Without it the watcher leaves the graph alone. */
  graph?: (home: string, now: Date) => Promise<unknown>;
  /** The system steward's turn: runs the health checks when they are due and sends the alerts and the morning report through `send`. Without it the watcher leaves system health alone. */
  ops?: (home: string, now: Date, send: ((event: UserEvent) => Promise<Delivery>) | undefined) => Promise<unknown>;
}

/**
 * One sweep, then the voice: every event that is current is handed to the dispatcher, which sends each once and
 * holds a second message of the same kind about the same job back for ten minutes. Approval requests share one message,
 * and so do endings. Returns what it did, one line each.
 */
export async function speak(opts: { home: string; report: SweepReport; notifier: Notifier; now?: () => Date }): Promise<string[]> {
  const dispatcher = createDispatcher({ home: opts.home, notifier: opts.notifier, ...(opts.now === undefined ? {} : { now: opts.now }) });
  const pending = approvalEvents((await (await openPolicy(opts.home, opts.now === undefined ? {} : { now: opts.now }).approvals()).pending()).filter((a) => !a.rule.startsWith(ASKED_IN_CHAT)));
  const lines: string[] = [];
  const told = await tellTogether({ dispatcher, home: opts.home, events: [...pending, ...opts.report.events], now: (opts.now ?? (() => new Date()))() });
  for (const { event, result: r } of told) {
    if (r.delivery === 'sent') lines.push(`Told you: ${r.text.split('\n')[0] ?? ''}`);
    else if (r.delivery === 'failed') lines.push(`Could not tell you (${event.type}): ${r.error ?? 'unknown error'}. It will be tried again.`);
  }
  return lines;
}

/**
 * The watcher. `--once` sweeps and exits. Otherwise it sweeps every `intervalSeconds` from `harness.json` until it
 * is stopped, printing only what is new. After each sweep it tells the user what they need to hear: a job that needs
 * them, an approval waiting, a stall at the escalation time, a dead agent, a job that ended.
 */
export async function runWatch(
  opts: WatchOptions,
  print: Print,
  makeHarness: (home: string) => Harness = (home) => openHarness({ home, runners: defaultRunners(), rolesDir, similarJobs: graphSimilarJobs(home) }),
): Promise<number> {
  const watcher = openWatcher({ home: opts.home, harness: makeHarness(opts.home), ...(opts.now === undefined ? {} : { now: opts.now }), ...(opts.isAlive === undefined ? {} : { isAlive: opts.isAlive }), ...(opts.launch === undefined ? {} : { launch: opts.launch }), ...(opts.schedules === undefined ? {} : { schedules: opts.schedules }), ...(opts.awake === undefined ? {} : { awake: opts.awake }) });
  // The checks take seconds (they ask OpenClaw), so a sweep never waits on them and one runs at a time. A failure is the steward's to record, never the sweep's.
  let opsRun: Promise<void> | undefined;
  const startOps = (): Promise<void> | undefined => {
    if (opts.ops === undefined) return undefined;
    if (opsRun !== undefined) return opsRun;
    const now = (opts.now ?? (() => new Date()))();
    const dispatcher = opts.notifier === undefined ? undefined : createDispatcher({ home: opts.home, notifier: opts.notifier, ...(opts.now === undefined ? {} : { now: opts.now }) });
    const send = dispatcher === undefined ? undefined : async (event: UserEvent): Promise<Delivery> => {
      const r = await dispatcher.notify(event);
      if (r.delivery === 'sent') print(`Told you: ${r.text.split('\n')[0] ?? ''}`);
      else if (r.delivery === 'failed') print(`Could not tell you (${event.type}): ${r.error ?? 'unknown error'}. It will be tried again.`);
      return r.delivery;
    };
    opsRun = opts.ops(opts.home, now, send).then(() => undefined, () => undefined).finally(() => {
      opsRun = undefined;
    });
    return opsRun;
  };
  const sweepAndSpeak = async (quiet: boolean): Promise<void> => {
    opts.syncZone?.();
    // Not awaited: a scan takes tens of seconds and must never hold up a sweep or fail it.
    if (opts.rescan !== undefined) void opts.rescan(opts.home).catch(() => undefined);
    if (opts.graph !== undefined) void opts.graph(opts.home, (opts.now ?? (() => new Date()))()).catch(() => undefined);
    if (opts.reflect !== undefined) await opts.reflect(opts.home, (opts.now ?? (() => new Date()))()).catch(() => undefined);
    if (opts.settleTriage !== undefined) await opts.settleTriage(opts.home).catch(() => undefined);
    const report = await watcher.sweep();
    const told = opts.notifier === undefined ? [] : await speak({ home: opts.home, report, notifier: opts.notifier, ...(opts.now === undefined ? {} : { now: opts.now }) });
    const news = report.raised.length > 0 || report.promoted.length > 0 || report.lost.length > 0 || report.launched.length > 0 || report.scheduled.length > 0;
    if (!quiet || news) print(report.text.trimEnd());
    for (const line of told) print(line);
    // In a dark wake the Gateway is cut off mid-answer, and the checks would report it down.
    const ops = opts.awake === undefined || (await opts.awake()) ? startOps() : undefined;
    if (opts.once) await ops;
  };
  await sweepAndSpeak(false);
  if (opts.once) return 0;
  const { intervalSeconds } = (await readHarnessConfig(opts.home)).watcher;
  print(`Sweeping every ${intervalSeconds}s. Press Ctrl+C to stop.`);
  const stopped = (): boolean => opts.signal?.aborted === true;
  while (!stopped()) {
    await new Promise<void>((resolve) => {
      const t = setTimeout(resolve, intervalSeconds * 1000);
      opts.signal?.addEventListener('abort', () => (clearTimeout(t), resolve()), { once: true });
    });
    if (stopped()) break;
    await sweepAndSpeak(true);
  }
  return 0;
}
