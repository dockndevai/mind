import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseOfficeSnapshot, type OfficeFeedMessage } from '@openclaw-mind/contracts';
import { OfficeSourceUnavailable, type OfficeSource } from './source.js';

export interface OfficeServerOptions {
  source: OfficeSource;
  port: number;
  /** Holds index.html and style.css. */
  pageDir: string;
  /** Holds the compiled browser modules, served under /app/. */
  scriptDir: string;
}

export interface OfficeServer {
  url: string;
  close(): Promise<void>;
}

const HEARTBEAT_MS = 15_000;
const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'";

const FILES: Record<string, { dir: 'page' | 'script'; file: string; type: string }> = {
  '/': { dir: 'page', file: 'index.html', type: 'text/html; charset=utf-8' },
  '/style.css': { dir: 'page', file: 'style.css', type: 'text/css; charset=utf-8' },
};
const SCRIPT_PATH = /^\/app\/([a-z-]+\.js)$/;

/** The message that changes what the browser shows. `at` moves on every poll and is not a change. */
const fingerprint = (m: OfficeFeedMessage): string =>
  JSON.stringify(m.type === 'snapshot' ? { ...m.snapshot, at: '' } : m);

export async function startOfficeServer(opts: OfficeServerOptions): Promise<OfficeServer> {
  const clients = new Set<ServerResponse>();
  let latest: OfficeFeedMessage | undefined;
  let latestPrint = '';
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;

  const frame = (m: OfficeFeedMessage): string => `data: ${JSON.stringify(m)}\n\n`;
  const publish = (m: OfficeFeedMessage): void => {
    const print = fingerprint(m);
    if (print === latestPrint) return;
    latest = m;
    latestPrint = print;
    for (const c of clients) c.write(frame(m));
  };

  const poll = async (): Promise<void> => {
    try {
      const parsed = parseOfficeSnapshot(await opts.source.read());
      publish(parsed.ok
        ? { type: 'snapshot', snapshot: parsed.value }
        : { type: 'unavailable', source: opts.source.id, message: `The ${opts.source.id} source produced an invalid snapshot: ${parsed.errors.join('; ')}` });
    } catch (e) {
      const message = e instanceof OfficeSourceUnavailable ? e.message : `Unexpected error reading ${opts.source.id}: ${e instanceof Error ? e.message : String(e)}`;
      publish({ type: 'unavailable', source: opts.source.id, message });
    }
    if (!stopped) timer = setTimeout(poll, opts.source.intervalMs);
  };

  const stream = (req: IncomingMessage, res: ServerResponse): void => {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive', 'x-accel-buffering': 'no' });
    res.write('retry: 2000\n\n');
    if (latest) res.write(frame(latest));
    clients.add(res);
    req.on('close', () => clients.delete(res));
  };

  const serveFile = async (res: ServerResponse, path: string, type: string): Promise<void> => {
    try {
      const body = await readFile(path);
      res.writeHead(200, { 'content-type': type, 'cache-control': 'no-store', 'content-security-policy': CSP, 'x-content-type-options': 'nosniff' });
      res.end(body);
    } catch {
      res.writeHead(404).end('Not found');
    }
  };

  const server: Server = createServer((req, res) => {
    // Refuse requests whose Host is not this loopback address, so a web page cannot reach the server through DNS rebinding.
    const port = (server.address() as AddressInfo).port;
    if (req.headers.host !== `127.0.0.1:${port}` && req.headers.host !== `localhost:${port}`) {
      res.writeHead(403).end('Forbidden');
      return;
    }
    if (req.method !== 'GET') {
      res.writeHead(405).end('Method not allowed');
      return;
    }
    const path = new URL(req.url ?? '/', 'http://localhost').pathname;
    if (path === '/events') return stream(req, res);
    const file = FILES[path];
    if (file) return void serveFile(res, join(opts.pageDir, file.file), file.type);
    const script = SCRIPT_PATH.exec(path)?.[1];
    if (script) return void serveFile(res, join(opts.scriptDir, script), 'text/javascript; charset=utf-8');
    res.writeHead(404).end('Not found');
  });

  const heartbeat = setInterval(() => {
    for (const c of clients) c.write(': keep-alive\n\n');
  }, HEARTBEAT_MS);

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(opts.port, '127.0.0.1', resolve);
  });
  void poll();

  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    close: () =>
      new Promise<void>((resolve) => {
        stopped = true;
        clearTimeout(timer);
        clearInterval(heartbeat);
        for (const c of clients) c.end();
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}
