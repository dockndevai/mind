import { fileURLToPath } from 'node:url';
import type { Deps } from '../deps.js';
import { officeAssetsDir } from '../paths.js';
import { startOfficeServer, type OfficeServer } from '../office/server.js';
import { sourceRegistry } from '../office/sources/index.js';

export interface OfficeOptions {
  port: number;
  demo: boolean;
  profile: string | undefined;
}

export const DEFAULT_OFFICE_PORT = 4600;

/** Serves the office until the process is stopped. Returns the server so a caller can close it. */
export async function runOffice(opts: OfficeOptions, deps: Deps): Promise<OfficeServer> {
  const source = sourceRegistry[opts.demo ? 'demo' : 'openclaw']({ openclaw: deps.makeOpenClaw(opts.profile) });
  const server = await startOfficeServer({
    source,
    port: opts.port,
    pageDir: officeAssetsDir,
    scriptDir: fileURLToPath(new URL('../office/web/', import.meta.url)),
  });
  deps.print(`MIND office (${source.id === 'demo' ? 'demo data' : 'live OpenClaw data'}) at ${server.url}`);
  deps.print('Press Ctrl+C to stop.');
  return server;
}
