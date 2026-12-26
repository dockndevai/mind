import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseSetupAnswers } from '@openclaw-mind/contracts';
import { defaultPolicy, openclawAllowlist } from '@openclaw-mind/policy';
import { runDoctor } from '../src/commands/doctor.js';
import { runSetup } from '../src/commands/setup.js';
import { runUninstall } from '../src/commands/uninstall.js';
import { buildPlan } from '../src/plan.js';
import { renderTemplate } from '../src/steps/persona-workspace.js';
import { templatesDir } from '../src/paths.js';
import { readdir } from 'node:fs/promises';
import { answersFor, makeHarness } from './harness.js';
import { FakeOpenClaw } from './fake-openclaw.js';

async function writeAnswers(home: string, extra: Record<string, unknown> = {}): Promise<string> {
  await mkdir(join(home, '..'), { recursive: true });
  const file = join(home, '..', 'answers.json');
  await writeFile(file, JSON.stringify(answersFor(home, extra)));
  return file;
}

const setup = (config: string) => ({ config, profile: undefined, yes: false });
const exists = (p: string) => stat(p).then(() => true, () => false);

describe('setup', () => {
  it('registers the persona, writes its workspace and config, and leaves other agents alone', async () => {
    const h = await makeHarness();
    const code = await runSetup(setup(await writeAnswers(h.home)), h.deps);

    expect(code).toBe(0);
    const agent = h.fake.agents.get('jarvis');
    expect(agent).toMatchObject({ name: 'Jarvis', workspace: join(h.home, 'agents', 'jarvis') });
    expect(h.fake.agents.get('main')).toEqual({ id: 'main', name: undefined, workspace: '/fake/main' });
    for (const f of ['AGENTS.md', 'SOUL.md', 'IDENTITY.md', 'USER.md', 'MEMORY.md']) {
      expect(await exists(join(h.home, 'agents', 'jarvis', f))).toBe(true);
    }
    expect(await readFile(join(h.home, 'agents', 'jarvis', 'SOUL.md'), 'utf8')).toContain('Jarvis');
    expect(await readFile(join(h.home, 'agents', 'jarvis', 'IDENTITY.md'), 'utf8')).toContain('chief of staff for engineering');
    expect(await exists(join(h.home, 'projects'))).toBe(true);
    expect(await exists(join(h.home, 'state'))).toBe(true);
    expect(h.fake.exec.get('jarvis')).toEqual({ security: 'allowlist', ask: 'on-miss' });
    expect(h.fake.allow.get('jarvis')?.has('git')).toBe(true);
    expect(h.fake.allow.has('main')).toBe(false);
    expect(h.fake.models.get('jarvis')).toEqual({ model: 'anthropic/claude-sonnet-5-5', runtime: 'claude-cli' });
    expect(h.fake.models.has('main')).toBe(false);

    const config = JSON.parse(await readFile(join(h.home, 'mind.config.json'), 'utf8'));
    expect(config.applied).toEqual(['mind-home', 'mind-runtime', 'mind-extensions', 'memory-plugins', 'web-search', 'event-hooks', ...(process.platform === 'darwin' ? ['voice-replies'] : []), 'instant-ack', 'mind-config']);
    expect(config.orchestrators).toHaveLength(1);
    expect(config.orchestrators[0].applied).toEqual(['persona-workspace', 'openclaw-agent', 'persona-tools', 'persona-model', 'orchestrator-delegation', 'exec-allowlist']);
    expect(config.answers.persona).toBeUndefined();
  });

  it('reads ~ in an answers file as the home folder, so one file works on any Mac', async () => {
    const h = await makeHarness();
    h.deps.homeDir = join(h.home, '..');
    const file = join(h.home, '..', 'answers.json');
    await writeFile(file, JSON.stringify(answersFor('~/mind-home')));
    expect(await runSetup(setup(file), h.deps)).toBe(0);
    expect(await exists(join(h.home, 'mind.config.json'))).toBe(true);
  });

  it('accepts the reference answers that onboarding offers as its defaults', async () => {
    const raw = JSON.parse(await readFile(join(import.meta.dirname, '..', '..', '..', 'onboarding', 'reference', 'answers.json'), 'utf8'));
    expect(parseSetupAnswers({ ...raw, mindHome: '/Users/someone/mind-home' })).toMatchObject({ ok: true });
  });

  it('says what it is doing while the steps run, so a slow plugin install does not look stuck', async () => {
    const h = await makeHarness();
    expect(await runSetup(setup(await writeAnswers(h.home)), h.deps)).toBe(0);
    const working = h.out.indexOf('  ... MIND extensions in OpenClaw');
    expect(working).toBeGreaterThan(-1);
    expect(h.out.slice(working).some((l) => l.includes('installing mind-core'))).toBe(true);
    expect(working).toBeLessThan(h.out.findIndex((l) => l.includes('Setup complete')));
  });

  it('takes the persona allowlist from the policy service, nothing more and nothing less', async () => {
    const h = await makeHarness();
    await runSetup(setup(await writeAnswers(h.home)), h.deps);
    const want = openclawAllowlist(defaultPolicy()).patterns.sort();
    expect([...(h.fake.allow.get('jarvis') ?? [])].sort()).toEqual(want);
    // Programs policy asks about or denies for the persona never reach the allowlist.
    for (const p of ['curl', 'ssh', 'rm', 'sudo', 'docker']) expect(want).not.toContain(p);
    expect(want).toEqual(expect.arrayContaining(['git', 'pnpm', 'ls']));
    // A second run adds nothing.
    h.fake.mutations.length = 0;
    await runSetup(setup(await writeAnswers(h.home)), h.deps);
    expect(h.fake.mutations.filter((m) => m.startsWith('allowCommand'))).toEqual([]);
  });

  it('applies nothing on a second run and keeps a file the user edited', async () => {
    const h = await makeHarness();
    const file = await writeAnswers(h.home);
    await runSetup(setup(file), h.deps);
    const soul = join(h.home, 'agents', 'jarvis', 'SOUL.md');
    await writeFile(soul, 'my own soul');
    h.fake.mutations.length = 0;
    const configBefore = await readFile(join(h.home, 'mind.config.json'), 'utf8');
    h.out.length = 0;

    expect(await runSetup(setup(file), h.deps)).toBe(0);

    expect(h.fake.mutations).toEqual([]);
    expect(await readFile(soul, 'utf8')).toBe('my own soul');
    expect(await readFile(join(h.home, 'mind.config.json'), 'utf8')).toBe(configBefore);
    expect(h.out.join('\n')).not.toContain('applied');
  });

  it('repairs a partial install by applying only what is missing', async () => {
    const h = await makeHarness();
    const file = await writeAnswers(h.home);
    await runSetup(setup(file), h.deps);
    h.fake.allow.get('jarvis')?.delete('git');
    h.fake.mutations.length = 0;

    expect(await runSetup(setup(file), h.deps)).toBe(0);
    expect(h.fake.mutations.filter((m) => !m.startsWith('setAgentExec'))).toEqual(['allowCommand jarvis']);
  });

  it('refuses to take over an OpenClaw agent it did not create', async () => {
    const h = await makeHarness();
    h.fake.agents.set('jarvis', { id: 'jarvis', name: 'Jarvis', workspace: '/somewhere/else' });
    const code = await runSetup(setup(await writeAnswers(h.home)), h.deps);

    expect(code).toBe(1);
    expect(h.out.join('\n')).toContain('did not create');
    expect(h.fake.mutations).toEqual([]);
    expect(h.fake.allow.has('jarvis')).toBe(false);
  });

  it('stops before asking or changing anything when OpenClaw is older than the minimum', async () => {
    const h = await makeHarness({ fake: new FakeOpenClaw('2026.11.12') });
    const code = await runSetup({ config: undefined, profile: undefined, yes: false }, h.deps);

    expect(code).toBe(1);
    expect(h.promptCalls).toEqual([]);
    expect(h.fake.mutations).toEqual([]);
    expect(h.out.join('\n')).toMatch(/older than the minimum 2026\.11\.13[\s\S]*npm install -g openclaw@2026\.12\.4/);
  });

  it('honours the test-only minimum override', async () => {
    const h = await makeHarness({ env: { MIND_TEST_MIN_OPENCLAW_VERSION: '2099.1.1' } });
    expect(await runSetup(setup(await writeAnswers(h.home)), h.deps)).toBe(1);
    expect(h.out.join('\n')).toContain('older than the minimum 2099.1.1');
    expect(h.fake.mutations).toEqual([]);
  });

  it('stops with the install command when OpenClaw is missing', async () => {
    const h = await makeHarness({ fake: new FakeOpenClaw(null) });
    expect(await runSetup(setup(await writeAnswers(h.home)), h.deps)).toBe(1);
    expect(h.out.join('\n')).toContain('npm install -g openclaw@2026.12.4');
  });

  it('rejects answers that contain a token', async () => {
    const h = await makeHarness();
    const file = await writeAnswers(h.home, { telegramToken: '123456:SECRET' });
    expect(await runSetup(setup(file), h.deps)).toBe(2);
    expect(h.out.join('\n')).not.toContain('SECRET');
    expect(h.fake.mutations).toEqual([]);
  });
});

