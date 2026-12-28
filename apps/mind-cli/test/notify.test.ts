import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { createStubRunner, openHarness } from '@openclaw-mind/harness';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { runNotify } from '../src/commands/notify.js';
import type { ExecResult } from '../src/exec.js';
import { createOpenClawNotifier, ownerTarget, sendArgs } from '../src/notify/openclaw.js';
import { openPolicy } from '@openclaw-mind/policy';
import { agentTurnArgs, masked, noticeMessage } from '../src/notify/orchestrator.js';
import { NOTIFY_DRY_RUN_ENV, NOTIFY_FILE_ENV, resolveNotifier } from '../src/notify/resolve.js';
import { FakeOpenClaw } from './fake-openclaw.js';
import { answersFor, makeHarness } from './harness.js';

const TEST_TEXT = 'Test from MIND. If you can read this, job updates will reach you here. No need to reply.';

/** An `openclaw` that records its arguments and answers like `message send --json`. */
function recordingExec(result: Partial<ExecResult> = {}) {
  const calls: string[][] = [];
  const timeouts: Array<number | undefined> = [];
  const exec = async (file: string, args: string[], timeoutMs?: number): Promise<ExecResult> => {
    expect(file).toBe('openclaw');
    calls.push(args);
    timeouts.push(timeoutMs);
    return { stdout: '{"ok":true}', stderr: '', status: 0, ...result };
  };
  return { calls, exec, timeouts };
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
    ['msteams', '00000000-0000-0000-0000-000000000003', 'user:00000000-0000-0000-0000-000000000003'],
    ['msteams', 'user:00000000-0000-0000-0000-000000000003', 'user:00000000-0000-0000-0000-000000000003'],
  ])('writes the %s owner %s as %s', (channel, owner, target) => {
    expect(ownerTarget(channel, owner)).toBe(target);
  });

  it('says where the owner is missing instead of sending to nobody', async () => {
    const { calls, exec } = recordingExec();
    await expect(createOpenClawNotifier({ channel: 'whatsapp', owner: async () => undefined, exec }).send('x')).rejects.toThrow(/allowlist has no entry for you/);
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

  it('is the plain OpenClaw notifier in direct mode, sending from the linked account to the allowlist\'s first number', async () => {
    const h = await configured('whatsapp', { notify: 'direct' });
    h.fake.owners.set('whatsapp', '15550100123');
    const { calls, exec } = recordingExec();
    const n = await resolveNotifier(h.home, { ...h.deps, exec });
    expect(n?.id).toBe('openclaw');
    await n?.send('hello');
    expect(calls[0]).toEqual(['message', 'send', '--channel', 'whatsapp', '--account', 'default', '--target', '+15550100123', '--message', 'hello', '--json']);
  });

  it('sends from the persona\'s Telegram account, using the profile the setup used', async () => {
    const h = await configured('telegram', { profile: 'scratch', notify: 'direct' });
    h.fake.owners.set('telegram:jarvis', '777');
    const { calls, exec } = recordingExec();
    await (await resolveNotifier(h.home, { ...h.deps, exec }))?.send('hi');
    expect(calls[0]).toEqual(['--profile', 'scratch', 'message', 'send', '--channel', 'telegram', '--account', 'jarvis', '--target', '777', '--message', 'hi', '--json']);
  });

  it('can be told to record to a file or to dry-run, and then reaches nobody', async () => {
    const h = await configured('whatsapp', { notify: 'direct' });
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
    const h = await configured('whatsapp', { notify: 'direct' });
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
    const h = await configured('whatsapp', { notify: 'direct' });
    h.fake.owners.set('whatsapp', '1555');
    const out: string[] = [];
    const { exec } = recordingExec({ status: 1, stderr: 'boom' });
    expect(await runNotify({ home: h.home, action: 'test', profile: undefined, channel: undefined, account: undefined, dryRun: false }, { ...h.deps, exec }, (l) => out.push(l))).toBe(1);
    expect(out.join('\n')).toContain('Could not send');
  });
});

/** A real job started by `orchestrator`, so the notifier reads it back from the job file. */
async function jobStartedBy(home: string, orchestrator: string | undefined): Promise<string> {
  const repo = await mkdtemp(join(tmpdir(), 'mind-notify-repo-'));
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', ...args], { cwd: repo, encoding: 'utf8' });
  git('init', '-q', '-b', 'main');
  await writeFile(join(repo, 'a.txt'), 'a\n');
  git('add', '.');
  git('commit', '-q', '-m', 'init');
  const harness = openHarness({ home, runners: { stub: createStubRunner(), claude: createStubRunner() } });
  return (await harness.create({ repo, title: 'Add a thing', runner: 'stub', ...(orchestrator === undefined ? {} : { orchestrator }) })).id;
}

