import { spawn } from 'node:child_process';
import { access, mkdir, open, readdir, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

/** Where setup puts OpenHands in a MIND home (ADR-0021). */
export function openHandsPaths(home: string) {
  const dir = join(home, 'openhands');
  return {
    dir,
    /** A Python environment with OpenHands and nothing else in it. */
    venv: join(dir, 'venv'),
    python: join(dir, 'venv', 'bin', 'python'),
    /** The npm folder of the adapter that connects OpenHands to Claude Code. */
    adapter: join(dir, 'adapter'),
    adapterEntry: join(dir, 'adapter', 'node_modules', '@agentclientprotocol', 'claude-agent-acp', 'dist', 'index.js'),
    /** OpenHands' own screen, prebuilt. */
    canvas: join(dir, 'canvas'),
    /** The desk's port and keys. Only this user can read it. */
    deskFile: join(dir, 'desk.json'),
    /** What the desk keeps: the conversations it shows. */
    state: join(dir, 'state'),
    /** Which versions are installed. Written last, so a half-finished install does not count as one. */
    installed: join(dir, 'installed.json'),
  };
}

const exists = (file: string): Promise<boolean> => access(file).then(() => true, () => false);

/** Whether jobs can run on OpenHands in this MIND home. */
export async function openHandsReady(home: string): Promise<boolean> {
  const p = openHandsPaths(home);
  return (await Promise.all([p.installed, p.python, p.adapterEntry].map(exists))).every(Boolean);
}

/** The address of the OpenHands desk, on this machine only. Undefined when OpenHands is not installed. */
export async function deskUrl(home: string): Promise<string | undefined> {
  if (!(await openHandsReady(home))) return undefined;
  try {
    const { port } = JSON.parse(await readFile(openHandsPaths(home).deskFile, 'utf8')) as { port?: unknown };
    return typeof port === 'number' ? `http://127.0.0.1:${port}` : undefined;
  } catch {
    return undefined;
  }
}

/** Where to watch each agent of a job on the desk, by agent id. Empty for a job that did not run there. */
export async function deskLinks(jobDir: string): Promise<Record<string, string>> {
  const logs = join(jobDir, 'logs');
  const files = (await readdir(logs).catch((): string[] => [])).filter((f) => f.endsWith('.log.view')).sort();
  return Object.fromEntries(await Promise.all(files.map(async (f) => [f.slice(0, -'.log.view'.length), (await readFile(join(logs, f), 'utf8')).trim()] as const)));
}

/** Whether MIND's desk, and not some other program, answers at `url`. */
export async function deskAnswers(url: string): Promise<boolean> {
  try {
    const r = await fetch(`${url}/mind/desk`, { signal: AbortSignal.timeout(2000) });
    return r.ok && ((await r.json()) as { desk?: unknown }).desk === 'mind';
  } catch {
    return false;
  }
}

/**
 * Starts the desk when it is installed and not running. It is a process of its own, so it outlives the job or the sweep
 * that started it, and it does not wait for it: OpenHands takes some seconds to come up. Two started at once are
 * harmless, because the second cannot take the port and ends. Returns the desk's address.
 */
export async function ensureDesk(home: string, driver: string | undefined, env: NodeJS.ProcessEnv = process.env): Promise<string | undefined> {
  const url = await deskUrl(home);
  if (url === undefined || driver === undefined || (await deskAnswers(url))) return url;
  const p = openHandsPaths(home);
  await mkdir(p.state, { recursive: true, mode: 0o700 });
  const log = await open(join(p.state, 'desk.log'), 'a', 0o600);
  try {
    // It shows work and never does any, so it gets none of this process's credentials.
    const kept = Object.fromEntries(['PATH', 'HOME', 'USER', 'TMPDIR', 'LANG'].flatMap((k) => (env[k] === undefined ? [] : [[k, env[k]]])));
    const child = spawn(p.python, [join(dirname(driver), 'desk.py'), p.dir], { cwd: p.dir, env: kept, stdio: ['ignore', log.fd, log.fd], detached: true });
    child.on('error', () => undefined);
    child.unref();
  } finally {
    await log.close();
  }
  return url;
}