describe('telegram', () => {
  it('reports it needs a token, finishes the other steps, and exits non-zero', async () => {
    const h = await makeHarness();
    h.fake.owners.set('telegram', 'owner-id');
    const code = await runSetup(setup(await writeAnswers(h.home, { channel: 'telegram' })), h.deps);

    expect(code).toBe(1);
    expect(h.fake.agents.has('jarvis')).toBe(true);
    expect(h.fake.telegramAccounts.size).toBe(0);
    expect(h.out.join('\n')).toMatch(/needs a bot token[\s\S]*MIND_TELEGRAM_TOKEN/);
  });

  it('hands the token from the environment to OpenClaw and never stores or prints it', async () => {
    const token = '987654:ENV-TOKEN-VALUE';
    const h = await makeHarness({ env: { MIND_TELEGRAM_TOKEN: token } });
    h.fake.owners.set('telegram', 'owner-id');
    const code = await runSetup(setup(await writeAnswers(h.home, { channel: 'telegram' })), h.deps);

    expect(code).toBe(0);
    expect(h.fake.tokens).toEqual([token]);
    expect(h.fake.bound).toEqual([{ agentId: 'jarvis', channel: 'telegram', accountId: 'jarvis' }]);
    expect(h.out.join('\n')).not.toContain(token);
    expect(await readFile(join(h.home, 'mind.config.json'), 'utf8')).not.toContain(token);

    h.fake.mutations.length = 0;
    expect(await runSetup(setup(await writeAnswers(h.home, { channel: 'telegram' })), h.deps)).toBe(0);
    expect(h.fake.mutations).toEqual([]);
  });
});