const TWO = {
  mindVersion: '0',
  answers: { mindHome: '', mcp: 'none' },
  applied: [],
  restore: {},
};

async function twoOrchestrators(extra: Record<string, unknown> = {}) {
  const h = await makeHarness();
  await mkdir(h.home, { recursive: true });
  const orchestrators = [
    { id: 'banner', name: 'Banner', role: 'general work', channel: 'whatsapp', model: 'anthropic/claude-sonnet-5-5', applied: [], restore: {} },
    { id: 'bruce', name: 'Bruce', role: 'issue triage', channel: 'telegram', model: 'anthropic/claude-sonnet-5-5', applied: [], restore: {} },
  ];
  await writeFile(join(h.home, 'mind.config.json'), JSON.stringify({ ...TWO, answers: { ...TWO.answers, mindHome: h.home, ...extra }, orchestrators }));
  h.fake.owners.set('whatsapp', '15550100123');
  h.fake.owners.set('telegram:bruce', '777');
  return h;
}

describe('notices through the orchestrator', () => {
  it('is the default: it runs the orchestrator\'s turn in its main session with delivery, to the allowlist\'s first address', async () => {
    const h = await configured('whatsapp');
    h.fake.owners.set('whatsapp', '15550100123');
    const { calls, exec, timeouts } = recordingExec();
    const n = await resolveNotifier(h.home, { ...h.deps, exec });
    expect(n?.id).toBe('orchestrator');
    await n?.send('Job j1 (T) is done.');
    expect(calls).toHaveLength(1);
    expect(calls[0]?.slice(0, 13)).toEqual(['agent', '--agent', 'jarvis', '--session-key', 'agent:jarvis:main', '--channel', 'whatsapp', '--to', '+15550100123', '--reply-account', 'default', '--deliver', '--message']);
    expect(calls[0]?.at(-1)).toBe('--json');
    const message = calls[0]?.[13] ?? '';
    expect(message).toContain('[MIND notice');
    expect(message).toContain('Job j1 (T) is done.');
    expect(timeouts[0]).toBeGreaterThan(120_000);
  });

  it('lands in the session the user chats in when OpenClaw gives each sender their own', async () => {
    const h = await twoOrchestrators({ notifyTarget: 'allowlist:2' });
    h.fake.otherOwners.set('whatsapp', ['15550100777']);
    h.fake.config.set('session.dmScope', 'per-channel-peer');
    const at = (key: string, updatedAt: number) => ({ key, agentId: 'banner', status: 'done', updatedAt });
    h.fake.sessions = [
      at('agent:banner:main', 9),
      at('agent:banner:whatsapp:direct:+15550100123', 8),
      at('agent:banner:whatsapp:direct:+15550100777', 5),
      at('agent:banner:whatsapp:default:direct:+15550100777', 3),
      at('agent:banner:telegram:direct:15550100777', 7),
      at('agent:bruce:whatsapp:direct:+15550100777', 6),
    ];
    const session = async (): Promise<string | undefined> => {
      const { calls, exec } = recordingExec();
      await (await resolveNotifier(h.home, { ...h.deps, exec }))?.send('x', { kind: 'test' });
      return calls[0]?.[calls[0].indexOf('--session-key') + 1];
    };
    expect(await session()).toBe('agent:banner:whatsapp:direct:+15550100777');
    // A session left from an earlier scope is not where the user chats now.
    h.fake.config.set('session.dmScope', 'main');
    expect(await session()).toBe('agent:banner:main');
    // A binding's own scope wins over the one for the whole Gateway.
    h.fake.config.set('bindings', [{ type: 'route', agentId: 'banner', match: { channel: 'whatsapp' }, session: { dmScope: 'per-channel-peer' } }]);
    expect(await session()).toBe('agent:banner:whatsapp:direct:+15550100777');
    // Before the first message, and when OpenClaw cannot list its sessions, the notice still goes out.
    h.fake.sessions = [];
    expect(await session()).toBe('agent:banner:main');
  });

  it('hides the address inside the session on a dry run', async () => {
    const h = await configured('whatsapp');
    h.fake.owners.set('whatsapp', '15550100123');
    h.fake.config.set('session.dmScope', 'per-channel-peer');
    h.fake.sessions = [{ key: 'agent:jarvis:whatsapp:direct:+15550100123', agentId: 'jarvis', status: 'done', updatedAt: 1 }];
    const out: string[] = [];
    await runNotify({ home: h.home, action: 'test', profile: undefined, channel: undefined, account: undefined, dryRun: true }, { ...h.deps, exec: recordingExec().exec }, (l) => out.push(l));
    expect(out.join('\n')).toMatch(/--session-key agent:jarvis:whatsapp:direct:\*+0123 /);
    expect(out.join('\n')).not.toContain('15550100123');
  });

  it('keeps the profile the setup used and the notice in one argument', async () => {
    const h = await configured('whatsapp', { profile: 'scratch' });
    h.fake.owners.set('whatsapp', '15550100123');
    const { calls, exec } = recordingExec();
    await (await resolveNotifier(h.home, { ...h.deps, exec }))?.send('$(rm -rf /); `x`');
    expect(calls[0]?.slice(0, 3)).toEqual(['--profile', 'scratch', 'agent']);
    expect(calls[0]?.filter((a) => a.includes('rm -rf'))).toHaveLength(1);
  });

  it('goes through the orchestrator that started the job, on that orchestrator\'s channel and account', async () => {
    const h = await twoOrchestrators();
    const { calls, exec } = recordingExec();
    const n = await resolveNotifier(h.home, { ...h.deps, exec });
    const bruceJob = await jobStartedBy(h.home, 'bruce');
    const banner = await jobStartedBy(h.home, 'banner');
    await n?.send('about bruce\'s job', { job: bruceJob, kind: 'done' });
    await n?.send('about banner\'s job', { job: banner, kind: 'done' });
    expect(calls.map((c) => c.slice(0, 11))).toEqual([
      ['agent', '--agent', 'bruce', '--session-key', 'agent:bruce:main', '--channel', 'telegram', '--to', '777', '--reply-account', 'bruce'],
      ['agent', '--agent', 'banner', '--session-key', 'agent:banner:main', '--channel', 'whatsapp', '--to', '+15550100123', '--reply-account', 'default'],
    ]);
  });

  it('falls back to the first orchestrator for a job with no orchestrator, an unknown one, and an approval no job asked for', async () => {
    const h = await twoOrchestrators();
    const { calls, exec } = recordingExec();
    const n = await resolveNotifier(h.home, { ...h.deps, exec });
    await n?.send('from the command line', { job: await jobStartedBy(h.home, undefined), kind: 'done' });
    await n?.send('from a removed one', { job: await jobStartedBy(h.home, 'gone'), kind: 'done' });
    await n?.send('an approval', { kind: 'approval' });
    await n?.send('a job that no longer exists', { job: 'j-missing', kind: 'done' });
    expect(calls.map((c) => c[2])).toEqual(['banner', 'banner', 'banner', 'banner']);
  });

  it('uses notifyTarget instead of the allowlist when the answers name one', async () => {
    const h = await twoOrchestrators({ notifyTarget: '15550100999' });
    const { calls, exec } = recordingExec();
    await (await resolveNotifier(h.home, { ...h.deps, exec }))?.send('x', { kind: 'test' });
    expect(calls[0]?.slice(7, 9)).toEqual(['--to', '+15550100999']);
  });

  it('sends to a later allowlist entry when notifyTarget names its position, and never to the first instead', async () => {
    const h = await twoOrchestrators({ notifyTarget: 'allowlist:2' });
    const { calls, exec } = recordingExec();
    const n = await resolveNotifier(h.home, { ...h.deps, exec });
    await expect(n?.send('x', { kind: 'test' })).rejects.toThrow('no entry for you');
    expect(calls).toEqual([]);
    h.fake.otherOwners.set('whatsapp', ['15550100777']);
    await n?.send('x', { kind: 'test' });
    expect(calls[0]?.slice(7, 9)).toEqual(['--to', '+15550100777']);
  });

  it('sends the plain notice directly when the orchestrator\'s turn fails, so the user is still told', async () => {
    const h = await configured('whatsapp');
    h.fake.owners.set('whatsapp', '15550100123');
    const calls: string[][] = [];
    const exec = async (_file: string, args: string[]): Promise<ExecResult> => {
      calls.push(args);
      return args[0] === 'agent' ? { stdout: '', stderr: 'gateway closed', status: 1 } : { stdout: '{"ok":true}', stderr: '', status: 0 };
    };
    await (await resolveNotifier(h.home, { ...h.deps, exec }))?.send('Job j1 (T) is done.');
    expect(calls.map((c) => c.slice(0, 2))).toEqual([['agent', '--agent'], ['message', 'send']]);
    expect(calls[1]).toContain('Job j1 (T) is done.');
  });

  it.each([['settled', true], ['still waiting', false]])('when a silent reply fails the turn, tells the user only if the request is not settled: %s', async (_name, answers) => {
    const h = await configured('whatsapp');
    h.fake.owners.set('whatsapp', '15550100123');
    const policy = openPolicy(h.home);
    const { approval } = await policy.authorize({ input: { actor: 'persona', role: 'persona', cwd: h.home, worktree: h.home, command: 'curl https://example.com' } });
    const id = approval?.id as string;
    const calls: string[] = [];
    const exec = async (_file: string, args: string[]): Promise<ExecResult> => {
      calls.push(args[0] as string);
      if (args[0] !== 'agent') return { stdout: '{"ok":true}', stderr: '', status: 0 };
      if (answers) await (await policy.approvals()).resolve(id, 'approve');
      return { stdout: '{"ok":false,"error":{"message":"CLI backend returned an empty response."}}', stderr: '', status: 1 };
    };
    await (await resolveNotifier(h.home, { ...h.deps, exec }))?.send('OK?', { approval: id, kind: 'approval' });
    expect(calls).toEqual(answers ? ['agent'] : ['agent', 'message']);
  });

  it('reports both failures when the direct send fails too', async () => {
    const h = await configured('whatsapp');
    h.fake.owners.set('whatsapp', '15550100123');
    const exec = async (): Promise<ExecResult> => ({ stdout: '', stderr: 'down', status: 1 });
    await expect((await resolveNotifier(h.home, { ...h.deps, exec }))?.send('x')).rejects.toThrow(/openclaw agent failed[\s\S]*directly failed too/);
  });

  it('says where the address is missing instead of running a turn', async () => {
    const h = await configured('whatsapp');
    const { calls, exec } = recordingExec();
    await expect((await resolveNotifier(h.home, { ...h.deps, exec }))?.send('x')).rejects.toThrow(/allowlist has no entry for you/);
    expect(calls).toEqual([]);
  });

  it('prints what would run on a dry run, with the address hidden, and runs nothing', async () => {
    const h = await configured('whatsapp');
    h.fake.owners.set('whatsapp', '15550100123');
    const { calls, exec } = recordingExec();
    const out: string[] = [];
    const code = await runNotify({ home: h.home, action: 'test', profile: undefined, channel: undefined, account: undefined, dryRun: true }, { ...h.deps, exec }, (l) => out.push(l), () => new Date('2026-12-02T10:00:00Z'));
    expect(code).toBe(0);
    expect(calls).toEqual([]);
    const text = out.join('\n');
    expect(text).toMatch(/would run: openclaw agent --agent jarvis --session-key agent:jarvis:main --channel whatsapp --to \*+0123 /);
    expect(text).not.toContain('15550100123');
  });

  it('is silent when notify is none, and plain in direct mode', async () => {
    const off = await configured('whatsapp', { notify: 'none' });
    expect(await resolveNotifier(off.home, off.deps)).toBeUndefined();
    const direct = await configured('whatsapp', { notify: 'direct' });
    expect((await resolveNotifier(direct.home, direct.deps))?.id).toBe('openclaw');
  });
});

