import { MIND_VERSION } from '@openclaw-mind/contracts';
import { openProjects, openWorkers, readHarnessConfig, readLink, runWorker, saveLink, serveHub, Unauthorized, type Harness } from '@openclaw-mind/harness';
import type { Notifier } from '@openclaw-mind/notify';
import { createDispatcher } from '@openclaw-mind/notify';
import { readFile, writeFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { isIP } from 'node:net';
import type { Deps } from '../deps.js';
import { platformOf } from '../platform.js';
import { probeSandbox, sandboxFindings } from '../sandbox.js';

type Print = (line: string) => void;

export const DEFAULT_HUB_PORT = 4710;
/** Where a worker's token may come from. Never an argument: those show up in `ps` and shell history. */
export const WORKER_TOKEN_ENV = 'MIND_WORKER_TOKEN';

export interface WorkerOptions {
  home: string;
  action: string | undefined;
  args: string[];
  /** `add`: write the token here (mode 600) instead of printing it. `connect`: read it from here. */
  tokenFile?: string | undefined;
  /** `connect`: the coordinator's address. Saved in MIND home's state, so later runs need no flag. */
  url?: string | undefined;
  /** `serve`: the address to listen on. Loopback unless told. */
  bind?: string | undefined;
  port?: string | undefined;
  tlsCert?: string | undefined;
  tlsKey?: string | undefined;
  anyInterface?: boolean;
  installService?: boolean;
  signal?: AbortSignal;
}

const USAGE = `Usage, on the coordinator (the machine that holds the chat and the Gateway):
  mind worker add <id> [--token-file <path>]   register a worker; its token is shown once, or written to the file
  mind worker list
  mind worker remove <id>
  mind worker serve [--bind <address>] [--port ${DEFAULT_HUB_PORT}] [--tls-cert <file> --tls-key <file>] [--install-service]
  mind project add <name> --worker <id> [--repo <path on the worker>]   run a project's jobs on that worker
On the worker (the machine that holds the repository and runs the agents):
  mind worker connect [--url <coordinator url> --token-file <path>] [--install-service]
  mind worker status
The worker always connects out. The coordinator listens only on --bind, which is loopback unless you say otherwise.
Instead of --token-file, the token may be in $${WORKER_TOKEN_ENV}.`;

const isLoopback = (host: string): boolean => host === 'localhost' || host === '::1' || /^127\./.test(host);
const isAnyInterface = (host: string): boolean => host === '0.0.0.0' || host === '::' || host === '';
/** A private or link-local address: where plain HTTP is a reasonable choice. */
const isPrivate = (host: string): boolean => isLoopback(host) || /^(10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|f[cd][0-9a-f]{2}:|fe80:)/i.test(host);

/** What to tell the user about an address a worker is to reach the coordinator on. Empty when it is as safe as plain HTTP gets. */
export function transportWarning(url: string): string | undefined {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return `${url} is not a URL.`;
  }
  if (u.protocol === 'https:') return undefined;
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (isPrivate(host) || (isIP(host) === 0 && host.endsWith('.local'))) return undefined;
  return `${url} is plain HTTP to a public address: the token and the job files cross the network unencrypted. Use https, or a tunnel or VPN.`;
}

async function readToken(opts: WorkerOptions, deps: Deps): Promise<string | undefined> {
  if (opts.tokenFile !== undefined) return (await readFile(opts.tokenFile, 'utf8')).trim();
  const fromEnv = deps.env[WORKER_TOKEN_ENV];
  return fromEnv === undefined || fromEnv === '' ? undefined : fromEnv.trim();
}

