import { fileURLToPath } from 'node:url';
import type { Deps } from '../deps.js';
import { officeAssetsDir } from '../paths.js';
import { startOfficeServer, type OfficeServer } from '../office/server.js';
import { sourceRegistry } from '../office/sources/index.js';
import { createSqliteSessionReader, openclawStateDir } from '../office/sources/openclaw-store.js';

export interface OfficeOptions {
  port: number;
  demo: boolean;
  profile: string | undefined;
  /** `mind` shows job agents and jobs from MIND home, merged with OpenClaw's. Defaults to `openclaw`. */
  source?: 'openclaw' | 'mind';
  home?: string;
  /** With `source: 'mind'`, leave OpenClaw out. */
  noOpenclaw?: boolean;
}

export const DEFAULT_OFFICE_PORT = 4600;

/** Serves the office until the process is stopped. Returns the server so a caller can close it. */
export async function runOffice(opts: OfficeOptions, deps: Deps): Promise<OfficeServer> {
  const id = opts.demo ? 'demo' : (opts.source ?? 'openclaw');
  const source = sourceRegistry[id]({
    openclaw: deps.makeOpenClaw(opts.profile),
    home: opts.home ?? '',
    withOpenclaw: opts.noOpenclaw !== true,
    sessions: createSqliteSessionReader(openclawStateDir(opts.profile, deps.homeDir)),
  });
  const server = await startOfficeServer({
    source,
    port: opts.port,
    pageDir: officeAssetsDir,
    scriptDir: fileURLToPath(new URL('../office/web/', import.meta.url)),
  });
  deps.print(`MIND office (${source.id === 'demo' ? 'demo data' : source.id === 'mind' ? 'live MIND jobs' : 'live OpenClaw data'}) at ${server.url}`);
  deps.print('Press Ctrl+C to stop.');
  return server;
}
