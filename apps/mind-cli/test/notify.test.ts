import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { runNotify } from '../src/commands/notify.js';
import type { ExecResult } from '../src/exec.js';
import { createOpenClawNotifier, ownerTarget, sendArgs } from '../src/notify/openclaw.js';
import { NOTIFY_DRY_RUN_ENV, NOTIFY_FILE_ENV, resolveNotifier } from '../src/notify/resolve.js';
import { FakeOpenClaw } from './fake-openclaw.js';
import { answersFor, makeHarness } from './harness.js';

const TEST_TEXT = 'This is a test message from MIND. If you can read it, job updates will reach you here. There is nothing to answer.';

/** An `openclaw` that records its arguments and answers like `message send --json`. */
function recordingExec(result: Partial<ExecResult> = {}) {
  const calls: string[][] = [];
  const exec = async (file: string, args: string[]): Promise<ExecResult> => {
    expect(file).toBe('openclaw');
    calls.push(args);
    return { stdout: '{"ok":true}', stderr: '', status: 0, ...result };
  };
  return { calls, exec };
}

async function configured(channel: 'whatsapp' | 'telegram' | 'none', extra: Record<string, unknown> = {}) {
  const h = await makeHarness();
  await mkdir(h.home, { recursive: true });
  const answers = answersFor(h.home, { channel, ...extra });
  await writeFile(join(h.home, 'mind.config.json'), JSON.stringify({ mindVersion: '0', answers: { ...answers, persona: { ...answers.persona, id: 'jarvis' } }, applied: [], restore: {} }));
  return h;
}

describe('the openclaw notifier', () => {
  it('sends with exactly the arguments `openclaw message send` takes', async () => {
    const { calls, exec } = recordingExec();
    const n = createOpenClawNotifier({ channel: 'whatsapp', account: 'default', owner: async () => '15550100123', exec });
    await n.send('Job j1 (T) is done.\nSecond line');
    expect(calls).toEqual([['message', 'send', '--channel', 'whatsapp', '--account', 'default', '--target', '+15550100123', '--message', 'Job j1 (T) is done.\nSecond line', '--json']]);
  });

  it('selects the profile and passes --dry-run through', () => {
    expect(sendArgs({ profile: 'scratch', channel: 'telegram', account: 'jarvis', target: '42', text: 'hi', dryRun: true })).toEqual([
      '--profile', 'scratch', 'message', 'send', '--channel', 'telegram', '--account', 'jarvis', '--target', '42', '--message', 'hi', '--json', '--dry-run',
    ]);
  });

  it('keeps a message with shell characters in one argument', async () => {
    const { calls, exec } = recordingExec();
    await createOpenClawNotifier({ channel: 'whatsapp', owner: async () => '+15550100123', exec }).send('$(rm -rf /); `x` "y" && z');
    expect(calls[0]?.filter((a) => a.includes('rm -rf'))).toEqual(['$(rm -rf /); `x` "y" && z']);
  });

  it.each([
    ['whatsapp', '+15550100123', '+15550100123'],
    ['whatsapp', '15550100123', '+15550100123'],
    ['whatsapp', 'whatsapp:+1 (555) 010-0123', '+15550100123'],
    ['whatsapp', '15550100123@s.whatsapp.net', '+15550100123'],
    ['telegram', '123456789', '123456789'],
    ['telegram', 'tg:123456789', '123456789'],
  ])('writes the %s owner %s as %s', (channel, owner, target) => {
    expect(ownerTarget(channel, owner)).toBe(target);
  });

  it('says where the owner is missing instead of sending to nobody', async () => {
    const { calls, exec } = recordingExec();
    await expect(createOpenClawNotifier({ channel: 'whatsapp', owner: async () => undefined, exec }).send('x')).rejects.toThrow(/allowlist is empty/);
    expect(calls).toEqual([]);
  });

  it('rejects when openclaw fails, reports a missing command, and reports a failure it prints with exit code 0', async () => {
    const owner = async (): Promise<string> => '+15550100123';
    await expect(createOpenClawNotifier({ channel: 'whatsapp', owner, exec: recordingExec({ status: 1, stderr: 'Channel is unavailable: whatsapp' }).exec }).send('x')).rejects.toThrow(/failed \(1\).*unavailable/);
    await expect(createOpenClawNotifier({ channel: 'whatsapp', owner, exec: recordingExec({ status: 'missing' }).exec }).send('x')).rejects.toThrow(/not on the PATH/);
    await expect(createOpenClawNotifier({ channel: 'whatsapp', owner, exec: recordingExec({ stdout: '{"ok":false,"error":{"message":"not linked"}}' }).exec }).send('x')).rejects.toThrow(/not linked/);
  });

  it('resolves the owner once, not for every message', async () => {
    const { exec } = recordingExec();
    let asked = 0;
    const n = createOpenClawNotifier({ channel: 'whatsapp', owner: async () => (asked++, '+1555'), exec });
    await n.send('a');
    await n.send('b');
    expect(asked).toBe(1);
  });
});

