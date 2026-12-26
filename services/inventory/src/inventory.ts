import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { LINUX_PS, linuxCpu, linuxHardware, linuxMemory, linuxOs, linuxUptime } from './linux.js';
import { firstLine, parseBootTime, parseDf, parseLoadAvg, parseMemoryFreePercent, parseProfiler, parsePs, parseVmStat, pressureLevel, type DiskRow, type ProcessGroup, type VmStat } from './parse.js';
import { mapPool, outputOf, type Run } from './run.js';

export interface ToolProbe {
  name: string;
  file: string;
  args: string[];
  timeoutMs?: number;
  /** Pick the version out of the output. The first line by default. */
  pick?: (output: string) => string | undefined;
}

const azVersion = (output: string): string | undefined => {
  try {
    const v = (JSON.parse(output) as Record<string, unknown>)['azure-cli'];
    return typeof v === 'string' ? v : undefined;
  } catch {
    return undefined;
  }
};

/** The tools whose versions the orchestrator should know. `git` and `python3` are macOS shims that open an install dialog, so they are guarded. */
export const TOOLS: readonly ToolProbe[] = [
  { name: 'node', file: 'node', args: ['--version'] },
  { name: 'npm', file: 'npm', args: ['--version'] },
  { name: 'pnpm', file: 'pnpm', args: ['--version'] },
  { name: 'python3', file: 'python3', args: ['--version'] },
  { name: 'conda', file: 'conda', args: ['--version'] },
  { name: 'java', file: 'java', args: ['-version'] },
  { name: 'go', file: 'go', args: ['version'] },
  { name: 'rustc', file: 'rustc', args: ['--version'] },
  { name: 'docker', file: 'docker', args: ['--version'] },
  { name: 'kubectl', file: 'kubectl', args: ['version', '--client'] },
  { name: 'terraform', file: 'terraform', args: ['version'] },
  { name: 'helm', file: 'helm', args: ['version', '--short'] },
  { name: 'az', file: 'az', args: ['version', '--output', 'json'], timeoutMs: 20_000, pick: azVersion },
  { name: 'gh', file: 'gh', args: ['--version'] },
  { name: 'git', file: 'git', args: ['--version'] },
  { name: 'claude', file: 'claude', args: ['--version'] },
  { name: 'openclaw', file: 'openclaw', args: ['--version'] },
  { name: 'codex', file: 'codex', args: ['--version'] },
];
const NEEDS_DEV_TOOLS = new Set(['git', 'python3']);

export interface Inventory {
  hardware: { model?: string; chip?: string; identifier?: string; arch?: string; cores?: number; performanceCores?: number; efficiencyCores?: number; memoryBytes?: number };
  os?: string;
  uptimeSeconds?: number;
  loadAverage?: [number, number, number];
  memory: { pressure?: string; freePercent?: number; vm?: VmStat };
  disks: DiskRow[];
  homeFolders: Array<{ name: string; kb: number }>;
  /** Folders left out of the size list, with the reason. */
  homeFoldersSkipped: string[];
  apps: string[];
  brew: { formulae?: string[]; casks?: string[] };
  nodeVersions: string[];
  tools: Array<{ name: string; version?: string }>;
  topCpu: ProcessGroup[];
  topMemory: ProcessGroup[];
  /** Probes that returned nothing, so the notes say what is missing and not that it does not exist. */
  unavailable: string[];
}

export interface InventoryOptions {
  run: Run;
  now: () => Date;
  homeDir: string;
  platform: NodeJS.Platform;
  applicationDirs: string[];
  /** How long the home folder sizes may take in all. */
  duBudgetMs: number;
}

const ok = async (run: Run, file: string, args: string[], timeoutMs?: number): Promise<string | undefined> => outputOf(await run(file, args, timeoutMs === undefined ? {} : { timeoutMs }));
const names = async (dir: string): Promise<string[]> => (await readdir(dir).catch(() => [] as string[])).sort((a, b) => a.localeCompare(b));
const lines = (text: string | undefined): string[] => (text ?? '').split('\n').map((l) => l.trim()).filter((l) => l !== '');

/** What differs between the systems: one reading of each, whichever commands it takes. */
interface SystemReadings {
  hardware: Inventory['hardware'];
  os?: string | undefined;
  uptimeSeconds?: number | undefined;
  loadAverage?: [number, number, number] | undefined;
  memory: Inventory['memory'];
}

