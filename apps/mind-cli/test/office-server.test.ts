import type { OfficeFeedMessage, OfficeSnapshot } from '@openclaw-mind/contracts';
import { parseOfficeFeedMessage } from '@openclaw-mind/contracts';
import { request } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { startOfficeServer, type OfficeServer } from '../src/office/server.js';
import { OfficeSourceUnavailable, type OfficeSource } from '../src/office/source.js';

const snapshot: OfficeSnapshot = {
  at: '2026-12-02T10:00:00.000Z',
  agents: [{ id: 'a', name: 'A', kind: 'resident', status: 'working', since: '2026-12-02T10:00:00.000Z' }],
  links: [],
  messages: [],
  jobs: [],
  source: 'demo',
};

let server: OfficeServer | undefined;
afterEach(async () => {
  await server?.close();
  server = undefined;
});

async function firstMessage(url: string): Promise<OfficeFeedMessage> {
  const res = await fetch(`${url}/events`);
  const reader = res.body!.getReader();
  let text = '';
  while (!text.includes('\n\ndata:') && !/data: .*\n\n/.test(text)) text += new TextDecoder().decode((await reader.read()).value);
  await reader.cancel();
  const parsed = parseOfficeFeedMessage(JSON.parse(/data: (.*)\n\n/.exec(text)![1]!));
  if (!parsed.ok) throw new Error(parsed.errors.join('; '));
  return parsed.value;
}

const start = (read: OfficeSource['read']) =>
  startOfficeServer({ source: { id: 'demo', intervalMs: 50, read }, port: 0, pageDir: new URL('../data/office/', import.meta.url).pathname, scriptDir: '/nonexistent' });

describe('office server', () => {
  it('streams the source snapshot over server-sent events, bound to loopback', async () => {
    server = await start(async () => snapshot);
    expect(server.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    expect(await firstMessage(server.url)).toEqual({ type: 'snapshot', snapshot });
  });

  it('tells the browser when the source is unavailable', async () => {
    server = await start(async () => {
      throw new OfficeSourceUnavailable('Gateway down');
    });
    expect(await firstMessage(server.url)).toEqual({ type: 'unavailable', source: 'demo', message: 'Gateway down' });
  });

  it('never forwards a snapshot that fails the schema', async () => {
    server = await start(async () => ({ ...snapshot, agents: [{ id: '' }] }) as unknown as OfficeSnapshot);
    const msg = await firstMessage(server.url);
    expect(msg.type).toBe('unavailable');
  });

  it('serves the page and refuses foreign Host headers', async () => {
    server = await start(async () => snapshot);
    const page = await fetch(server.url);
    expect(page.status).toBe(200);
    expect(await page.text()).toContain('MIND Office');
    expect((await fetch(`${server.url}/app/..%2f..%2fsecret.js`)).status).toBe(404);
    const forged = await new Promise<number>((resolve, reject) => {
      const { port } = new URL(server!.url);
      request({ host: '127.0.0.1', port, headers: { host: 'evil.example' } }, (res) => resolve(res.statusCode ?? 0)).on('error', reject).end();
    });
    expect(forged).toBe(403);
  });
});