/** `mind worker ...`. `harness` and `launch` are what `connect` runs jobs with. */
export async function runWorkerCommand(
  opts: WorkerOptions,
  deps: Deps,
  print: Print,
  run: { harness?: () => Harness; launch?: (jobId: string) => void; notifier?: () => Promise<Notifier | undefined> } = {},
): Promise<number> {
  const [id] = opts.args;
  const workers = openWorkers(opts.home);
  switch (opts.action) {
    case 'add': {
      if (id === undefined) return (print(USAGE), 2);
      const token = await workers.add(id);
      print(`Registered worker ${id}.`);
      if (opts.tokenFile !== undefined) {
        await writeFile(opts.tokenFile, `${token}\n`, { mode: 0o600 });
        print(`Its token is in ${opts.tokenFile} (mode 600). It is stored nowhere on this machine, only its hash is.`);
      } else {
        print('Its token, shown once and stored nowhere on this machine (only its hash is):');
        print(`  ${token}`);
      }
      print('Next:');
      print(`  here:       mind worker serve --bind <an address ${id} can reach>       (loopback unless you say otherwise)`);
      print(`  on ${id}:   mind worker connect --url http://<that address>:${DEFAULT_HUB_PORT} --token-file <file holding the token>`);
      print(`  then:       mind project add <name> --worker ${id}    and register the repository on ${id} with: mind project add <name> --repo <path>`);
      return 0;
    }
    case 'list': {
      const known = await workers.list();
      if (known.length === 0) return (print(`No workers. Add one with: mind worker add <id>`), 0);
      const projects = await openProjects(opts.home).list();
      for (const w of known) {
        const bound = projects.filter((p) => p.worker === w.id).map((p) => p.name);
        const state = workers.online(w) ? 'connected' : w.lastSeenAt === undefined ? 'never connected' : `away since ${w.lastSeenAt}`;
        print(`${w.id}  ${state}${w.info === undefined ? '' : `  ${w.info.platform}, node ${w.info.node}, MIND ${w.info.mindVersion}`}  projects: ${bound.length === 0 ? 'none' : bound.join(', ')}`);
      }
      return 0;
    }
    case 'remove': {
      if (id === undefined) return (print(USAGE), 2);
      if (!(await workers.remove(id))) return (print(`No worker ${id}. See: mind worker list`), 1);
      const bound = (await openProjects(opts.home).list()).filter((p) => p.worker === id);
      print(`Removed worker ${id}. Its token no longer works, and it is told so the next time it calls.`);
      if (bound.length > 0) print(`Projects still bound to it: ${bound.map((p) => p.name).join(', ')}. Their jobs cannot start until you bind them to another worker. Jobs already mirrored here stay readable.`);
      return 0;
    }
    case 'serve': {
      const bind = opts.bind ?? '127.0.0.1';
      const port = opts.port === undefined ? DEFAULT_HUB_PORT : Number(opts.port);
      if (!Number.isInteger(port) || port < 0 || port > 65535) return (print(`--port must be a number from 0 to 65535, got "${opts.port}".`), 2);
      if (isAnyInterface(bind) && opts.anyInterface !== true) {
        print(`Refusing to listen on ${bind || 'every interface'}. Give the one address workers reach this machine on (--bind), or pass --any-interface if you really mean all of them.`);
        return 2;
      }
      if ((opts.tlsCert === undefined) !== (opts.tlsKey === undefined)) return (print('--tls-cert and --tls-key go together.'), 2);
      const tls = opts.tlsCert === undefined || opts.tlsKey === undefined ? undefined : { cert: readFileSync(opts.tlsCert, 'utf8'), key: readFileSync(opts.tlsKey, 'utf8') };
      const notifier = run.notifier === undefined ? undefined : await run.notifier();
      const dispatcher = notifier === undefined ? undefined : createDispatcher({ home: opts.home, notifier });
      const hub = await serveHub({
        home: opts.home,
        host: bind,
        port,
        ...(tls === undefined ? {} : { tls }),
        ...(dispatcher === undefined
          ? {}
          : {
              onEvent: async (event) => {
                const r = await dispatcher.notify(event);
                if (r.delivery === 'failed') throw new Error(`the message to you failed: ${r.error ?? 'unknown error'}`);
              },
            }),
      });
      print(`Listening for workers on ${tls === undefined ? 'http' : 'https'}://${bind.includes(':') ? `[${bind}]` : bind}:${hub.port}`);
      if (tls === undefined && !isLoopback(bind) && !isPrivate(bind)) print('Warning: plain HTTP on a public address. Give --tls-cert and --tls-key, or put this behind a tunnel or VPN.');
      if (dispatcher === undefined) print('Not messaging you: this MIND home has no chat channel set up, so notices about remote jobs are only recorded.');
      print(`Registered workers: ${(await workers.list()).map((w) => w.id).join(', ') || 'none yet (mind worker add <id>)'}. Press Ctrl+C to stop.`);
      await new Promise<void>((resolve) => (opts.signal?.aborted ? resolve() : opts.signal?.addEventListener('abort', () => resolve(), { once: true })));
      await hub.close();
      return 0;
    }
    case 'connect': {
      const token = await readToken(opts, deps);
      const saved = await readLink(opts.home);
      const url = opts.url ?? saved?.url;
      if (url === undefined || (token === undefined && saved === null)) {
        print(`This worker does not know its coordinator yet. Run: mind worker connect --url <address> --token-file <file>   (or set $${WORKER_TOKEN_ENV})`);
        return 2;
      }
      const link = { url, token: token ?? saved?.token ?? '' };
      const warning = transportWarning(url);
      if (warning !== undefined) print(`Warning: ${warning}`);
      if (opts.url !== undefined || token !== undefined) await saveLink(opts.home, link);
      if (run.harness === undefined || run.launch === undefined) throw new Error('connect needs a harness and a way to launch jobs');
      print(`Connecting out to ${url}. Jobs for this worker run in ${opts.home}. Press Ctrl+C to stop.`);
      try {
        await runWorker({
          home: opts.home,
          link,
          harness: run.harness(),
          launch: run.launch,
          signal: opts.signal ?? new AbortController().signal,
          print: (l) => print(l),
          info: { platform: process.platform, node: process.version, mindVersion: MIND_VERSION },
        });
      } catch (e) {
        if (e instanceof Unauthorized) return (print(e.message), 1);
        throw e;
      }
      return 0;
    }
    case 'status':
      return workerStatus(opts, deps, print);
    default:
      print(USAGE);
      return opts.action === undefined || opts.action === 'help' ? 0 : 2;
  }
}

