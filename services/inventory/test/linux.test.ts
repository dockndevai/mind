import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { collectInventory } from '../src/inventory.js';
import { parseMeminfo, parsePowerSupplies } from '../src/linux.js';
import { liveSnapshot, renderLive } from '../src/live.js';
import { renderMachine } from '../src/render.js';
import { fakeRun } from './fake.js';

const NOW = new Date('2026-12-26T20:00:00Z');
const EMPTY = { stdout: '', stderr: '', status: 0 as const };

// Real output of Ubuntu 24.04 on an arm64 virtual machine.
const MEMINFO = `MemTotal:        3995044 kB
MemFree:         1238624 kB
MemAvailable:    3267448 kB
Buffers:          158100 kB
SwapTotal:             0 kB
SwapFree:              0 kB
`;
const DF = `Filesystem     1K-blocks    Used Available Use% Mounted on
tmpfs             399508    1152    398356   1% /run
efivarfs             256      15       242   6% /sys/firmware/efi/efivars
/dev/sda1       14143556 5126988   9000184  37% /
`;
const RULES: Parameters<typeof fakeRun>[0] = [
  [/^df /, DF],
  [/^cat \/proc\/meminfo/, MEMINFO],
  [/^cat \/proc\/loadavg/, '1.48 1.40 0.95 3/169 72296\n'],
  [/^cat \/proc\/uptime/, '1378183.29 2751825.45\n'],
  [/^cat \/etc\/os-release/, 'PRETTY_NAME="Ubuntu 24.04.5 LTS"\nNAME="Ubuntu"\n'],
  [/^cat \/sys\/class\/dmi\/id\/product_name/, 'QEMU Virtual Machine\n'],
  [/^lscpu/, 'Architecture:   aarch64\nVendor ID:      Apple\nModel name:     -\n'],
  [/^uname -m/, 'aarch64\n'],
  [/^nproc/, '2\n'],
  // procps refuses `-c` next to `-o`.
  [/^ps -A -c/, { stdout: '', stderr: 'error: can not use output modifiers with user-defined output', status: 1 }],
  [/^ps -A -o/, ' 12.5  3.1 MainThread\n  0.1  0.4 systemd\n'],
  [/^ls \/sys\/class\/power_supply/, EMPTY],
];
const BATTERY = 'POWER_SUPPLY_NAME=BAT0\nPOWER_SUPPLY_TYPE=Battery\nPOWER_SUPPLY_STATUS=Discharging\nPOWER_SUPPLY_CAPACITY=8\n';

describe('a Linux machine', () => {
  it('answers every live section it can, with no macOS command', async () => {
    const run = fakeRun(RULES);
    const s = await liveSnapshot({ run, platform: 'linux', now: () => NOW });
    expect(s).toMatchObject({
      disks: [{ mount: '/', usedPercent: 37 }],
      memory: { pressure: 'normal', freePercent: 82, swapUsedBytes: 0 },
      cpu: { load: [1.48, 1.4, 0.95], cores: 2 },
      battery: { present: false, source: 'ac' },
      uptimeSeconds: 1378183,
    });
    expect(s.processes).toMatchObject({ byCpu: [{ name: 'node' }, { name: 'systemd' }] });
    expect(renderLive(s)).not.toMatch(/unavailable|Thermal/);
    expect(run.calls.join('\n')).not.toMatch(/sysctl|pmset|memory_pressure/);
  });

  it('reads the battery of a laptop', async () => {
    const run = fakeRun([[/^ls \/sys\/class\/power_supply/, 'AC\nBAT0\n'], [/^cat .*BAT0\/uevent/, BATTERY], [/^cat .*AC\/uevent/, 'POWER_SUPPLY_TYPE=Mains\nPOWER_SUPPLY_ONLINE=0\n']]);
    expect((await liveSnapshot({ run, platform: 'linux', sections: ['battery'] })).battery).toEqual({ present: true, source: 'battery', percent: 8, state: 'discharging' });
  });

  it('does not take a mouse battery for its own, and counts a full or charging one as mains power', () => {
    expect(parsePowerSupplies([`${BATTERY}POWER_SUPPLY_SCOPE=Device\n`])).toEqual({ present: false, source: 'ac' });
    expect(parsePowerSupplies([BATTERY.replace('Discharging', 'Full')])).toMatchObject({ present: true, source: 'ac' });
  });

  it('names the pressure from the share of memory still available', () => {
    const at = (available: number) => parseMeminfo(`MemTotal: 1000 kB\nMemAvailable: ${available} kB\nSwapTotal: 500 kB\nSwapFree: 100 kB\n`)?.memory;
    expect(at(500)).toEqual({ pressure: 'normal', freePercent: 50, swapUsedBytes: 400 * 1024 });
    expect(at(80)?.pressure).toBe('warning');
    expect(at(30)?.pressure).toBe('critical');
    expect(parseMeminfo('nothing here')).toBeUndefined();
  });

  it('scans into notes that name the system, with nothing missing', async () => {
    const homeDir = await mkdtemp(join(tmpdir(), 'mind-linux-'));
    const inv = await collectInventory({ run: fakeRun(RULES), now: () => NOW, homeDir, platform: 'linux', applicationDirs: [], duBudgetMs: 1000 });
    expect(inv.unavailable).toEqual([]);
    expect(inv.hardware).toEqual({ model: 'QEMU Virtual Machine', arch: 'aarch64', cores: 2, memoryBytes: 3995044 * 1024 });
    const text = renderMachine(inv, NOW);
    expect(text).toContain('System: Ubuntu 24.04.5 LTS');
    expect(text).toContain('Free: 82%');
    expect(text).not.toContain('Homebrew');
  });
});
