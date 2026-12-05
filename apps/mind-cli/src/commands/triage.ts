import { graphSimilarJobs } from '@openclaw-mind/graph';
import { defaultRunners, openHarness, withWorkers, type AgentRunner, type Harness } from '@openclaw-mind/harness';
import { actOn, ACTIONS, ghCli, harnessJobs, itemLine, readQueue, runTriage, settleTriage, type Action, type GitHub, type TriageDeps } from '@openclaw-mind/triage';
import type { UserEvent } from '@openclaw-mind/contracts';
import { rolesDir } from '../paths.js';

type Print = (line: string) => void;

const USAGE = `Usage:
  mind triage run [--repo owner/name] [--home <dir>]   read new and updated GitHub issues, classify them, tell you
  mind triage list [--all] [--home <dir>]   the queue: T12 [bug/high] repo#123 summary
  mind triage act <id> <label|reply|fix|dismiss> [--home <dir>]
label and reply ask you first (mind approve <id>, mind deny <id>) and write to GitHub only after a yes. fix starts a job in the repository's local checkout. dismiss changes nothing on GitHub.`;

/** What the command needs from outside. The defaults are the real ones; tests give fakes. */
export interface TriageCommandDeps {
  github?: GitHub;
  runner?: AgentRunner;
  notify?: TriageDeps['notify'];
  makeHarness?: (home: string) => Harness;
  launch?: (jobId: string) => void | Promise<void>;
  now?: () => Date;
  origin?: TriageDeps['origin'];
  checkout?: (repo: string) => Promise<string | undefined>;
}

export interface TriageOptions {
  home: string;
  action: string | undefined;
  args: string[];
  repo?: string | undefined;
  all?: boolean | undefined;
}

export const defaultHarness = (home: string): Harness => withWorkers(openHarness({ home, runners: defaultRunners(), rolesDir, similarJobs: graphSimilarJobs(home) }), { home });

/** Writes the user has said yes to, carried out. Prints one line each. */
export async function settleAndPrint(home: string, deps: TriageCommandDeps, print: Print): Promise<void> {
  for (const r of await settleTriage(home, { github: deps.github ?? ghCli(), ...(deps.now === undefined ? {} : { now: deps.now }) })) print(r.message);
}

export async function runTriageCommand(opts: TriageOptions, print: Print, deps: TriageCommandDeps = {}): Promise<number> {
  const github = deps.github ?? ghCli();
  switch (opts.action) {
    case 'run': {
      await settleAndPrint(opts.home, deps, print);
      const report = await runTriage(
        opts.home,
        { github, runner: deps.runner ?? defaultRunners().claude, ...(deps.notify === undefined ? {} : { notify: deps.notify }), ...(deps.now === undefined ? {} : { now: deps.now }), ...(deps.origin === undefined ? {} : { origin: deps.origin }) },
        { repo: opts.repo },
      );
      print(report.message);
      for (const i of report.items) print(itemLine(i));
      if (report.outcome === 'ok') print(`${report.announced ? 'Told you. ' : ''}$${report.costUsd.toFixed(2)} on ${report.model}.`);
      return report.outcome === 'failed' ? 1 : 0;
    }
    case 'list': {
      await settleAndPrint(opts.home, deps, print);
      const items = (await readQueue(opts.home)).items.filter((i) => opts.all === true || i.status !== 'dismissed');
      if (items.length === 0) print('The triage queue is empty.');
      for (const i of items) {
        print(itemLine(i));
        if (i.note !== undefined) print(`    ${i.note}`);
      }
      return 0;
    }
    case 'act': {
      const [id, action] = opts.args;
      if (id === undefined || action === undefined || !(ACTIONS as readonly string[]).includes(action)) {
        print(USAGE);
        return 2;
      }
      await settleAndPrint(opts.home, deps, print);
      const makeHarness = deps.makeHarness ?? defaultHarness;
      const r = await actOn(
        opts.home,
        { github, jobs: harnessJobs({ harness: makeHarness(opts.home), launch: deps.launch ?? (() => undefined) }), ...(deps.now === undefined ? {} : { now: deps.now }), ...(deps.checkout === undefined ? {} : { checkout: deps.checkout }) },
        id,
        action as Action,
      );
      print(r.message);
      return 0;
    }
    default:
      print(USAGE);
      return opts.action === undefined ? 0 : 2;
  }
}

/** A notify callback over a dispatcher: it rejects when the message did not go, so the item stays unannounced. */
export const notifyVia = (dispatcher: { notify(e: UserEvent): Promise<{ delivery: string; error?: string | undefined }> }): NonNullable<TriageDeps['notify']> =>
  async (event) => {
    const r = await dispatcher.notify(event);
    if (r.delivery === 'failed') throw new Error(`the message to you failed: ${r.error ?? 'unknown error'}`);
  };
