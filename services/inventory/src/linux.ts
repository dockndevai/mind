import type { Inventory } from './inventory.js';
import type { LiveBattery, LiveCpu, LiveMemory } from './live.js';
import { parseLoadAvg } from './parse.js';
import type { Run } from './run.js';

/** What the scan and the live read ask a Linux machine: `/proc`, `/sys` and a few standard programs. macOS has its own commands. */

type Out = (file: string, args: string[]) => Promise<string | undefined>;

/** Below these shares of memory still available, Linux has no single pressure level to ask for, so MIND names one. */
const CRITICAL_FREE_PERCENT = 5;
const WARNING_FREE_PERCENT = 10;

/** `ps` without the macOS `-c`, which procps refuses next to `-o`. `comm` is already the bare program name here. */
export const LINUX_PS = ['-A', '-o', 'pcpu=', '-o', 'pmem=', '-o', 'comm='];

const number = (text: string | undefined): number | undefined => (text !== undefined && /^\d+$/.test(text) ? Number(text) : undefined);

/** `/proc/meminfo`, in bytes. `MemAvailable` counts the cache the kernel can give back, so it is what is really free. */
export function parseMeminfo(text: string): { totalBytes: number; memory: LiveMemory } | undefined {
  const bytes = (key: string): number | undefined => {
    const kb = number(new RegExp(`^${key}:\\s+(\\d+) kB`, 'm').exec(text)?.[1]);
    return kb === undefined ? undefined : kb * 1024;
  };
  const total = bytes('MemTotal');
  const available = bytes('MemAvailable');
  if (total === undefined || total === 0 || available === undefined) return undefined;
  const freePercent = Math.round((available / total) * 100);
  const swapTotal = bytes('SwapTotal');
  const swapFree = bytes('SwapFree');
  return {
    totalBytes: total,
    memory: {
      pressure: freePercent < CRITICAL_FREE_PERCENT ? 'critical' : freePercent < WARNING_FREE_PERCENT ? 'warning' : 'normal',
      freePercent,
      ...(swapTotal === undefined || swapFree === undefined ? {} : { swapUsedBytes: swapTotal - swapFree }),
    },
  };
}

/** The `uevent` files of `/sys/class/power_supply`. A battery inside a mouse or a headset (`SCOPE=Device`) is not the computer's. */
export function parsePowerSupplies(uevents: readonly string[]): LiveBattery {
  const value = (text: string, key: string): string | undefined => new RegExp(`^POWER_SUPPLY_${key}=(.*)$`, 'm').exec(text)?.[1];
  const battery = uevents.find((u) => value(u, 'TYPE') === 'Battery' && value(u, 'SCOPE') !== 'Device');
  const percent = battery === undefined ? undefined : number(value(battery, 'CAPACITY'));
  if (battery === undefined || percent === undefined) return { present: false, source: battery === undefined ? 'ac' : 'unknown' };
  const state = (value(battery, 'STATUS') ?? 'unknown').toLowerCase();
  return { present: true, source: state === 'discharging' ? 'battery' : state === 'unknown' ? 'unknown' : 'ac', percent, state };
}

/** `/proc/uptime`: seconds since boot, then idle time. */
export const parseUptime = (text: string): number | undefined => {
  const s = /^(\d+)(?:\.\d+)?\s/.exec(`${text} `)?.[1];
  return s === undefined ? undefined : Number(s);
};

export const linuxMemory = async (out: Out): Promise<LiveMemory | undefined> => parseMeminfo((await out('cat', ['/proc/meminfo'])) ?? '')?.memory;

export async function linuxCpu(out: Out): Promise<LiveCpu | undefined> {
  const [loadText, nproc] = await Promise.all([out('cat', ['/proc/loadavg']), out('nproc', [])]);
  const load = loadText === undefined ? undefined : parseLoadAvg(loadText);
  const cores = number(nproc);
  return load === undefined ? undefined : { load, ...(cores === undefined ? {} : { cores }) };
}

/** Servers and virtual machines have an empty folder there, or none, which means no battery and not a failed read. */
export async function linuxBattery(run: Run, out: Out, timeoutMs: number): Promise<LiveBattery | undefined> {
  const dir = '/sys/class/power_supply';
  const listed = await run('ls', [dir], { timeoutMs });
  if (listed.status === 'timeout' || listed.status === 'missing') return undefined;
  const supplies = listed.status === 0 ? listed.stdout.split('\n').filter((n) => /^[\w.:-]+$/.test(n)) : [];
  const uevents = await Promise.all(supplies.map((n) => out('cat', [`${dir}/${n}/uevent`])));
  return parsePowerSupplies(uevents.filter((u) => u !== undefined));
}

export const linuxUptime = async (out: Out): Promise<number | undefined> => parseUptime((await out('cat', ['/proc/uptime'])) ?? '');

/** `PRETTY_NAME` of `/etc/os-release`: `Ubuntu 24.04.5 LTS`. */
export const linuxOs = async (out: Out): Promise<string | undefined> => /^PRETTY_NAME="?([^"\n]+)"?$/m.exec((await out('cat', ['/etc/os-release'])) ?? '')?.[1];

export async function linuxHardware(out: Out): Promise<Inventory['hardware']> {
  const [model, cpu, arch, nproc, meminfo] = await Promise.all([
    out('cat', ['/sys/class/dmi/id/product_name']),
    out('lscpu', []),
    out('uname', ['-m']),
    out('nproc', []),
    out('cat', ['/proc/meminfo']),
  ]);
  const chip = /^Model name:\s*(.+)$/m.exec(cpu ?? '')?.[1]?.trim();
  const cores = number(nproc);
  const total = parseMeminfo(meminfo ?? '')?.totalBytes;
  return {
    ...(model === undefined ? {} : { model }),
    // A virtual machine often prints `-` here.
    ...(chip === undefined || chip === '-' ? {} : { chip }),
    ...(arch === undefined ? {} : { arch }),
    ...(cores === undefined ? {} : { cores }),
    ...(total === undefined ? {} : { memoryBytes: total }),
  };
}