describe('plan', () => {
  const machine = {
    node: { kind: 'ok', version: 'v24.23.0' },
    openclaw: { kind: 'ok', version: '2026.11.13' },
    claudeCode: { kind: 'logged-in' },
    gateway: { kind: 'stopped' },
  } as const;
  const parse = (extra: Record<string, unknown> = {}) => {
    const r = parseSetupAnswers(answersFor('/tmp/mh', extra));
    if (!r.ok) throw new Error(r.errors.join());
    return r.value;
  };
  const ids = (p: ReturnType<typeof buildPlan>) => (p.kind === 'ready' ? p.steps.map((s) => s.id) : p.blockers.map((b) => b.message));

  it('orders the steps and includes Telegram only when asked for', () => {
    expect(ids(buildPlan(machine, { kind: 'absent' }, parse()))).toEqual([
      'mind-home', 'mind-runtime', 'persona-workspace', 'openclaw-agent', 'mind-extensions', 'persona-tools', 'persona-model', 'orchestrator-delegation', 'exec-allowlist', 'memory-plugins', 'web-search', 'event-hooks', 'voice-replies', 'instant-ack', 'notify-target', 'mind-config',
    ]);
    expect(ids(buildPlan(machine, { kind: 'absent' }, parse({ channel: 'telegram' })))).toContain('telegram-channel');
  });

  it('builds the same plan from the same answers however they arrive', () => {
    const fromFile = parse();
    const fromPrompts = parse({ persona: { name: 'Jarvis', role: 'chief of staff for engineering' } });
    expect(ids(buildPlan(machine, { kind: 'absent' }, fromFile))).toEqual(ids(buildPlan(machine, { kind: 'absent' }, fromPrompts)));
  });

  it('blocks on a missing or old OpenClaw, an unsupported Node, and a config it cannot read', () => {
    const blocked = (m: object, h: object = { kind: 'absent' }) => buildPlan({ ...machine, ...m } as never, h as never, parse());
    expect(blocked({ openclaw: { kind: 'missing' } }).kind).toBe('blocked');
    expect(blocked({ openclaw: { kind: 'too-old', version: '2026.1.1', minimum: '2026.11.13' } }).kind).toBe('blocked');
    expect(blocked({ node: { kind: 'unsupported', version: 'v22.0.0' } }).kind).toBe('blocked');
    expect(blocked({}, { kind: 'unreadable-config', reason: 'x' }).kind).toBe('blocked');
    expect(blocked({}, { kind: 'configured', orchestratorIds: ['someone-else'] }).kind).toBe('ready');
    expect(blocked({}, { kind: 'configured', orchestratorIds: ['jarvis'] }).kind).toBe('ready');
  });
});

