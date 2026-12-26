import { mkdir, mkdtemp, readFile, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { runDoctor } from '../src/commands/doctor.js';
import { runSetup } from '../src/commands/setup.js';
import { installService, renderLaunchdPlist, renderSystemdUnit, serviceLog, systemdWord } from '../src/commands/service.js';
import { platformOf, requirePlatform } from '../src/platform.js';
import { probeSandbox, sandboxFindings, type SandboxProbe } from '../src/sandbox.js';
import { answersFor, makeHarness } from './harness.js';

const unit = { name: 'watcher' as const, node: '/usr/bin/node', mindCli: '/home/me/mind-home/runtime/main.js', home: '/home/me/mind-home', path: '/usr/bin:/bin' };

describe('platforms', () => {
  it('knows macOS and Linux and nothing else', () => {
    expect([platformOf('darwin'), platformOf('linux'), platformOf('win32'), platformOf('freebsd')]).toEqual(['darwin', 'linux', undefined, undefined]);
    expect(requirePlatform('linux')).toBe('linux');
    expect(() => requirePlatform('win32')).toThrow(/macOS and Linux/);
  });
});

describe('the systemd user unit', () => {
  it('runs the CLI against this MIND home, restarts it, and appends its output to a file in MIND home', () => {
    expect(renderSystemdUnit(unit)).toBe(`[Unit]
Description=MIND the watcher
After=network-online.target
Wants=network-online.target

[Service]
ExecStart=/usr/bin/node /home/me/mind-home/runtime/main.js watch --home /home/me/mind-home
Environment=PATH=/usr/bin:/bin
Restart=always
RestartSec=5
StandardOutput=append:/home/me/mind-home/state/watcher/systemd-watcher.log
StandardError=append:/home/me/mind-home/state/watcher/systemd-watcher.log

[Install]
WantedBy=default.target
`);
  });

  it('quotes a word that systemd would split or read, so a home with a space or a percent stays one argument', () => {
    expect(systemdWord('/plain/path')).toBe('/plain/path');
    expect(systemdWord('/my home/x')).toBe('"/my home/x"');
    expect(systemdWord('/100%/x')).toBe('/100%%/x');
    expect(systemdWord('/a$b')).toBe('/a$$b');
    expect(systemdWord('a"b c')).toBe('"a\\"b c"');
    expect(renderSystemdUnit({ ...unit, home: '/home/me/my home' })).toContain('ExecStart=/usr/bin/node /home/me/mind-home/runtime/main.js watch --home "/home/me/my home"\n');
  });

  it('runs the worker connection and the coordinator hub as their own units', () => {
    expect(renderSystemdUnit({ ...unit, name: 'worker' })).toContain('ExecStart=/usr/bin/node /home/me/mind-home/runtime/main.js worker connect --home /home/me/mind-home\n');
    expect(renderSystemdUnit({ ...unit, name: 'hub', extra: ['--bind', '10.0.0.2'] })).toContain('worker serve --bind 10.0.0.2 --home /home/me/mind-home\n');
    expect(renderLaunchdPlist({ ...unit, name: 'worker' })).toContain('<string>ai.mind.worker</string>');
    expect(serviceLog('worker', '/h', 'linux')).toBe('/h/state/worker/systemd-worker.log');
  });

  it('is written under the config folder the user has, with how to start it, and starts nothing', async () => {
    const root = await mkdtemp(join(tmpdir(), 'mind-linux-'));
    const out: string[] = [];
    const home = join(root, 'mind-home');
    const file = await installService({ home, mindCli: '/m/main.js', node: '/n/node', platform: 'linux', env: { HOME: root, PATH: '/usr/bin' } }, (l) => out.push(l));
    expect(file).toBe(join(root, '.config', 'systemd', 'user', 'mind-watcher.service'));
    expect(await readFile(file, 'utf8')).toContain(`ExecStart=/n/node /m/main.js watch --home ${home}`);
    expect(out).toEqual([
      `Wrote ${file}`,
      'It is not started yet. To start the watcher now and at every login:',
      '  systemctl --user daemon-reload',
      '  systemctl --user enable --now mind-watcher.service',
      'To stop it and keep it from starting again:',
      '  systemctl --user disable --now mind-watcher.service',
      'A user service stops when its owner logs out. To keep it running, run once: loginctl enable-linger "$USER"',
      `Its output goes to ${join(home, 'state', 'watcher', 'systemd-watcher.log')}.`,
    ]);
    const xdg = await installService({ home, mindCli: '/m/main.js', node: '/n/node', platform: 'linux', name: 'hub', env: { HOME: root, XDG_CONFIG_HOME: join(root, 'xdg') } }, () => undefined);
    expect(xdg).toBe(join(root, 'xdg', 'systemd', 'user', 'mind-hub.service'));
  });

  it('keeps the unit folder closed to the group under the umask Ubuntu gives its users, or OpenClaw refuses to install beside it', async () => {
    const root = await mkdtemp(join(tmpdir(), 'mind-linux-'));
    const before = process.umask(0o002);
    try {
      await installService({ home: join(root, 'h'), mindCli: '/m/main.js', node: '/n/node', platform: 'linux', env: { HOME: root } }, () => undefined);
    } finally {
      process.umask(before);
    }
    expect((await stat(join(root, '.config', 'systemd', 'user'))).mode & 0o022).toBe(0);
  });

  it('writes the launchd agent on macOS and refuses any other system', async () => {
    const root = await mkdtemp(join(tmpdir(), 'mind-mac-'));
    const file = await installService({ home: join(root, 'h'), mindCli: '/m/main.js', node: '/n/node', platform: 'darwin', env: { PATH: '/usr/bin' }, launchAgentsDir: join(root, 'la'), name: 'worker', uid: 7 }, () => undefined);
    expect(file).toBe(join(root, 'la', 'ai.mind.worker.plist'));
    await expect(installService({ home: root, mindCli: '/m', platform: 'win32' }, () => undefined)).rejects.toThrow(/macOS and Linux/);
  });
});

describe('the Linux sandbox', () => {
  const exec = (results: Record<string, number | 'missing'>, stderr = '') => async (file: string) => ({ stdout: '', stderr: results[file] === 0 ? '' : stderr, status: results[file] ?? 0 });

  it('is ok when bubblewrap and socat exist and bubblewrap can start', async () => {
    expect(await probeSandbox(exec({ bwrap: 0, socat: 0 }))).toEqual({ kind: 'ok' });
  });

  it('names what is missing, with the install command', async () => {
    const probe = await probeSandbox(exec({ bwrap: 'missing', socat: 0 }));
    expect(probe).toEqual({ kind: 'missing', tools: ['bwrap'] });
    expect(sandboxFindings(probe, true)[0]).toMatchObject({ title: 'Sandbox', reason: expect.stringContaining('needs bwrap, which is not installed'), fix: expect.stringContaining('apt-get install bubblewrap socat') });
  });

  it('says when the kernel refuses the namespace, as Ubuntu 24.04 does, and what to do', async () => {
    const probe = await probeSandbox(exec({ bwrap: 1, socat: 0 }, 'bwrap: setting up uid map: Permission denied\n'));
    expect(probe).toEqual({ kind: 'blocked', reason: 'bwrap: setting up uid map: Permission denied' });
    const [f] = sandboxFindings(probe, true);
    expect(f?.reason).toContain('AppArmor');
    expect(f?.fix).toContain('apparmor_parser');
  });

  it('says nothing when the sandbox is switched off in harness.json', () => {
    const probes: SandboxProbe[] = [{ kind: 'missing', tools: ['bwrap', 'socat'] }, { kind: 'blocked', reason: 'x' }];
    for (const p of probes) expect(sandboxFindings(p, false)).toEqual([]);
  });
});

describe('doctor on each platform', () => {
  async function ready(platform: NodeJS.Platform, sandbox: SandboxProbe) {
    const h = await makeHarness();
    h.deps.platform = platform;
    let asked = 0;
    h.deps.sandbox = async () => (asked++, sandbox);
    await mkdir(join(h.home, '..'), { recursive: true });
    const file = join(h.home, '..', 'answers.json');
    await writeFile(file, JSON.stringify(answersFor(h.home)));
    await runSetup({ config: file, profile: undefined, yes: false }, h.deps);
    h.fake.running = true;
    h.out.length = 0;
    return { h, asked: () => asked };
  }
  const doctor = (h: Awaited<ReturnType<typeof ready>>['h']) => runDoctor({ home: h.home, profile: undefined }, h.deps);

  it('on Linux checks the sandbox and passes when it can start', async () => {
    const { h, asked } = await ready('linux', { kind: 'ok' });
    expect(await doctor(h)).toBe(0);
    expect(h.out).toContain('ok    Sandbox');
    expect(asked()).toBe(1);
  });

  it('on Linux fails with the fix when bubblewrap is missing', async () => {
    const { h } = await ready('linux', { kind: 'missing', tools: ['bwrap', 'socat'] });
    expect(await doctor(h)).toBe(1);
    expect(h.out.join('\n')).toMatch(/FAIL {2}Sandbox\n.*needs bwrap and socat[^\n]*\n {6}Fix: sudo apt-get install bubblewrap socat/);
  });

  it('on Linux does not warn about macOS folders, and does not look for a sandbox when it is switched off', async () => {
    const { h, asked } = await ready('linux', { kind: 'missing', tools: ['bwrap'] });
    await writeFile(join(h.home, 'harness.json'), JSON.stringify({ sandbox: { enabled: false } }));
    expect(await doctor(h)).toBe(0);
    expect(h.out.join('\n')).not.toContain('Full Disk Access');
    expect(h.out).toContain('warn  Sandbox is switched off in harness.json: job agents run their shell commands unconfined.');
    expect(asked()).toBe(0);
  });

  it('on macOS never runs the Linux sandbox probe', async () => {
    const { h, asked } = await ready('darwin', { kind: 'missing', tools: ['bwrap'] });
    expect(await doctor(h)).toBe(0);
    expect(asked()).toBe(0);
    expect(h.out.join('\n')).not.toContain('Sandbox');
  });

  it('fails on a system MIND does not run on', async () => {
    const { h } = await ready('win32', { kind: 'ok' });
    expect(await doctor(h)).toBe(1);
    expect(h.out.join('\n')).toContain('FAIL  Platform');
  });
});