async function hardware(run: Run): Promise<Inventory['hardware']> {
  const [chip, identifier, arch, cores, perf, eff, mem, profiler] = await Promise.all([
    ok(run, 'sysctl', ['-n', 'machdep.cpu.brand_string']),
    ok(run, 'sysctl', ['-n', 'hw.model']),
    ok(run, 'uname', ['-m']),
    ok(run, 'sysctl', ['-n', 'hw.ncpu']),
    ok(run, 'sysctl', ['-n', 'hw.perflevel0.physicalcpu']),
    ok(run, 'sysctl', ['-n', 'hw.perflevel1.physicalcpu']),
    ok(run, 'sysctl', ['-n', 'hw.memsize']),
    ok(run, 'system_profiler', ['SPHardwareDataType'], 15_000),
  ]);
  const p = parseProfiler(profiler ?? '');
  const num = (s: string | undefined): number | undefined => (s !== undefined && /^\d+$/.test(s) ? Number(s) : undefined);
  const hw: Inventory['hardware'] = {};
  const name = p.model ?? identifier;
  if (name !== undefined) hw.model = name;
  const chipName = p.chip ?? chip;
  if (chipName !== undefined) hw.chip = chipName;
  if (identifier !== undefined) hw.identifier = identifier;
  if (arch !== undefined) hw.arch = arch;
  if (num(cores) !== undefined) hw.cores = num(cores) as number;
  if (num(perf) !== undefined) hw.performanceCores = num(perf) as number;
  if (num(eff) !== undefined) hw.efficiencyCores = num(eff) as number;
  if (num(mem) !== undefined) hw.memoryBytes = num(mem) as number;
  return hw;
}

async function readMac(run: Run, now: () => Date): Promise<SystemReadings> {
  const [hw, osName, boot, load, vmText, pressureText, levelText] = await Promise.all([
    hardware(run),
    ok(run, 'sw_vers', []),
    ok(run, 'sysctl', ['-n', 'kern.boottime']),
    ok(run, 'sysctl', ['-n', 'vm.loadavg']),
    ok(run, 'vm_stat', []),
    ok(run, 'memory_pressure', [], 15_000),
    ok(run, 'sysctl', ['-n', 'kern.memorystatus_vm_pressure_level']),
  ]);
  const product = /ProductName:\s*(.+)/.exec(osName ?? '')?.[1];
  const version = /ProductVersion:\s*(.+)/.exec(osName ?? '')?.[1];
  const build = /BuildVersion:\s*(.+)/.exec(osName ?? '')?.[1];
  const bootSec = boot === undefined ? undefined : parseBootTime(boot);
  const vm = vmText === undefined ? undefined : parseVmStat(vmText);
  const freePercent = pressureText === undefined ? undefined : parseMemoryFreePercent(pressureText);
  const pressure = levelText === undefined ? undefined : pressureLevel(levelText);
  return {
    hardware: hw,
    os: version === undefined ? undefined : `${product ?? 'macOS'} ${version}${build === undefined ? '' : ` (${build})`}`,
    uptimeSeconds: bootSec === undefined ? undefined : Math.max(0, Math.floor(now().getTime() / 1000) - bootSec),
    loadAverage: load === undefined ? undefined : parseLoadAvg(load),
    memory: { ...(pressure === undefined ? {} : { pressure }), ...(freePercent === undefined ? {} : { freePercent }), ...(vm === undefined ? {} : { vm }) },
  };
}

async function readLinux(run: Run): Promise<SystemReadings> {
  const out = (file: string, args: string[]): Promise<string | undefined> => ok(run, file, args);
  const [hw, os, uptimeSeconds, cpu, memory] = await Promise.all([linuxHardware(out), linuxOs(out), linuxUptime(out), linuxCpu(out), linuxMemory(out)]);
  return { hardware: hw, os, uptimeSeconds, loadAverage: cpu?.load, memory: { ...(memory?.pressure === undefined ? {} : { pressure: memory.pressure }), ...(memory?.freePercent === undefined ? {} : { freePercent: memory.freePercent }) } };
}

