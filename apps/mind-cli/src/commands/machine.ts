import { liveSnapshot, renderLive, runMachineScan, type LiveOptions, type LiveSnapshot, type ScanOptions, type ScanSummary } from '@openclaw-mind/inventory';

type Print = (line: string) => void;

export interface MachineOptions {
  home: string;
  action: string | undefined;
  /** `--root`, repeatable: where to look for git repositories. */
  roots: string[];
}

const USAGE = `Usage:
  mind machine scan [--root <dir>]... [--home <dir>]
  mind machine live
scan looks at this Mac and writes machine.md (hardware, disks, apps, tools, load) and repos.md (every git repository, newest
commit first) into each orchestrator's workspace memory/ folder, and the repository list as state/machine/repos.json.
live prints the machine as it is right now: free disk, memory, CPU load, the busiest programs, battery, thermal state and uptime.
It reads git metadata only. --root sets where to look for repositories (default: your home directory, 4 levels deep).`;

/** `mind machine scan`. `scan` is replaced in tests. */
export async function runMachine(
  opts: MachineOptions,
  print: Print,
  scan: (o: ScanOptions) => Promise<ScanSummary> = runMachineScan,
  live: (o: LiveOptions) => Promise<LiveSnapshot> = liveSnapshot,
): Promise<number> {
  if (opts.action === 'live') {
    print(renderLive(await live({})));
    return 0;
  }
  if (opts.action !== 'scan') {
    print(USAGE);
    return opts.action === undefined ? 0 : 2;
  }
  const s = await scan({ home: opts.home, ...(opts.roots.length === 0 ? {} : { roots: opts.roots }) });
  print(`Scanned this machine: ${s.counts.repos} git repositories (${s.counts.registered} registered as MIND projects), ${s.counts.apps} apps, ${s.counts.brewFormulae} Homebrew formulae and ${s.counts.brewCasks} casks, ${s.counts.tools} tools.`);
  for (const file of s.written) print(`Wrote ${file}`);
  print(`Wrote ${s.reposFile}`);
  if (s.written.length === 0) print('No orchestrator workspace to write into yet. Run mind setup.');
  for (const id of s.skipped) print(`Skipped ${id}: its workspace folder does not exist.`);
  if (s.truncated) print('The search for repositories ran out of time, so the list may be incomplete.');
  if (s.unavailable.length > 0) print(`Could not read: ${s.unavailable.join(', ')}.`);
  return 0;
}
