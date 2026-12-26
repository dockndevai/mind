import { describe, expect, it } from 'vitest';
import { liveSnapshot, parseBattery, parseSwapUsed, parseThermal, renderLive, type LiveSnapshot } from '../src/live.js';
import { fakeRun, PS } from './fake.js';

const NOW = new Date('2026-12-05T10:00:00Z');
const BOOT = Math.floor(NOW.getTime() / 1000) - 3 * 86400 - 5 * 3600;

// Real macOS formats (df -k, pmset, sysctl).
const DF_K = `Filesystem   1024-blocks      Used Available Capacity iused ifree %iused  Mounted on
/dev/disk3s1s1   482797652  11534336 314572800     4%  426000  3.1G    0%   /
devfs                  215       215         0   100%     745     0  100%   /dev
/dev/disk3s5     482797652 146800640 314572800    32%  2.0M  3.1G    0%   /System/Volumes/Data
/dev/disk3s6     482797652   6291456 314572800     2%       6  3.1G    0%   /System/Volumes/VM
/dev/disk5s1    1932735283 943718400 943718400    50%  1.0M  9.0G    0%   /Volumes/Backup Drive
`;
const BATT_AC = `Now drawing from 'AC Power'\n -InternalBattery-0 (id=37486691)\t100%; charged; 0:00 remaining present: true\n`;
const BATT_DISCHARGING = `Now drawing from 'Battery Power'\n -InternalBattery-0 (id=37486691)\t83%; discharging; 4:12 remaining present: true\n`;
const BATT_CHARGING = `Now drawing from 'AC Power'\n -InternalBattery-0 (id=37486691)\t41%; charging; 1:05 remaining present: true\n`;
const BATT_NONE = `Now drawing from 'AC Power'\n`;
const THERM_OK = `Note: No thermal warning level has been recorded\nNote: No performance warning level has been recorded\nNote: No CPU power status has been recorded\n`;
const THERM_HOT = `Note: No thermal warning level has been recorded\nCPU_Scheduler_Limit \t= 100\nCPU_Available_CPUs \t= 12\nCPU_Speed_Limit \t= 70\n`;

const RULES: Parameters<typeof fakeRun>[0] = [
  [/^df -k/, DF_K],
  [/^sysctl -n kern.memorystatus_vm_pressure_level/, '2'],
  [/^memory_pressure/, 'System-wide memory free percentage: 54%\n'],
  [/^sysctl -n vm.swapusage/, 'total = 2048.00M  used = 1024.25M  free = 1023.75M  (encrypted)'],
  [/^sysctl -n vm.loadavg/, '{ 2.48 2.31 2.20 }'],
  [/^sysctl -n hw.ncpu/, '12'],
  [/^ps /, PS],
  [/^pmset -g batt/, BATT_DISCHARGING],
  [/^pmset -g therm/, THERM_HOT],
  [/^sysctl -n kern.boottime/, `{ sec = ${BOOT}, usec = 0 } Mon Jan 12 2026`],
];

const snap = (rules = RULES, sections?: Parameters<typeof liveSnapshot>[0] extends infer O ? (O extends { sections?: infer S } ? S : never) : never) =>
  liveSnapshot({ run: fakeRun(rules), now: () => NOW, platform: 'darwin', ...(sections === undefined ? {} : { sections }) });

