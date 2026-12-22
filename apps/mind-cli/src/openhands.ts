import { randomBytes } from 'node:crypto';
import { mkdir, readFile, rm, statfs, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { openHandsPaths, openHandsReady } from '@openclaw-mind/harness';
import { execCapture, type ExecResult } from './exec.js';

/**
 * What setup installs, pinned: the desk and the driver use parts of OpenHands that change between releases.
 * `before` keeps packages these depend on to what was published by then, so every Mac gets the versions MIND was tested with.
 */
export const OPENHANDS_VERSIONS = { openhands: '1.73.1', adapter: '0.119.2', canvas: '1.58.0', before: '2026-12-23T00:00:00Z' } as const;

const NEEDS_GB = 3;
const FIRST_PORT = 4797;
const MINUTES = 60_000;

export type OpenHandsState = { kind: 'installed' } | { kind: 'missing'; reason: string } | { kind: 'cannot'; reason: string; fix: string };

/** Puts OpenHands in a MIND home and takes it out. Tests give a fake, because the real one downloads about 1 GB. */
export interface OpenHandsInstaller {
  state(home: string): Promise<OpenHandsState>;
  install(home: string, say: (line: string) => void): Promise<void>;
  /** Removes the programs. The conversations it showed stay until MIND home is deleted. */
  remove(home: string): Promise<void>;
}

type Exec = (file: string, args: string[], timeoutMs?: number) => Promise<ExecResult>;

const portFree = (port: number): Promise<boolean> =>
  new Promise((done) => {
    const s = createServer();
    s.once('error', () => done(false));
    s.listen(port, '127.0.0.1', () => s.close(() => done(true)));
  });

export function openHandsInstaller(exec: Exec = execCapture): OpenHandsInstaller {
  const programs = (home: string): string[] => {
    const p = openHandsPaths(home);
    return [p.installed, p.venv, p.adapter, p.canvas];
  };
  const run = async (what: string, file: string, args: string[]): Promise<string> => {
    const r = await exec(file, args, 20 * MINUTES);
    if (r.status !== 0) throw new Error(`could not ${what}: ${r.status === 'missing' ? `${file} is not installed` : (r.stderr || r.stdout).trim().slice(-800)}`);
    return r.stdout;
  };
  return {
    async state(home) {
      const p = openHandsPaths(home);
      const have = await readFile(p.installed, 'utf8').catch(() => undefined);
      if (have === JSON.stringify(OPENHANDS_VERSIONS) && (await openHandsReady(home))) return { kind: 'installed' };
      if ((await exec('uv', ['--version'])).status !== 0) return { kind: 'cannot', reason: 'OpenHands needs uv, which is not installed', fix: 'Run `brew install uv` (or see https://docs.astral.sh/uv), then `mind setup` again. To go without OpenHands, set "openhands": false in the setup answers.' };
      const disk = await statfs(home).catch(() => undefined);
      const free = disk === undefined ? Infinity : (disk.bavail * disk.bsize) / 1e9;
      if (free < NEEDS_GB) return { kind: 'cannot', reason: `OpenHands needs ${NEEDS_GB} GB of free disk to install and this disk has ${free.toFixed(1)} GB`, fix: 'Free some space, then run `mind setup` again.' };
      return { kind: 'missing', reason: have === undefined ? 'OpenHands is not installed' : 'OpenHands is not the version MIND is tested with' };
    },

    async install(home, say) {
      const p = openHandsPaths(home);
      const v = OPENHANDS_VERSIONS;
      await mkdir(p.dir, { recursive: true, mode: 0o700 });
      for (const path of programs(home)) await rm(path, { recursive: true, force: true });
      say('      downloading OpenHands, its screen and the Claude Code adapter (about 1 GB on disk)');
      const python = async (): Promise<void> => {
        await run('make a Python environment', 'uv', ['venv', '--quiet', '--python', '3.12', p.venv]);
        await run('install OpenHands', 'uv', ['pip', 'install', '--quiet', '--python', p.python, '--exclude-newer', v.before, ...['openhands-sdk', 'openhands-agent-server', 'openhands-tools'].map((n) => `${n}==${v.openhands}`)]);
      };
      const adapter = async (): Promise<void> => {
        await mkdir(p.adapter, { recursive: true });
        await run('install the Claude Code adapter', 'npm', ['install', '--prefix', p.adapter, '--no-audit', '--no-fund', '--loglevel=error', `--before=${v.before}`, `@agentclientprotocol/claude-agent-acp@${v.adapter}`]);
      };
      // Only the prebuilt screen: the package's own server and its 1.4 GB of dependencies are not used.
      const canvas = async (): Promise<void> => {
        const pack = join(p.dir, 'canvas.download');
        await rm(pack, { recursive: true, force: true });
        await mkdir(pack, { recursive: true });
        try {
          const [file] = JSON.parse(await run('download the OpenHands screen', 'npm', ['pack', '--json', '--loglevel=error', '--pack-destination', pack, `@openhands/agent-canvas@${v.canvas}`])) as { filename: string }[];
          if (file === undefined) throw new Error('npm did not say what it downloaded');
          await mkdir(p.canvas, { recursive: true });
          await run('unpack the OpenHands screen', 'tar', ['-xzf', join(pack, file.filename), '-C', p.canvas, '--strip-components=2', 'package/build']);
        } finally {
          await rm(pack, { recursive: true, force: true });
        }
      };
      // All three are awaited to the end, so a failure in one never leaves another still writing.
      const failed = (await Promise.allSettled([python(), adapter(), canvas()])).find((r) => r.status === 'rejected');
      if (failed !== undefined) throw failed.reason;

      if ((await readFile(p.deskFile, 'utf8').catch(() => undefined)) === undefined) {
        let port = FIRST_PORT;
        while (!(await portFree(port))) port += 1;
        const key = (): string => randomBytes(32).toString('hex');
        await writeFile(p.deskFile, `${JSON.stringify({ port, viewKey: key(), driverKey: key() }, null, 2)}\n`, { mode: 0o600 });
      }
      await writeFile(p.installed, JSON.stringify(v));
    },

    async remove(home) {
      for (const path of programs(home)) await rm(path, { recursive: true, force: true });
    },
  };
}