describe('persona model', () => {
  it('uses the model from the answers', async () => {
    const h = await makeHarness();
    await runSetup(setup(await writeAnswers(h.home, { model: 'anthropic/claude-opus-5-5' })), h.deps);
    expect(h.fake.models.get('jarvis')).toEqual({ model: 'anthropic/claude-opus-5-5', runtime: 'claude-cli' });
  });

  it('is blocked with a login instruction when Claude Code is logged out, and the rest of setup still runs', async () => {
    const h = await makeHarness();
    h.deps.claudeCode = async () => ({ kind: 'logged-out' });
    expect(await runSetup(setup(await writeAnswers(h.home)), h.deps)).toBe(1);
    expect(h.fake.models.has('jarvis')).toBe(false);
    expect(h.fake.agents.has('jarvis')).toBe(true);
    expect(h.out.join('\n')).toContain('claude auth login');
  });

  it('rejects a model Claude Code cannot run', () => {
    const r = parseSetupAnswers(answersFor('/tmp/mh', { model: 'openai/gpt-6' }));
    expect(r.ok).toBe(false);
  });
});

describe('doctor', () => {
  it('passes after setup, applies nothing, and fails on the one broken check', async () => {
    const h = await makeHarness();
    await runSetup(setup(await writeAnswers(h.home)), h.deps);
    h.fake.running = true;
    h.fake.mutations.length = 0;
    h.out.length = 0;

    expect(await runDoctor({ home: h.home, profile: undefined }, h.deps)).toBe(0);
    expect(h.fake.mutations).toEqual([]);

    h.fake.allow.get('jarvis')?.delete('git');
    h.out.length = 0;
    expect(await runDoctor({ home: h.home, profile: undefined }, h.deps)).toBe(1);
    const failures = h.out.filter((l) => l.startsWith('FAIL'));
    expect(failures).toEqual(['FAIL  Command allowlist for the orchestrator']);
    expect(h.out.join('\n')).toContain('mind setup');
  });

  it('fails on a stopped Gateway and says how to start it', async () => {
    const h = await makeHarness();
    await runSetup(setup(await writeAnswers(h.home)), h.deps);
    h.out.length = 0;
    expect(await runDoctor({ home: h.home, profile: 'scratch' }, h.deps)).toBe(1);
    expect(h.out.filter((l) => l.startsWith('FAIL'))).toEqual(['FAIL  Gateway']);
    expect(h.out.join('\n')).toContain('openclaw --profile scratch gateway start');
  });

  it('fails when there is no config', async () => {
    const h = await makeHarness();
    expect(await runDoctor({ home: h.home, profile: undefined }, h.deps)).toBe(1);
  });
});

