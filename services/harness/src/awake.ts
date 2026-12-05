import { spawn as nodeSpawn } from 'node:child_process';
import { uptime } from 'node:os';

/** What `holdAwake` needs from the system. Tests pass fakes, so no test starts a real `caffeinate`. */
export interface AwakeDeps {
  platform?: NodeJS.Platform;
  spawn?: (command: string, args: string[], options: { detached: true; stdio: 'ignore' }) => { unref(): void; on(event: 'error', listener: () => void): unknown };
}

/**
 * Keeps a Mac from idle sleep for as long as process `pid` runs: `caffeinate -i -w <pid>`, detached, and it exits
 * when the process does. Idle sleep only. Closing the lid still sleeps the Mac, and nothing here can prevent that.
 * Does nothing on other platforms. Returns whether it started one.
 */
export function holdAwake(pid: number, deps: AwakeDeps = {}): boolean {
  if ((deps.platform ?? process.platform) !== 'darwin') return false;
  try {
    const child = (deps.spawn ?? nodeSpawn)('caffeinate', ['-i', '-w', String(pid)], { detached: true, stdio: 'ignore' });
    child.on('error', () => undefined);
    child.unref();
    return true;
  } catch {
    return false;
  }
}

/** Slack for a clock that was stepped after the Mac woke. */
const BOOT_SLACK_MS = 2 * 60_000;

/**
 * When the machine last booted, as milliseconds since the epoch, less a little slack. A pid recorded before then
 * belongs to nothing that is running now, even if another process has taken the number.
 */
export const bootedAt = (nowMs: number, uptimeSeconds: number = uptime()): number => nowMs - uptimeSeconds * 1000 - BOOT_SLACK_MS;
