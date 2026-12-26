import { homedir } from 'node:os';
import { LINUX_PS, linuxBattery, linuxCpu, linuxMemory, linuxUptime } from './linux.js';
import { formatUptime, parseBootTime, parseDf, parseLoadAvg, parseMemoryFreePercent, parsePs, pressureLevel, type ProcessGroup } from './parse.js';
import { execRun, outputOf, type Run } from './run.js';

/** `mind_machine_live`: what the machine is doing right now. Read-only, fixed commands, nothing the caller types reaches a shell. */

export const LIVE_SECTIONS = ['disks', 'memory', 'cpu', 'processes', 'battery', 'thermal', 'uptime'] as const;
export type LiveSection = (typeof LIVE_SECTIONS)[number];

export const UNAVAILABLE = 'unavailable' as const;
export type Unavailable = typeof UNAVAILABLE;

export interface LiveDisk {
  volume: string;
  mount: string;
  sizeBytes: number;
  usedBytes: number;
  freeBytes: number;
  usedPercent: number;
}
export interface LiveMemory {
  pressure?: string;
  freePercent?: number;
  swapUsedBytes?: number;
}
export interface LiveCpu {
  load: [number, number, number];
  cores?: number;
}
export interface LiveBattery {
  /** False on a Mac with no battery. */
  present: boolean;
  source: 'ac' | 'battery' | 'unknown';
  percent?: number;
  state?: string;
  /** `4:12`, or absent while macOS has no estimate. */
  remaining?: string;
}
export interface LiveThermal {
  state: 'nominal' | 'throttled';
  /** `CPU_Speed_Limit`, in percent, when macOS reports one. */
  cpuSpeedLimit?: number;
}

export interface LiveSnapshot {
  takenAt: string;
  disks?: LiveDisk[] | Unavailable;
  memory?: LiveMemory | Unavailable;
  cpu?: LiveCpu | Unavailable;
  processes?: { byCpu: ProcessGroup[]; byMemory: ProcessGroup[] } | Unavailable;
  battery?: LiveBattery | Unavailable;
  thermal?: LiveThermal | Unavailable;
  uptimeSeconds?: number | Unavailable;
}

export interface LiveOptions {
  /** Only these sections are read. Default: all this system can answer, which on Linux leaves out `thermal`. */
  sections?: readonly LiveSection[];
  run?: Run;
  now?: () => Date;
  homeDir?: string;
  platform?: NodeJS.Platform;
  timeoutMs?: number;
}

export const LIVE_TIMEOUT_MS = 5_000;
export const TOP_PROCESSES = 5;

/** `df -k` rows to bytes. The system helper volumes are already left out by `parseDf`. */
export function parseDisks(text: string): LiveDisk[] {
  return parseDf(text).flatMap((r) => {
    const size = Number(r.size) * 1024;
    const used = Number(r.used) * 1024;
    const free = Number(r.available) * 1024;
    const pct = Number(r.capacity.replace('%', ''));
    return [size, used, free, pct].every(Number.isFinite) ? [{ volume: r.filesystem, mount: r.mount, sizeBytes: size, usedBytes: used, freeBytes: free, usedPercent: pct }] : [];
  });
}

/** `total = 2048.00M  used = 1024.25M  free = 1023.75M  (encrypted)` to bytes used. */
export function parseSwapUsed(text: string): number | undefined {
  const m = /used\s*=\s*([\d.]+)([KMG])/.exec(text);
  return m === null ? undefined : Math.round(Number(m[1]) * ({ K: 1024, M: 1024 ** 2, G: 1024 ** 3 }[m[2] as 'K' | 'M' | 'G']));
}

/** `pmset -g batt`. A Mac with no `InternalBattery` line has no battery. */
export function parseBattery(text: string): LiveBattery | undefined {
  const src = /Now drawing from '([^']*)'/.exec(text)?.[1];
  if (src === undefined) return undefined;
  const source = /AC/i.test(src) ? 'ac' : /Battery/i.test(src) ? 'battery' : 'unknown';
  const row = /InternalBattery[^\n]*?(\d+)%;\s*([^;\n]+?)(?:;\s*([^\n]*))?$/m.exec(text);
  if (row === null) return { present: false, source };
  const remaining = /(\d+:\d+) remaining/.exec(row[3] ?? '')?.[1];
  return { present: true, source, percent: Number(row[1]), state: (row[2] as string).trim(), ...(remaining === undefined || remaining === '0:00' ? {} : { remaining }) };
}