describe('liveSnapshot', () => {
  it('reads every section', async () => {
    const s = await snap();
    expect(s.takenAt).toBe('2026-12-05T10:00:00.000Z');
    expect(s.disks).toEqual([
      { volume: '/dev/disk3s1s1', mount: '/', sizeBytes: 482797652 * 1024, usedBytes: 11534336 * 1024, freeBytes: 314572800 * 1024, usedPercent: 4 },
      { volume: '/dev/disk3s5', mount: '/System/Volumes/Data', sizeBytes: 482797652 * 1024, usedBytes: 146800640 * 1024, freeBytes: 314572800 * 1024, usedPercent: 32 },
      { volume: '/dev/disk5s1', mount: '/Volumes/Backup Drive', sizeBytes: 1932735283 * 1024, usedBytes: 943718400 * 1024, freeBytes: 943718400 * 1024, usedPercent: 50 },
    ]);
    expect(s.memory).toEqual({ pressure: 'warning', freePercent: 54, swapUsedBytes: Math.round(1024.25 * 1024 ** 2) });
    expect(s.cpu).toEqual({ load: [2.48, 2.31, 2.2], cores: 12 });
    expect(s.battery).toEqual({ present: true, source: 'battery', percent: 83, state: 'discharging', remaining: '4:12' });
    expect(s.thermal).toEqual({ state: 'throttled', cpuSpeedLimit: 70 });
    expect(s.uptimeSeconds).toBe(3 * 86400 + 5 * 3600);
  });

  it('groups processes by program and keeps the top 5 by CPU and by memory', async () => {
    const s = await snap();
    if (s.processes === undefined || s.processes === 'unavailable') throw new Error('no processes');
    expect(s.processes.byCpu[0]).toMatchObject({ name: 'Google Chrome', count: 2 });
    expect(s.processes.byCpu[0]?.cpu).toBeCloseTo(75.5);
    expect(s.processes.byMemory.map((g) => g.name)).toEqual(['Slack', 'WindowServer', 'Google Chrome', 'node']);
    const many = Array.from({ length: 9 }, (_, i) => `  ${i}.0   ${i}.0 prog${i}`).join('\n');
    const big = await snap([[/^ps /, many], ...RULES]);
    if (big.processes === undefined || big.processes === 'unavailable') throw new Error('no processes');
    expect(big.processes.byCpu.map((g) => g.name)).toEqual(['prog8', 'prog7', 'prog6', 'prog5', 'prog4']);
  });

  it('marks only the failing section unavailable', async () => {
    const s = await snap(RULES.filter(([re]) => !/df|pmset -g batt|loadavg/.test(re.source)));
    expect(s.disks).toBe('unavailable');
    expect(s.battery).toBe('unavailable');
    expect(s.cpu).toBe('unavailable');
    expect(s.memory).toMatchObject({ pressure: 'warning' });
    expect(s.thermal).toMatchObject({ state: 'throttled' });
  });

  it('treats a failed or timed out command, and unrecognised output, as unavailable', async () => {
    const s = await snap([
      [/^df -k/, { stdout: '', stderr: '', status: 'timeout' }],
      [/^pmset -g batt/, { stdout: 'garbage', stderr: '', status: 0 }],
      [/^sysctl -n vm.loadavg/, { stdout: '', stderr: 'boom', status: 1 }],
      ...RULES,
    ]);
    expect([s.disks, s.battery, s.cpu]).toEqual(['unavailable', 'unavailable', 'unavailable']);
  });

  it('only runs the sections asked for', async () => {
    const run = fakeRun(RULES);
    const s = await liveSnapshot({ run, now: () => NOW, platform: 'darwin', sections: ['battery', 'uptime'] });
    expect(Object.keys(s).sort()).toEqual(['battery', 'takenAt', 'uptimeSeconds']);
    expect(run.calls.sort()).toEqual(['pmset -g batt', 'sysctl -n kern.boottime']);
  });

  it('runs only fixed commands, each with the per-command timeout', async () => {
    const seen: Array<[string, number | undefined]> = [];
    const run = fakeRun(RULES);
    await liveSnapshot({ run: (f, a, o) => (seen.push([f, o?.timeoutMs]), run(f, a, o)), now: () => NOW, platform: 'darwin' });
    expect(new Set(seen.map(([f]) => f))).toEqual(new Set(['df', 'sysctl', 'memory_pressure', 'ps', 'pmset']));
    expect(seen.every(([, t]) => t === 5000)).toBe(true);
  });
});

describe('parsers', () => {
  it('reads the battery in each state', () => {
    expect(parseBattery(BATT_AC)).toMatchObject({ present: true, source: 'ac', percent: 100, state: 'charged' });
    expect(parseBattery(BATT_AC)?.remaining).toBeUndefined();
    expect(parseBattery(BATT_CHARGING)).toMatchObject({ source: 'ac', percent: 41, state: 'charging', remaining: '1:05' });
    expect(parseBattery(BATT_NONE)).toEqual({ present: false, source: 'ac' });
    expect(parseBattery('')).toBeUndefined();
  });
  it('reads thermal state', () => {
    expect(parseThermal(THERM_OK)).toEqual({ state: 'nominal' });
    expect(parseThermal(THERM_HOT)).toEqual({ state: 'throttled', cpuSpeedLimit: 70 });
    expect(parseThermal('nothing')).toBeUndefined();
  });
  it('reads swap use', () => {
    expect(parseSwapUsed('total = 0.00M  used = 0.00M  free = 0.00M  (encrypted)')).toBe(0);
    expect(parseSwapUsed('total = 3.00G  used = 1.50G  free = 1.50G')).toBe(1.5 * 1024 ** 3);
    expect(parseSwapUsed('x')).toBeUndefined();
  });
});

describe('renderLive', () => {
  it('prints compact readable text, and says unavailable for a failed section', async () => {
    const s: LiveSnapshot = { ...(await snap()), battery: 'unavailable' };
    const text = renderLive(s);
    expect(text).toContain('Disk /System/Volumes/Data: 300 GB free of 460 GB, 32% used');
    expect(text).toContain('Memory: pressure warning, 54% free, swap used 1.0 GB');
    expect(text).toContain('CPU load (1/5/15 min): 2.48 / 2.31 / 2.2 on 12 cores');
    expect(text).toContain('Top by CPU: Google Chrome 75.5% (2 processes)');
    expect(text).toContain('Battery: unavailable');
    expect(text).toContain('Thermal: throttled (CPU speed limit 70%)');
    expect(text).toContain('Uptime: 3d 5h');
  });
  it('leaves out sections that were not asked for', async () => {
    const text = renderLive(await snap(RULES, ['uptime']));
    expect(text).not.toContain('Disk');
    expect(text).toContain('Uptime');
  });
});
