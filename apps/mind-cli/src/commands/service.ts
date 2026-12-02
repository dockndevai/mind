import { mkdir, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';

type Print = (line: string) => void;

export const WATCHER_LABEL = 'ai.mind.watcher';

const xml = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export interface WatcherService {
  /** Absolute path of the Node binary that runs the CLI. */
  node: string;
  /** Absolute path of the built `mind` entry point. */
  mindCli: string;
  home: string;
  /** What the agent's `PATH` is, because launchd starts it with almost none and the watcher needs `openclaw`. */
  path: string;
}

/** Where output goes: inside MIND home, so it is found with the rest of the watcher's files. */
export const watcherLog = (home: string): string => join(home, 'state', 'watcher', 'launchd.log');

/**
 * The launchd user agent for `mind watch`: starts at login and is restarted if it exits. It runs the built CLI with
 * `--home`, so the service and the command line look at the same MIND home.
 */
export function renderWatcherPlist(s: WatcherService): string {
  const args = [s.node, s.mindCli, 'watch', '--home', s.home];
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${WATCHER_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
${args.map((a) => `    <string>${xml(a)}</string>`).join('\n')}
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>${xml(s.path)}</string>
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>ProcessType</key>
  <string>Background</string>
  <key>StandardOutPath</key>
  <string>${xml(watcherLog(s.home))}</string>
  <key>StandardErrorPath</key>
  <string>${xml(watcherLog(s.home))}</string>
</dict>
</plist>
`;
}

/** The PATH for the agent: where this Node lives, then the usual places, then what the user has now. */
export function servicePath(node: string, current: string | undefined): string {
  const usual = ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin'];
  return [...new Set([dirname(node), ...(current ?? '').split(delimiter).filter((p) => p.startsWith('/')), ...usual])].join(delimiter);
}

export interface InstallOptions {
  home: string;
  mindCli: string;
  node?: string;
  env?: NodeJS.ProcessEnv;
  /** Where launchd looks for user agents. Defaults to `~/Library/LaunchAgents`, where `~` follows `$HOME`. */
  launchAgentsDir?: string;
  uid?: number;
}

/**
 * Writes the plist and says how to load it. It never runs launchctl: loading starts a background process that
 * messages the user, which is theirs to start.
 */
export async function installService(opts: InstallOptions, print: Print): Promise<string> {
  const node = opts.node ?? process.execPath;
  const dir = opts.launchAgentsDir ?? join(process.env['HOME'] ?? homedir(), 'Library', 'LaunchAgents');
  const file = join(dir, `${WATCHER_LABEL}.plist`);
  await mkdir(dir, { recursive: true });
  await mkdir(dirname(watcherLog(opts.home)), { recursive: true });
  await writeFile(file, renderWatcherPlist({ node, mindCli: opts.mindCli, home: opts.home, path: servicePath(node, (opts.env ?? process.env)['PATH']) }));
  const uid = opts.uid ?? process.getuid?.() ?? 501;
  print(`Wrote ${file}`);
  print('It is not loaded yet. To start the watcher now and at every login:');
  print(`  launchctl bootstrap gui/${uid} ${file}`);
  print('To stop it and keep it from starting again:');
  print(`  launchctl bootout gui/${uid} ${file}`);
  print(`Its output goes to ${watcherLog(opts.home)}.`);
  return file;
}
