import { mkdir, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { requirePlatform } from '../platform.js';

type Print = (line: string) => void;

/** The background processes MIND can leave running for the user: the watcher, a worker's connection, a coordinator's hub. */
export const SERVICES = {
  watcher: { label: 'ai.mind.watcher', unit: 'mind-watcher.service', what: 'the watcher', verb: ['watch'] },
  worker: { label: 'ai.mind.worker', unit: 'mind-worker.service', what: 'the worker connection', verb: ['worker', 'connect'] },
  hub: { label: 'ai.mind.hub', unit: 'mind-hub.service', what: 'the coordinator hub', verb: ['worker', 'serve'] },
} as const;
export type ServiceName = keyof typeof SERVICES;

export const WATCHER_LABEL = SERVICES.watcher.label;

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

/** What a service runs and where its output goes. */
export interface ServiceDefinition extends WatcherService {
  name: ServiceName;
  /** Arguments after the verb, such as `--bind 10.0.0.2`. */
  extra?: readonly string[];
}

const argvOf = (s: ServiceDefinition): string[] => [s.node, s.mindCli, ...SERVICES[s.name].verb, ...(s.extra ?? []), '--home', s.home];

/** Where output goes: inside MIND home, so it is found with the rest of the service's files. */
export const watcherLog = (home: string): string => join(home, 'state', 'watcher', 'launchd.log');
export const serviceLog = (name: ServiceName, home: string, platform: 'darwin' | 'linux' = 'darwin'): string =>
  name === 'watcher' && platform === 'darwin' ? watcherLog(home) : join(home, 'state', name === 'watcher' ? 'watcher' : 'worker', `${platform === 'darwin' ? 'launchd' : 'systemd'}-${name}.log`);

/** The launchd user agent: starts at login and is restarted if it exits. It runs the CLI with `--home`, so the service and the command line look at the same MIND home. `Standard`, because the jobs and alerts it starts inherit its priority, and macOS gives a `Background` one next to no CPU when the Mac is busy. */
export function renderLaunchdPlist(s: ServiceDefinition): string {
  const log = serviceLog(s.name, s.home);
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${SERVICES[s.name].label}</string>
  <key>ProgramArguments</key>
  <array>
${argvOf(s).map((a) => `    <string>${xml(a)}</string>`).join('\n')}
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
  <string>Standard</string>
  <key>StandardOutPath</key>
  <string>${xml(log)}</string>
  <key>StandardErrorPath</key>
  <string>${xml(log)}</string>
</dict>
</plist>
`;
}

/** The launchd agent for `mind watch`. */
export const renderWatcherPlist = (s: WatcherService): string => renderLaunchdPlist({ ...s, name: 'watcher' });

/** One word of an `ExecStart=` line. systemd splits on spaces and reads `%` and `\` itself, so a word is quoted and escaped when it needs it. */
export function systemdWord(w: string): string {
  const escaped = w.replace(/\\/g, '\\\\').replace(/%/g, '%%').replace(/\$/g, '$$$$');
  return /[\s"'`]/.test(escaped) ? `"${escaped.replace(/"/g, '\\"')}"` : escaped;
}

/** The systemd user unit: starts with the user's manager, is restarted if it exits, and appends its output to a file in MIND home. */
export function renderSystemdUnit(s: ServiceDefinition): string {
  const log = serviceLog(s.name, s.home, 'linux');
  return `[Unit]
Description=MIND ${SERVICES[s.name].what}
After=network-online.target
Wants=network-online.target

[Service]
ExecStart=${argvOf(s).map(systemdWord).join(' ')}
Environment=${systemdWord(`PATH=${s.path}`)}
Restart=always
RestartSec=5
StandardOutput=append:${log}
StandardError=append:${log}

[Install]
WantedBy=default.target
`;
}

/** The PATH for the service: where this Node lives, then the usual places, then what the user has now. */
export function servicePath(node: string, current: string | undefined): string {
  const usual = ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin'];
  return [...new Set([dirname(node), ...(current ?? '').split(delimiter).filter((p) => p.startsWith('/')), ...usual])].join(delimiter);
}

export interface InstallOptions {
  home: string;
  mindCli: string;
  name?: ServiceName;
  extra?: readonly string[];
  node?: string;
  env?: NodeJS.ProcessEnv;
  /** Which service manager to write for. Defaults to this machine's. */
  platform?: NodeJS.Platform;
  /** Where launchd looks for user agents. Defaults to `~/Library/LaunchAgents`, where `~` follows `$HOME`. */
  launchAgentsDir?: string;
  /** Where systemd looks for user units. Defaults to `$XDG_CONFIG_HOME/systemd/user`, then `~/.config/systemd/user`. */
  systemdUserDir?: string;
  uid?: number;
}

/**
 * Writes the service file for this platform and says how to start it. It never runs launchctl or systemctl: starting
 * it begins a background process that messages the user or runs their jobs, which is theirs to start.
 */
export async function installService(opts: InstallOptions, print: Print): Promise<string> {
  const platform = requirePlatform(opts.platform);
  const name = opts.name ?? 'watcher';
  const env = opts.env ?? process.env;
  const node = opts.node ?? process.execPath;
  const def: ServiceDefinition = { name, node, mindCli: opts.mindCli, home: opts.home, path: servicePath(node, env['PATH']), ...(opts.extra === undefined ? {} : { extra: opts.extra }) };
  const log = serviceLog(name, opts.home, platform);
  await mkdir(dirname(log), { recursive: true });
  if (platform === 'darwin') {
    const dir = opts.launchAgentsDir ?? join(process.env['HOME'] ?? homedir(), 'Library', 'LaunchAgents');
    const file = join(dir, `${SERVICES[name].label}.plist`);
    await mkdir(dir, { recursive: true });
    await writeFile(file, renderLaunchdPlist(def));
    const uid = opts.uid ?? process.getuid?.() ?? 501;
    print(`Wrote ${file}`);
    print(`It is not loaded yet. To start ${SERVICES[name].what} now and at every login:`);
    print(`  launchctl bootstrap gui/${uid} ${file}`);
    print('To stop it and keep it from starting again:');
    print(`  launchctl bootout gui/${uid} ${file}`);
    print(`Its output goes to ${log}.`);
    return file;
  }
  const config = env['XDG_CONFIG_HOME'] !== undefined && env['XDG_CONFIG_HOME'].startsWith('/') ? env['XDG_CONFIG_HOME'] : join(env['HOME'] ?? homedir(), '.config');
  const dir = opts.systemdUserDir ?? join(config, 'systemd', 'user');
  const file = join(dir, SERVICES[name].unit);
  // Ubuntu's umask leaves new folders writable by the group, and OpenClaw will not install its service in such a folder.
  await mkdir(dir, { recursive: true, mode: 0o755 });
  await writeFile(file, renderSystemdUnit(def));
  print(`Wrote ${file}`);
  print(`It is not started yet. To start ${SERVICES[name].what} now and at every login:`);
  print('  systemctl --user daemon-reload');
  print(`  systemctl --user enable --now ${SERVICES[name].unit}`);
  print('To stop it and keep it from starting again:');
  print(`  systemctl --user disable --now ${SERVICES[name].unit}`);
  print('A user service stops when its owner logs out. To keep it running, run once: loginctl enable-linger "$USER"');
  print(`Its output goes to ${log}.`);
  return file;
}