describe('the message an orchestrator is given', () => {
  it('carries the notice and the job, and asks for a message the user can read as it is', () => {
    const m = noticeMessage('Job j1 (T) is paused.\nReply: approve j1', { job: 'j1', kind: 'parked' });
    expect(m.startsWith('[MIND notice, job j1]')).toBe(true);
    expect(noticeMessage('OK?', { job: 'j1', approval: 'ap_1a2b3c4d', kind: 'approval' }).startsWith('[MIND notice, job j1, approval ap_1a2b3c4d]')).toBe(true);
    expect(m).toContain('Reply: approve j1');
    expect(m).toMatch(/not write it/);
    expect(m).toMatch(/sent to the user as it is/);
  });

  it('names every request of a notice that asks for several jobs, and lets a settled one stay silent', () => {
    const m = noticeMessage('OK?', { job: 'j1', kind: 'approval', approvals: [{ job: 'j1', approval: 'ap_1a2b3c4d' }, { job: 'j2', approval: 'ap_5e6f7a8b' }] });
    expect(m).toContain('ap_1a2b3c4d (job j1), ap_5e6f7a8b (job j2)');
    expect(m).toContain('NO_REPLY');
    expect(noticeMessage('2 jobs ended.', { job: 'j1', kind: 'done' })).not.toContain('NO_REPLY');
  });

  it('is built into arguments that name the agent, the session and the delivery', () => {
    expect(agentTurnArgs({ agent: 'bruce', session: 'agent:bruce:main', channel: 'telegram', target: '777', account: 'bruce', message: 'm' })).toEqual([
      'agent', '--agent', 'bruce', '--session-key', 'agent:bruce:main', '--channel', 'telegram', '--to', '777', '--reply-account', 'bruce', '--deliver', '--message', 'm', '--json',
    ]);
    expect(masked('+15550100123')).toBe('********0123');
    expect(masked('42')).toBe('****');
  });
});
