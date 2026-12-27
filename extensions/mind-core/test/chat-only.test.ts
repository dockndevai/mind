import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { chatOnly } from '../src/chat-only.js';
import entry from '../src/index.js';

async function home(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'mind-chat-'));
  await writeFile(join(dir, 'mind.config.json'), JSON.stringify({ mindVersion: '0.1.0', applied: [], orchestrators: [{ id: 'ada', name: 'Ada' }], answers: { mindHome: dir } }));
  return dir;
}

describe('an orchestrator only talks in its own chat', () => {
  it('refuses the browser there and says to send a helper', async () => {
    const dir = await home();
    for (const sessionKey of ['agent:ada:main', 'agent:ada:whatsapp:direct:someone']) {
      expect(await chatOnly(dir, { toolName: 'browser', sessionKey }), sessionKey).toContain('sessions_spawn');
    }
  });

  it('leaves its helpers, scheduled turns, other tools and other agents alone', async () => {
    const dir = await home();
    for (const sessionKey of ['agent:ada:subagent:1f', 'agent:ada:subagent:1f:subagent:2a', 'agent:ada:schedule-ada-morning-brief', 'agent:ada:cron:9', 'agent:main:main', undefined]) {
      expect(await chatOnly(dir, { toolName: 'browser', sessionKey }), sessionKey).toBeUndefined();
    }
    expect(await chatOnly(dir, { toolName: 'mind_status', sessionKey: 'agent:ada:main' })).toBeUndefined();
    expect(await chatOnly(join(dir, 'gone'), { toolName: 'browser', sessionKey: 'agent:ada:main' })).toBeUndefined();
  });

  it('is hooked into OpenClaw beside the tools', async () => {
    const dir = await home();
    const hooks = new Map<string, (event: unknown, ctx: unknown) => Promise<unknown>>();
    const api = { pluginConfig: { mindHome: dir }, registerTool: () => undefined, on: (name: string, fn: never) => void hooks.set(name, fn) };
    entry.register(api as never);
    expect(await hooks.get('before_tool_call')?.({ toolName: 'browser', params: {} }, { sessionKey: 'agent:ada:main' })).toMatchObject({ block: true });
  });
});