describe('uninstall', () => {
  it('removes the agent and its allowlist, keeps MIND home and the workspace, and leaves other agents', async () => {
    const h = await makeHarness({ env: { MIND_TELEGRAM_TOKEN: '1:t' } });
    h.fake.owners.set('telegram', 'owner-id');
    await runSetup(setup(await writeAnswers(h.home, { channel: 'telegram' })), h.deps);
    h.fake.allow.set('main', new Set(['/usr/bin/uname']));

    expect(await runUninstall({ home: h.home, profile: undefined, purge: false }, h.deps)).toBe(0);

    expect(h.fake.agents.has('jarvis')).toBe(false);
    expect(h.fake.agents.has('main')).toBe(true);
    expect([...(h.fake.allow.get('main') ?? [])]).toEqual(['/usr/bin/uname']);
    expect(h.fake.bound).toEqual([]);
    expect(h.fake.telegramAccounts.size).toBe(0);
    expect(await exists(join(h.home, 'agents', 'jarvis', 'SOUL.md'))).toBe(true);
    expect(await exists(join(h.home, 'agents', 'jarvis.mind-keep'))).toBe(false);
    expect(JSON.parse(await readFile(join(h.home, 'mind.config.json'), 'utf8')).applied).toEqual(['mind-home', 'mind-config']);
    expect(JSON.parse(await readFile(join(h.home, 'mind.config.json'), 'utf8')).orchestrators[0].applied).toEqual(['persona-workspace']);
    expect(await exists(join(h.home, 'runtime'))).toBe(false);

    h.fake.mutations.length = 0;
    expect(await runUninstall({ home: h.home, profile: undefined, purge: false }, h.deps)).toBe(0);
    expect(h.fake.mutations).toEqual([]);
  });

  it('deletes MIND home only with --purge', async () => {
    const h = await makeHarness();
    await runSetup(setup(await writeAnswers(h.home)), h.deps);
    expect(await runUninstall({ home: h.home, profile: undefined, purge: true }, h.deps)).toBe(0);
    expect(await exists(h.home)).toBe(false);
  });
});

describe('templates', () => {
  it('hardcode no persona name and use only known placeholders', async () => {
    for (const f of await readdir(templatesDir)) {
      const text = await readFile(join(templatesDir, f), 'utf8');
      expect(text, f).not.toMatch(/banner|jarvis|vision|friday/i);
      expect(() => renderTemplate(text, { id: 'x', name: 'X', role: 'y' })).not.toThrow();
    }
  });

  it('rejects an unknown placeholder', () => {
    expect(() => renderTemplate('hi {{orchestrator.mood}}', { id: 'x', name: 'X', role: 'y' })).toThrow(/placeholder/);
  });
});

describe('protected folder warning', () => {
  it('warns only for a project repository under Documents, Desktop or Downloads, and says the jobs need Full Disk Access for node', async () => {
    const { protectedFolderWarning } = await import('../src/commands/doctor.js');
    const documents = protectedFolderWarning(['/Users/a/Documents/projects/app'], '/Users/a');
    expect(documents[0]).toContain('~/Documents');
    expect(documents.join('\n')).toMatch(/Full Disk Access[\s\S]*openclaw gateway restart/);
    expect(protectedFolderWarning(['/Users/a/Desktop/app', '/Users/a/Downloads/x'], '/Users/a')[0]).toContain('~/Desktop, ~/Downloads');
    expect(protectedFolderWarning(['/Users/a/code/app'], '/Users/a')).toEqual([]);
    expect(protectedFolderWarning(['/Users/a/DocumentsArchive/app'], '/Users/a')).toEqual([]);
    expect(protectedFolderWarning([], '/Users/a')).toEqual([]);
  });
});