/** What a worker machine needs, and whether the coordinator answers. Exit 1 when anything fails. */
export async function workerStatus(opts: WorkerOptions, deps: Deps, print: Print, doFetch: typeof fetch = fetch): Promise<number> {
  let failures = 0;
  const ok = (what: string): void => print(`ok    ${what}`);
  const fail = (what: string, fix: string): void => {
    failures++;
    print(`FAIL  ${what}`);
    print(`      Fix: ${fix}`);
  };
  const platform = platformOf(deps.platform ?? process.platform);
  if (platform === undefined) fail('Platform', 'use a Mac or a Linux machine.');
  else ok(`Platform ${platform}`);
  const claude = await deps.claudeCode();
  if (claude.kind === 'logged-in') ok('Claude Code is installed and logged in');
  else if (claude.kind === 'not-installed') fail('Claude Code is not installed, so jobs on the claude runner cannot run (the stub runner still can)', 'install the Claude Code CLI and run `claude` once to log in.');
  else fail('Claude Code is not logged in, so jobs on the claude runner cannot run (the stub runner still can)', 'run `claude` on this machine and log in.');
  if (platform === 'linux') {
    const found = sandboxFindings(await (deps.sandbox ?? probeSandbox)(), (await readHarnessConfig(opts.home)).sandbox.enabled);
    for (const f of found) fail(`${f.title}: ${f.reason}`, f.fix);
    if (found.length === 0) ok('Sandbox');
  }
  const link = await readLink(opts.home);
  if (link === null) fail('This worker has no coordinator address and token yet', 'run `mind worker connect --url <address> --token-file <file>`.');
  else {
    ok(`Coordinator address ${link.url}`);
    const warning = transportWarning(link.url);
    if (warning !== undefined) print(`warn  ${warning}`);
    try {
      const res = await doFetch(`${link.url.replace(/\/+$/, '')}/v1/ping`, { headers: { authorization: `Bearer ${link.token}` }, signal: AbortSignal.timeout(8000) });
      if (res.ok) ok('The coordinator answers and accepts this worker\'s token');
      else if (res.status === 401) fail('The coordinator refused this worker\'s token', 'run `mind worker add` on the coordinator again and `mind worker connect --token-file ...` here.');
      else fail(`The coordinator answered ${res.status}`, 'check that `mind worker serve` is the program listening there.');
    } catch (e) {
      fail(`Cannot reach the coordinator: ${e instanceof Error ? e.message : String(e)}`, 'start `mind worker serve --bind <address>` on the coordinator, and check the address and any firewall between the two.');
    }
  }
  const projects = (await openProjects(opts.home).list()).filter((p) => p.repos.length > 0);
  if (projects.length === 0) print('warn  No project is registered on this worker. Register each repository with: mind project add <name> --repo <path>');
  else for (const p of projects) ok(`Project ${p.name} -> ${p.repos.join(', ')}`);
  return failures === 0 ? 0 : 1;
}