/** `pmset -g therm`: a recorded limit below 100 means macOS is slowing the CPU down. */
export function parseThermal(text: string): LiveThermal | undefined {
  if (!/warning level|CPU_|Speed_Limit/i.test(text)) return undefined;
  const limit = /CPU_Speed_Limit\s*=\s*(\d+)/.exec(text)?.[1];
  const speed = limit === undefined ? undefined : Number(limit);
  return { state: speed !== undefined && speed < 100 ? 'throttled' : 'nominal', ...(speed === undefined ? {} : { cpuSpeedLimit: speed }) };
}

const present = <T>(value: T | undefined): T | Unavailable => (value === undefined ? UNAVAILABLE : value);

/**
 * Reads the requested sections at once. A section whose command fails, times out or prints something unrecognised is `unavailable`.
 * Every command has a fixed argument list and a short timeout, so the whole call takes about one timeout.
 */
export async function liveSnapshot(opts: LiveOptions = {}): Promise<LiveSnapshot> {
  const run = opts.run ?? execRun(opts.homeDir ?? homedir());
  const now = opts.now ?? (() => new Date());
  const timeoutMs = opts.timeoutMs ?? LIVE_TIMEOUT_MS;
  const linux = (opts.platform ?? process.platform) === 'linux';
  const wanted = new Set<LiveSection>(opts.sections ?? LIVE_SECTIONS.filter((s) => !linux || s !== 'thermal'));
  const out = async (file: string, args: string[]): Promise<string | undefined> => outputOf(await run(file, args, { timeoutMs }));

  const readers: Record<LiveSection, () => Promise<unknown>> = {
    disks: async () => {
      const df = await out('df', ['-k']);
      const disks = df === undefined ? undefined : parseDisks(df);
      return disks === undefined || disks.length === 0 ? undefined : disks;
    },
    memory: async () => {
      if (linux) return linuxMemory(out);
      const [level, pressure, swap] = await Promise.all([out('sysctl', ['-n', 'kern.memorystatus_vm_pressure_level']), out('memory_pressure', []), out('sysctl', ['-n', 'vm.swapusage'])]);
      const level_ = level === undefined ? undefined : pressureLevel(level);
      const free = pressure === undefined ? undefined : parseMemoryFreePercent(pressure);
      const swapUsed = swap === undefined ? undefined : parseSwapUsed(swap);
      if (level_ === undefined && free === undefined && swapUsed === undefined) return undefined;
      return { ...(level_ === undefined ? {} : { pressure: level_ }), ...(free === undefined ? {} : { freePercent: free }), ...(swapUsed === undefined ? {} : { swapUsedBytes: swapUsed }) } satisfies LiveMemory;
    },
    cpu: async () => {
      if (linux) return linuxCpu(out);
      const [loadText, ncpu] = await Promise.all([out('sysctl', ['-n', 'vm.loadavg']), out('sysctl', ['-n', 'hw.ncpu'])]);
      const load = loadText === undefined ? undefined : parseLoadAvg(loadText);
      if (load === undefined) return undefined;
      return { load, ...(ncpu !== undefined && /^\d+$/.test(ncpu) ? { cores: Number(ncpu) } : {}) } satisfies LiveCpu;
    },
    processes: async () => {
      const ps = await out('ps', linux ? LINUX_PS : ['-A', '-c', '-o', 'pcpu=', '-o', 'pmem=', '-o', 'comm=']);
      const groups = ps === undefined ? undefined : parsePs(ps);
      if (groups === undefined || groups.length === 0) return undefined;
      const top = (key: 'cpu' | 'mem'): ProcessGroup[] => [...groups].sort((a, b) => b[key] - a[key]).slice(0, TOP_PROCESSES);
      return { byCpu: top('cpu'), byMemory: top('mem') };
    },
    battery: async () => {
      if (linux) return linuxBattery(run, out, timeoutMs);
      const text = await out('pmset', ['-g', 'batt']);
      return text === undefined ? undefined : parseBattery(text);
    },
    thermal: async () => {
      const text = await out('pmset', ['-g', 'therm']);
      return text === undefined ? undefined : parseThermal(text);
    },
    uptime: async () => {
      if (linux) return linuxUptime(out);
      const boot = await out('sysctl', ['-n', 'kern.boottime']);
      const sec = boot === undefined ? undefined : parseBootTime(boot);
      return sec === undefined ? undefined : Math.max(0, Math.floor(now().getTime() / 1000) - sec);
    },
  };

  const sections = LIVE_SECTIONS.filter((s) => wanted.has(s));
  const values = await Promise.all(sections.map((s) => readers[s]().catch(() => undefined)));
  const snapshot: Record<string, unknown> = { takenAt: now().toISOString() };
  sections.forEach((s, i) => {
    const key = s === 'uptime' ? 'uptimeSeconds' : s;
    snapshot[key] = present(values[i]);
  });
  return snapshot as unknown as LiveSnapshot;
}

