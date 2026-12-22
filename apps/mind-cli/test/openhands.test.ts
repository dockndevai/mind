import { mkdir, mkdtemp, readFile, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { openHandsPaths, openHandsReady } from '@openclaw-mind/harness';
import { describe, expect, it } from 'vitest';
import { runSetup } from '../src/commands/setup.js';
import type { ExecResult } from '../src/exec.js';
import { openHandsInstaller } from '../src/openhands.js';
import { answersFor, fakeOpenHands, makeHarness } from './harness.js';

const ok = (stdout = ''): ExecResult => ({ stdout, stderr: '', status: 0 });

/** Stands in for uv, npm and tar: writes the files each would, and fails the command that matches `failing`. */
function tools(home: string, failing?: RegExp) {
  const p = openHandsPaths(home);
  const calls: string[] = [];
  const put = async (file: string): Promise<void> => {
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, '');
  };
  const exec = async (file: string, args: string[]): Promise<ExecResult> => {
    const line = [file, ...args].join(' ');
    calls.push(line);
    if (failing?.test(line) === true) return { stdout: '', stderr: 'no network', status: 1 };
    if (args[0] === 'venv') await put(p.python);
    if (args[0] === 'install') await put(p.adapterEntry);
    if (args[0] === 'pack') return ok('[{"filename":"canvas.tgz"}]');
    return ok();
  };
  return { exec, calls };
}

const newHome = (): Promise<string> => mkdtemp(join(tmpdir(), 'mind-openhands-'));

describe('installing OpenHands', () => {
  it('installs pinned versions and gives the desk a port and keys only this user can read', async () => {
    const home = await newHome();
    const { exec, calls } = tools(home);
    const i = openHandsInstaller(exec);
    expect((await i.state(home)).kind).toBe('missing');
    await i.install(home, () => undefined);
    expect((await i.state(home)).kind).toBe('installed');
    for (const pin of ['openhands-sdk==1.73.1', 'openhands-agent-server==1.73.1', 'claude-agent-acp@0.119.2', 'agent-canvas@1.58.0']) expect(calls.join('\n')).toContain(pin);
    const desk = openHandsPaths(home).deskFile;
    const { viewKey, driverKey } = JSON.parse(await readFile(desk, 'utf8')) as Record<string, string>;
    expect(viewKey).not.toBe(driverKey);
    expect((await stat(desk)).mode & 0o777).toBe(0o600);
  });

  it('keeps the desk\'s address and keys when it is installed again, so old links still work', async () => {
    const home = await newHome();
    const i = openHandsInstaller(tools(home).exec);
    await i.install(home, () => undefined);
    const before = await readFile(openHandsPaths(home).deskFile, 'utf8');
    await i.install(home, () => undefined);
    expect(await readFile(openHandsPaths(home).deskFile, 'utf8')).toBe(before);
  });

  it('does not count as installed when a download failed, and says which', async () => {
    const home = await newHome();
    await expect(openHandsInstaller(tools(home, /npm install/).exec).install(home, () => undefined)).rejects.toThrow(/Claude Code adapter: no network/);
    expect(await openHandsReady(home)).toBe(false);
  });

  it('says what to do when uv is missing', async () => {
    const s = await openHandsInstaller(async () => ({ stdout: '', stderr: '', status: 'missing' })).state(await newHome());
    expect(s).toMatchObject({ kind: 'cannot', fix: expect.stringContaining('brew install uv') });
  });
});

describe('OpenHands in setup', () => {
  const setup = async (extra: Record<string, unknown>, openHands = fakeOpenHands()) => {
    const h = await makeHarness({ openHands });
    const file = join(dirname(h.home), 'answers.json');
    await writeFile(file, JSON.stringify(answersFor(h.home, extra)));
    return { code: await runSetup({ config: file, profile: undefined, yes: true }, h.deps), home: h.home, openHands, out: h.out.join('\n') };
  };

  it('is installed unless the answers say no', async () => {
    const yes = await setup({});
    expect(await yes.openHands.state(yes.home)).toEqual({ kind: 'installed' });
    const no = await setup({ openhands: false });
    expect((await no.openHands.state(no.home)).kind).toBe('missing');
    expect(no.code).toBe(0);
  });

  it('leaves the rest of MIND set up when it cannot be installed', async () => {
    const broken = { ...fakeOpenHands(), install: async () => Promise.reject(new Error('no network')) };
    const r = await setup({}, broken);
    expect(r.code).toBe(1);
    expect(r.out).toContain('no network');
    expect(JSON.parse(await readFile(join(r.home, 'mind.config.json'), 'utf8'))).toMatchObject({ applied: expect.arrayContaining(['mind-extensions', 'mind-config']) });
  });
});