describe('which notifier a MIND home gets', () => {
  it('is none before setup, when notify is none, and when there is no chat channel', async () => {
    const bare = await makeHarness();
    expect(await resolveNotifier(bare.home, bare.deps)).toBeUndefined();
    expect(await resolveNotifier((await configured('none')).home, bare.deps)).toBeUndefined();
    const off = await configured('whatsapp', { notify: 'none' });
    expect(await resolveNotifier(off.home, off.deps)).toBeUndefined();
  });

  it('is the OpenClaw notifier on WhatsApp by default, sending from the linked account to the allowlist\'s first number', async () => {
    const h = await configured('whatsapp');
    h.fake.owners.set('whatsapp', '15550100123');
    const { calls, exec } = recordingExec();
    const n = await resolveNotifier(h.home, { ...h.deps, exec });
    expect(n?.id).toBe('openclaw');
    await n?.send('hello');
    expect(calls[0]).toEqual(['message', 'send', '--channel', 'whatsapp', '--account', 'default', '--target', '+15550100123', '--message', 'hello', '--json']);
  });

  it('sends from the persona\'s Telegram account, using the profile the setup used', async () => {
    const h = await configured('telegram', { profile: 'scratch' });
    h.fake.owners.set('telegram:jarvis', '777');
    const { calls, exec } = recordingExec();
    await (await resolveNotifier(h.home, { ...h.deps, exec }))?.send('hi');
    expect(calls[0]).toEqual(['--profile', 'scratch', 'message', 'send', '--channel', 'telegram', '--account', 'jarvis', '--target', '777', '--message', 'hi', '--json']);
  });

  it('can be told to record to a file or to dry-run, and then reaches nobody', async () => {
    const h = await configured('whatsapp');
    const file = join(h.home, 'out', 'sent.jsonl');
    const n = await resolveNotifier(h.home, { ...h.deps, env: { [NOTIFY_FILE_ENV]: file } });
    await n?.send('recorded');
    expect(await readFile(file, 'utf8')).toBe('{"text":"recorded"}\n');
    const { calls, exec } = recordingExec();
    h.fake.owners.set('whatsapp', '15550100123');
    await (await resolveNotifier(h.home, { ...h.deps, exec, env: { [NOTIFY_DRY_RUN_ENV]: '1' } }))?.send('x');
    expect(calls[0]?.at(-1)).toBe('--dry-run');
  });
});

describe('FakeOpenClaw.chatOwner mirrors the config lookup', () => {
  it('prefers the account over the channel', async () => {
    const f = new FakeOpenClaw();
    f.owners.set('whatsapp', 'channel-level');
    f.owners.set('whatsapp:default', 'account-level');
    expect(await f.chatOwner('whatsapp', 'default')).toBe('account-level');
    expect(await f.chatOwner('whatsapp', 'other')).toBe('channel-level');
  });
});

describe('mind notify test', () => {
  it('sends the test message through the formatter and shows what OpenClaw would send on a dry run', async () => {
    const h = await configured('whatsapp');
    h.fake.owners.set('whatsapp', '15550100123');
    const { calls, exec } = recordingExec({ stdout: '{\n  "dryRun": true,\n  "payload": { "to": "+15550100123" }\n}' });
    const out: string[] = [];
    const code = await runNotify({ home: h.home, action: 'test', profile: undefined, channel: undefined, account: undefined, dryRun: true }, { ...h.deps, exec }, (l) => out.push(l), () => new Date('2026-12-02T10:00:00Z'));
    expect(code).toBe(0);
    expect(calls[0]).toEqual(['message', 'send', '--channel', 'whatsapp', '--account', 'default', '--target', '+15550100123', '--message', TEST_TEXT, '--json', '--dry-run']);
    expect(out[0]).toMatch(/Dry run: nothing was delivered/);
    expect(out.join('\n')).toContain('"to": "+15550100123"');
  });

  it('can try a channel before setup, and says what is wrong when there is none', async () => {
    const h = await makeHarness();
    h.fake.owners.set('telegram', '42');
    const { calls, exec } = recordingExec();
    expect(await runNotify({ home: h.home, action: 'test', profile: 'p', channel: 'telegram', account: undefined, dryRun: true }, { ...h.deps, exec }, () => undefined)).toBe(0);
    expect(calls[0]?.slice(0, 8)).toEqual(['--profile', 'p', 'message', 'send', '--channel', 'telegram', '--target', '42']);
    const out: string[] = [];
    expect(await runNotify({ home: h.home, action: 'test', profile: undefined, channel: undefined, account: undefined, dryRun: false }, h.deps, (l) => out.push(l))).toBe(1);
    expect(out.join('\n')).toMatch(/not set to message you/);
  });

  it('reports a send that failed and exits 1', async () => {
    const h = await configured('whatsapp');
    h.fake.owners.set('whatsapp', '1555');
    const out: string[] = [];
    const { exec } = recordingExec({ status: 1, stderr: 'boom' });
    expect(await runNotify({ home: h.home, action: 'test', profile: undefined, channel: undefined, account: undefined, dryRun: false }, { ...h.deps, exec }, (l) => out.push(l))).toBe(1);
    expect(out.join('\n')).toContain('Could not send');
  });
});