async function homeFolders(run: Run, homeDir: string, budgetMs: number, now: () => Date): Promise<Pick<Inventory, 'homeFolders' | 'homeFoldersSkipped'>> {
  const entries = await readdir(homeDir, { withFileTypes: true }).catch(() => []);
  const dirs = entries.filter((e) => e.isDirectory() && e.name !== 'Library' && e.name !== '.Trash').map((e) => e.name);
  const deadline = now().getTime() + budgetMs;
  const skipped: string[] = entries.some((e) => e.name === 'Library') ? ['Library (left out on purpose)'] : [];
  const sized = await mapPool(dirs, 4, async (name) => {
    const left = deadline - now().getTime();
    if (left <= 0) return { name, why: 'time budget used up' };
    // du exits 1 when it meets a folder it may not read, but the total it printed is still useful.
    const r = await run('du', ['-skx', join(homeDir, name)], { timeoutMs: Math.min(20_000, left) });
    if (r.status === 'timeout') return { name, why: 'too slow to size' };
    const kb = /^(\d+)\s/.exec(r.stdout)?.[1];
    return kb === undefined ? { name, why: 'unreadable' } : { name, kb: Number(kb) };
  });
  const folders: Array<{ name: string; kb: number }> = [];
  for (const s of sized) {
    if ('kb' in s && s.kb !== undefined) folders.push({ name: s.name, kb: s.kb });
    else if ('why' in s) skipped.push(`${s.name} (${s.why})`);
  }
  return { homeFolders: folders.sort((a, b) => b.kb - a.kb).slice(0, 15), homeFoldersSkipped: skipped };
}

/** One pass over the machine. Every probe is independent and has an unavailable fallback, so nothing here throws. */
export async function collectInventory(o: InventoryOptions): Promise<Inventory> {
  const { run } = o;
  const unavailable: string[] = [];
  const need = <T>(label: string, value: T | undefined): T | undefined => {
    if (value === undefined) unavailable.push(label);
    return value;
  };
  const devTools = o.platform !== 'darwin' || (await run('xcode-select', ['-p'])).status === 0;
  const linux = o.platform === 'linux';
  const [system, df, ps, formulae, casks, nvm, versions, folders] = await Promise.all([
    linux ? readLinux(run) : readMac(run, o.now),
    ok(run, 'df', ['-h'], 15_000),
    ok(run, 'ps', linux ? LINUX_PS : ['-A', '-c', '-o', 'pcpu=', '-o', 'pmem=', '-o', 'comm=']),
    ok(run, 'brew', ['list', '--formula', '-1'], 20_000),
    ok(run, 'brew', ['list', '--cask', '-1'], 20_000),
    names(join(o.homeDir, '.nvm', 'versions', 'node')),
    mapPool(TOOLS, 6, async (t) => {
      if (NEEDS_DEV_TOOLS.has(t.name) && !devTools) return { name: t.name };
      const out = await ok(run, t.file, t.args, t.timeoutMs);
      const version = out === undefined ? undefined : (t.pick ?? firstLine)(out) || undefined;
      return version === undefined ? { name: t.name } : { name: t.name, version };
    }),
    homeFolders(run, o.homeDir, o.duBudgetMs, o.now),
  ]);

  const groups = ps === undefined ? undefined : parsePs(ps);
  need('hardware', system.hardware.model ?? system.hardware.chip);
  need('system version', system.os);
  need('uptime', system.uptimeSeconds);
  need('load average', system.loadAverage);
  need('memory pressure', system.memory.vm ?? system.memory.freePercent);
  need('disks', df);
  need('processes', groups);
  if (!linux) need('Homebrew', formulae ?? casks);

  const inventory: Inventory = {
    hardware: system.hardware,
    memory: system.memory,
    disks: df === undefined ? [] : parseDf(df),
    ...folders,
    apps: [...new Set((await Promise.all(o.applicationDirs.map(names))).flat().filter((n) => n.endsWith('.app')).map((n) => n.slice(0, -4)))].sort((a, b) => a.localeCompare(b)),
    brew: { ...(formulae === undefined ? {} : { formulae: lines(formulae) }), ...(casks === undefined ? {} : { casks: lines(casks) }) },
    nodeVersions: nvm,
    tools: versions,
    topCpu: [...(groups ?? [])].sort((a, b) => b.cpu - a.cpu).slice(0, 10),
    topMemory: [...(groups ?? [])].sort((a, b) => b.mem - a.mem).slice(0, 10),
    unavailable,
  };
  if (system.os !== undefined) inventory.os = system.os;
  if (system.uptimeSeconds !== undefined) inventory.uptimeSeconds = system.uptimeSeconds;
  if (system.loadAverage !== undefined) inventory.loadAverage = system.loadAverage;
  return inventory;
}
