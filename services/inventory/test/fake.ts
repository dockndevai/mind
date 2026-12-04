import type { Run, RunResult } from '../src/run.js';

type Reply = string | RunResult | ((args: readonly string[]) => string | RunResult);
const done = (r: string | RunResult): RunResult => (typeof r === 'string' ? { stdout: r, stderr: '', status: 0 } : r);

/**
 * A fake command runner. Rules match on `file` plus the argument list joined by spaces, first match wins.
 * An unmatched command is a program that is not installed.
 */
export function fakeRun(rules: Array<[RegExp, Reply]>): Run & { calls: string[] } {
  const calls: string[] = [];
  const run = (async (file: string, args: readonly string[]) => {
    const line = `${file} ${args.join(' ')}`.trim();
    calls.push(line);
    const rule = rules.find(([re]) => re.test(line));
    return rule === undefined ? { stdout: '', stderr: 'not found', status: 'missing' as const } : done(typeof rule[1] === 'function' ? rule[1](args) : rule[1]);
  }) as Run & { calls: string[] };
  run.calls = calls;
  return run;
}

export const VM_STAT = `Mach Virtual Memory Statistics: (page size of 16384 bytes)
Pages free:                               1000.
Pages active:                             2000.
Pages inactive:                           3000.
Pages speculative:                         500.
Pages wired down:                         4000.
Pages occupied by compressor:              250.
`;

export const DF = `Filesystem        Size    Used   Avail Capacity iused ifree %iused  Mounted on
/dev/disk3s1s1   460Gi    11Gi   300Gi     4%    426k  3.1G    0%   /
devfs            215Ki   215Ki     0Bi   100%     745     0  100%   /dev
/dev/disk3s6     460Gi   6.0Gi   300Gi     2%       6  3.1G    0%   /System/Volumes/VM
/dev/disk3s5     460Gi   140Gi   300Gi    32%    2.0M  3.1G    0%   /System/Volumes/Data
/dev/disk5s1     1.8Ti   900Gi   900Gi    50%    1.0M  9.0G    0%   /Volumes/Backup Drive
map auto_home      0Bi     0Bi     0Bi   100%       0     0  100%   /System/Volumes/Data/home
`;

export const PS = `  45.0   2.0 Google Chrome
  30.5   1.5 Google Chrome Helper (Renderer)
  12.0   0.5 node
   0.1  20.0 Slack
   0.0   9.5 WindowServer
`;

/** Rules for a Mac that answers every probe. */
export const MAC_RULES: Array<[RegExp, Reply]> = [
  [/^xcode-select -p/, '/Library/Developer/CommandLineTools'],
  [/^sysctl -n machdep.cpu.brand_string/, 'Apple M3 Pro'],
  [/^sysctl -n hw.model/, 'Mac15,6'],
  [/^sysctl -n hw.ncpu/, '12'],
  [/^sysctl -n hw.perflevel0.physicalcpu/, '6'],
  [/^sysctl -n hw.perflevel1.physicalcpu/, '6'],
  [/^sysctl -n hw.memsize/, String(36 * 1024 ** 3)],
  [/^sysctl -n kern.boottime/, `{ sec = ${Math.floor(Date.parse('2026-12-05T10:00:00Z') / 1000) - 3 * 86400 - 5 * 3600}, usec = 0 } Mon Jan 12 2026`],
  [/^sysctl -n vm.loadavg/, '{ 2.48 2.31 2.20 }'],
  [/^sysctl -n kern.memorystatus_vm_pressure_level/, '1'],
  [/^uname -m/, 'arm64'],
  [/^system_profiler/, '    Model Name: MacBook Pro\n      Chip: Apple M3 Pro\n'],
  [/^sw_vers/, 'ProductName:\t\tmacOS\nProductVersion:\t\t15.4\nBuildVersion:\t\t24E248\n'],
  [/^vm_stat/, VM_STAT],
  [/^memory_pressure/, 'The system has 38654705664 (2359296 pages with a page size of 16384).\nSystem-wide memory free percentage: 54%\n'],
  [/^df -h/, DF],
  [/^ps /, PS],
  [/^du -skx (.+)$/, (args) => `${(args[1] as string).endsWith('big') ? 5_000_000 : 1024}\t${args[1]}`],
  [/^brew list --formula/, 'git\nnode\n'],
  [/^brew list --cask/, 'iterm2\n'],
  [/^node --version/, 'v24.23.0'],
  [/^java -version/, { stdout: '', stderr: 'openjdk version "21.0.2"\nOpenJDK Runtime', status: 0 }],
  [/^az version/, '{"azure-cli": "2.70.0", "extensions": {}}'],
  [/^git --version/, 'git version 2.50.0'],
];
