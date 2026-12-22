import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { fixture, harnessFor, installOpenHands } from './helpers.js';
import { deskLinks, deskUrl, ensureDesk, openHandsPaths, openHandsReady } from '../src/openhands-desk.js';

const servers: Server[] = [];
afterEach(() => servers.splice(0).forEach((s) => s.close()));

/** A MIND home with OpenHands installed, whose Python only records what it was started with. */
async function installed(port: number): Promise<{ home: string; started: string }> {
  const home = await mkdtemp(join(tmpdir(), 'mind-desk-'));
  const p = openHandsPaths(home);
  const started = join(home, 'started.txt');
  for (const f of [p.python, p.adapterEntry]) await mkdir(dirname(f), { recursive: true });
  await writeFile(p.python, `#!/bin/sh\necho "$@" > "${started}.part"\nenv >> "${started}.part"\nmv "${started}.part" "${started}"\n`, { mode: 0o755 });
  await writeFile(p.adapterEntry, '');
  await writeFile(p.deskFile, JSON.stringify({ port, viewKey: 'v', driverKey: 'd' }));
  await writeFile(p.installed, '{}');
  return { home, started };
}

const answering = async (body: string): Promise<number> => {
  const s = createServer((_, res) => res.end(body));
  servers.push(s);
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  return (s.address() as AddressInfo).port;
};

const eventually = async (file: string): Promise<string> => {
  for (let i = 0; i < 100; i++) {
    const text = await readFile(file, 'utf8').catch(() => undefined);
    if (text !== undefined) return text;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`${file} was never written`);
};

describe('the OpenHands desk', () => {
  it('has no address, and nothing is started, until OpenHands is installed', async () => {
    const home = await mkdtemp(join(tmpdir(), 'mind-desk-'));
    expect(await openHandsReady(home)).toBe(false);
    expect(await ensureDesk(home, '/x/driver.py')).toBeUndefined();
  });

  it('is started when it does not answer, without this process\'s credentials', async () => {
    const { home, started } = await installed(1);
    expect(await ensureDesk(home, '/x/driver.py', { PATH: process.env['PATH'], GH_TOKEN: 'secret-token' })).toBe('http://127.0.0.1:1');
    const text = await eventually(started);
    expect(text.split('\n')[0]).toBe(`/x/desk.py ${openHandsPaths(home).dir}`);
    expect(text).not.toContain('secret-token');
  });

  it('is left alone when it already answers, and another program on its port is not taken for it', async () => {
    const up = await installed(await answering('{"desk":"mind"}'));
    await ensureDesk(up.home, '/x/driver.py');
    const other = await installed(await answering('{"status":"ok"}'));
    await ensureDesk(other.home, '/x/driver.py');
    await eventually(other.started);
    await expect(readFile(up.started)).rejects.toThrow();
  });

  it('gives a link for each agent of a job that ran on it', async () => {
    const { home } = await installed(4797);
    const jobDir = join(home, 'state', 'jobs', 'j1');
    await mkdir(join(jobDir, 'logs'), { recursive: true });
    await writeFile(join(jobDir, 'logs', 'builder.log.view'), 'http://127.0.0.1:4797/conversations/c1\n');
    expect(await deskLinks(jobDir)).toEqual({ builder: 'http://127.0.0.1:4797/conversations/c1' });
    expect(await deskLinks(join(home, 'nope'))).toEqual({});
    expect(await deskUrl(home)).toBe('http://127.0.0.1:4797');
  });
});

describe('which engine a job runs on', () => {
  const create = async (setup: { installed: boolean; config?: unknown }, job: { type?: 'feature' | 'review' | 'cleanup'; runner?: 'claude' | 'openhands' } = {}) => {
    const fx = await fixture();
    if (setup.installed) await installOpenHands(fx.home);
    if (setup.config !== undefined) await writeFile(join(fx.home, 'harness.json'), JSON.stringify(setup.config));
    return (await harnessFor(fx.home).create({ repo: fx.repo, title: 'A thing', ...job })).runner;
  };

  it('puts work that changes code on OpenHands, and reviews and cleanups on Claude Code', async () => {
    expect(await create({ installed: true })).toBe('openhands');
    expect(await create({ installed: true }, { type: 'review' })).toBe('claude');
    expect(await create({ installed: true }, { type: 'cleanup' })).toBe('claude');
  });

  it('follows harness.json, and what was asked for over both', async () => {
    const config = { runners: { feature: 'claude', review: 'openhands' } };
    expect(await create({ installed: true, config })).toBe('claude');
    expect(await create({ installed: true, config }, { type: 'review' })).toBe('openhands');
    expect(await create({ installed: true, config }, { runner: 'openhands' })).toBe('openhands');
  });

  it('uses Claude Code when OpenHands is not installed, but refuses a request for OpenHands', async () => {
    expect(await create({ installed: false })).toBe('claude');
    await expect(create({ installed: false }, { runner: 'openhands' })).rejects.toThrow(/not installed.*mind setup/);
  });
});
