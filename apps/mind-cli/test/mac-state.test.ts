import { mkdtemp, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { ExecResult } from '../src/exec.js';
import { followSystemZone, fullyAwake } from '../src/mac-state.js';

const before = process.env['TZ'];
afterEach(() => {
  if (before === undefined) delete process.env['TZ'];
  else process.env['TZ'] = before;
});

describe('followSystemZone', () => {
  it('moves local times when the machine changes zone, and leaves a TZ the user set', async () => {
    const link = join(await mkdtemp(join(tmpdir(), 'mind-zone-')), 'localtime');
    await symlink('/var/db/timezone/zoneinfo/Asia/Kolkata', link);
    delete process.env['TZ'];
    const sync = followSystemZone(link);
    sync();
    expect(new Date('2026-12-22T04:30:00Z').getHours()).toBe(10);
    await rm(link);
    await symlink('/var/db/timezone/zoneinfo/Asia/Dubai', link);
    sync();
    expect(new Date('2026-12-22T04:30:00Z').getHours()).toBe(8);

    const mine = { TZ: 'Europe/Paris' };
    followSystemZone(link, mine)();
    expect(mine.TZ).toBe('Europe/Paris');
  });
});

describe('fullyAwake', () => {
  const says = (stdout: string) => async (): Promise<ExecResult> => ({ status: 0, stdout, stderr: '' });
  it('tells a dark wake from a real one, and counts anything unreadable as awake', async () => {
    expect(await fullyAwake(says('Current System Capabilities are: CPU Graphics Audio Network \n'), 'darwin')).toBe(true);
    expect(await fullyAwake(says('Current System Capabilities are: CPU Network \n'), 'darwin')).toBe(false);
    expect(await fullyAwake(says(''), 'darwin')).toBe(true);
    expect(await fullyAwake(says('Current System Capabilities are: CPU \n'), 'linux')).toBe(true);
  });
});
