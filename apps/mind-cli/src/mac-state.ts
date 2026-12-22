import { readlinkSync } from 'node:fs';
import type { ExecResult } from './exec.js';

/**
 * Keeps this process on the machine's current time zone. Node reads the zone once, so a watcher that has run for weeks
 * fires "daily 08:30" at the old zone's 08:30 after the user travels. Call it before each sweep. A `TZ` the process was
 * started with is the user's choice and is left alone.
 */
export function followSystemZone(link = '/etc/localtime', env: NodeJS.ProcessEnv = process.env): () => void {
  if (env['TZ'] !== undefined) return () => undefined;
  return () => {
    let target: string;
    try {
      target = readlinkSync(link);
    } catch {
      return;
    }
    const zone = target.split('/zoneinfo/')[1];
    if (zone !== undefined && zone !== '' && env['TZ'] !== zone) env['TZ'] = zone;
  };
}

/**
 * Whether the machine is awake for real. A sleeping Mac wakes for a few seconds at a time to do maintenance (a dark
 * wake), and an agent turn started then dies when it sleeps again. In a dark wake `pmset -g systemstate` does not list
 * Graphics. Anything unreadable counts as awake.
 */
export async function fullyAwake(exec: (file: string, args: string[], timeoutMs?: number) => Promise<ExecResult>, platform: NodeJS.Platform = process.platform): Promise<boolean> {
  if (platform !== 'darwin') return true;
  const r = await exec('pmset', ['-g', 'systemstate'], 5_000).catch(() => undefined);
  const capabilities = /Capabilities are:(.*)/.exec(r?.stdout ?? '')?.[1];
  return capabilities === undefined || /\bGraphics\b/.test(capabilities);
}