const GIB = 1024 ** 3;
const size = (bytes: number): string => (bytes >= GIB ? `${(bytes / GIB).toFixed(bytes >= 10 * GIB ? 0 : 1)} GB` : `${Math.round(bytes / 1024 ** 2)} MB`);
const procLine = (g: ProcessGroup, key: 'cpu' | 'mem'): string => `${g.name} ${g[key].toFixed(1)}%${g.count > 1 ? ` (${g.count} processes)` : ''}`;

/** The snapshot as short readable text. Sections that were not asked for are left out. */
export function renderLive(s: LiveSnapshot): string {
  const lines = [`Machine right now (${s.takenAt}):`];
  const bad = (label: string): string => `${label}: unavailable (the command failed or printed nothing recognisable)`;
  if (s.disks !== undefined) {
    if (s.disks === UNAVAILABLE) lines.push(bad('Disks'));
    else for (const d of s.disks) lines.push(`Disk ${d.mount}: ${size(d.freeBytes)} free of ${size(d.sizeBytes)}, ${d.usedPercent}% used (${d.volume})`);
  }
  if (s.memory !== undefined) {
    const m = s.memory;
    if (m === UNAVAILABLE) lines.push(bad('Memory'));
    else {
      const parts = [m.pressure === undefined ? undefined : `pressure ${m.pressure}`, m.freePercent === undefined ? undefined : `${m.freePercent}% free`, m.swapUsedBytes === undefined ? undefined : `swap used ${size(m.swapUsedBytes)}`];
      lines.push(`Memory: ${parts.filter((p) => p !== undefined).join(', ')}`);
    }
  }
  if (s.cpu !== undefined) {
    lines.push(s.cpu === UNAVAILABLE ? bad('CPU') : `CPU load (1/5/15 min): ${s.cpu.load.join(' / ')}${s.cpu.cores === undefined ? '' : ` on ${s.cpu.cores} cores`}`);
  }
  if (s.processes !== undefined) {
    if (s.processes === UNAVAILABLE) lines.push(bad('Processes'));
    else {
      lines.push(`Top by CPU: ${s.processes.byCpu.map((g) => procLine(g, 'cpu')).join(', ')}`);
      lines.push(`Top by memory: ${s.processes.byMemory.map((g) => procLine(g, 'mem')).join(', ')}`);
    }
  }
  if (s.battery !== undefined) {
    const b = s.battery;
    if (b === UNAVAILABLE) lines.push(bad('Battery'));
    else if (!b.present) lines.push(`Battery: none (on ${b.source === 'ac' ? 'AC power' : b.source})`);
    else lines.push(`Battery: ${b.percent}%, ${b.state}, on ${b.source === 'ac' ? 'AC power' : b.source === 'battery' ? 'battery' : 'unknown power'}${b.remaining === undefined ? '' : `, ${b.remaining} remaining`}`);
  }
  if (s.thermal !== undefined) {
    const t = s.thermal;
    lines.push(t === UNAVAILABLE ? bad('Thermal') : `Thermal: ${t.state}${t.cpuSpeedLimit === undefined ? '' : ` (CPU speed limit ${t.cpuSpeedLimit}%)`}`);
  }
  if (s.uptimeSeconds !== undefined) lines.push(s.uptimeSeconds === UNAVAILABLE ? bad('Uptime') : `Uptime: ${formatUptime(s.uptimeSeconds)}`);
  return lines.join('\n');
}
