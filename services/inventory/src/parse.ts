/** Pure parsers for the commands the scan runs. Each returns undefined for output it does not recognise. */

const GB = 1024 ** 3;
export const gb = (bytes: number): string => `${(bytes / GB).toFixed(bytes >= 10 * GB ? 0 : 1)} GB`;
export const kbHuman = (kb: number): string => (kb >= 1024 ** 2 ? `${(kb / 1024 ** 2).toFixed(1)} GB` : kb >= 1024 ? `${Math.round(kb / 1024)} MB` : `${kb} KB`);

export const firstLine = (text: string, max = 120): string => (text.split('\n').find((l) => l.trim() !== '') ?? '').trim().slice(0, max);

export interface VmStat {
  freeBytes: number;
  activeBytes: number;
  inactiveBytes: number;
  wiredBytes: number;
  compressedBytes: number;
}

export function parseVmStat(text: string): VmStat | undefined {
  const size = /page size of (\d+) bytes/.exec(text)?.[1];
  if (size === undefined) return undefined;
  const pages = (label: string): number => Number(new RegExp(`^${label}:\\s+(\\d+)`, 'm').exec(text)?.[1] ?? 0);
  const bytes = (n: number): number => n * Number(size);
  return {
    freeBytes: bytes(pages('Pages free') + pages('Pages speculative')),
    activeBytes: bytes(pages('Pages active')),
    inactiveBytes: bytes(pages('Pages inactive')),
    wiredBytes: bytes(pages('Pages wired down')),
    compressedBytes: bytes(pages('Pages occupied by compressor')),
  };
}

/** `System-wide memory free percentage: 54%`. */
export const parseMemoryFreePercent = (text: string): number | undefined => {
  const m = /memory free percentage:\s*(\d+)%/.exec(text)?.[1];
  return m === undefined ? undefined : Number(m);
};

/** `kern.memorystatus_vm_pressure_level`: 1 normal, 2 warning, 4 critical. */
export const pressureLevel = (value: string): string | undefined => ({ '1': 'normal', '2': 'warning', '4': 'critical' })[value.trim()];

export interface DiskRow {
  filesystem: string;
  size: string;
  used: string;
  available: string;
  capacity: string;
  mount: string;
}

/** Real volumes from `df -h`: device-backed, with the macOS system helper volumes left out. */
export function parseDf(text: string): DiskRow[] {
  const rows: DiskRow[] = [];
  for (const line of text.split('\n')) {
    const mac = /^(\/dev\/\S+)\s+(\S+)\s+(\S+)\s+(\S+)\s+(\d+%)\s+\S+\s+\S+\s+\d+%\s+(.+)$/.exec(line);
    const other = mac ?? /^(\/dev\/\S+)\s+(\S+)\s+(\S+)\s+(\S+)\s+(\d+%)\s+(.+)$/.exec(line);
    if (other === null) continue;
    const [, filesystem, size, used, available, capacity, mount] = other as unknown as [string, string, string, string, string, string, string];
    if (mount.startsWith('/System/Volumes/') && mount !== '/System/Volumes/Data') continue;
    if (mount.startsWith('/private/var/') || mount.startsWith('/Library/Developer/CoreSimulator')) continue;
    rows.push({ filesystem, size, used, available, capacity, mount });
  }
  return rows;
}

/** `{ sec = 1764000000, usec = 0 } Fri ...` to epoch seconds. */
export const parseBootTime = (text: string): number | undefined => {
  const m = /sec\s*=\s*(\d+)/.exec(text)?.[1];
  return m === undefined ? undefined : Number(m);
};

/** `{ 2.48 2.31 2.20 }`. */
export function parseLoadAvg(text: string): [number, number, number] | undefined {
  const m = /([\d.]+)\s+([\d.]+)\s+([\d.]+)/.exec(text);
  return m === null ? undefined : [Number(m[1]), Number(m[2]), Number(m[3])];
}

export const formatUptime = (seconds: number): string => {
  const d = Math.floor(seconds / 86400);
  const h = Math.floor((seconds % 86400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  return d > 0 ? `${d}d ${h}h` : h > 0 ? `${h}h ${m}m` : `${m}m`;
};

export interface ProcessGroup {
  name: string;
  cpu: number;
  mem: number;
  count: number;
}

/**
 * `ps -A -c -o pcpu= -o pmem= -o comm=`: the executable name only, so no argument can reach the output.
 * Helper processes of one program are added together, so a browser shows as one row.
 */
export function parsePs(text: string): ProcessGroup[] {
  const groups = new Map<string, ProcessGroup>();
  for (const line of text.split('\n')) {
    const m = /^\s*([\d.]+)\s+([\d.]+)\s+(.+?)\s*$/.exec(line);
    if (m === null) continue;
    // Node names its main thread, and Linux reports that name for the whole program.
    const name = (m[3] as string).replace(/ Helper.*$/, '').replace(/^MainThread$/, 'node');
    const g = groups.get(name) ?? { name, cpu: 0, mem: 0, count: 0 };
    g.cpu += Number(m[1]);
    g.mem += Number(m[2]);
    g.count += 1;
    groups.set(name, g);
  }
  return [...groups.values()];
}

/** `Model Name: MacBook Pro` style lines from `system_profiler SPHardwareDataType`. */
export function parseProfiler(text: string): { model?: string; chip?: string } {
  const pick = (label: string): string | undefined => new RegExp(`^\\s*${label}:\\s*(.+)$`, 'm').exec(text)?.[1]?.trim();
  const model = pick('Model Name');
  const chip = pick('Chip');
  return { ...(model === undefined ? {} : { model }), ...(chip === undefined ? {} : { chip }) };
}

/** The part of a remote URL that is safe to store: no userinfo, no query, no fragment. */
export function sanitizeRemote(url: string): string {
  const raw = url.trim();
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) {
    try {
      const u = new URL(raw);
      u.password = '';
      if (u.protocol !== 'ssh:' && u.protocol !== 'git+ssh:') u.username = '';
      u.search = '';
      u.hash = '';
      return u.toString().replace(/\/$/, '');
    } catch {
      return '';
    }
  }
  // scp-like `user@host:owner/repo.git`, possibly with a password.
  const scp = /^(?:([^@/:\s]+)(?::[^@/\s]*)?@)?([^@/:\s]+):(.+)$/.exec(raw);
  if (scp !== null) {
    const [, user, host, path] = scp;
    const hasPassword = /^[^@/:\s]+:[^@/\s]*@/.test(raw);
    return `${user !== undefined && !hasPassword ? `${user}@` : ''}${host}:${(path as string).replace(/[?#].*$/, '')}`;
  }
  // A local path remote: nothing to strip.
  return raw.replace(/[?#].*$/, '');
}

/** `owner/repo` from a remote URL. */
export function remoteNameOf(remote: string): string | undefined {
  const parts = remote.replace(/\.git$/, '').split(/[/:]/).filter((p) => p !== '');
  return parts.length >= 2 ? parts.slice(-2).join('/') : undefined;
}
