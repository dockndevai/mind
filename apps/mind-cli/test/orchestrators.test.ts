import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { runDoctor } from '../src/commands/doctor.js';
import { runOrchestrator } from '../src/commands/orchestrator.js';
import { runSetup } from '../src/commands/setup.js';
import { runUninstall } from '../src/commands/uninstall.js';
import { answersFor, makeHarness, type Harness } from './harness.js';

const setup = (config: string) => ({ config, profile: undefined, yes: false });
const exists = (p: string) => stat(p).then(() => true, () => false);
const readConfig = async (h: Harness) => JSON.parse(await readFile(join(h.home, 'mind.config.json'), 'utf8'));

async function writeJson(h: Harness, name: string, value: unknown): Promise<string> {
  await mkdir(join(h.home, '..'), { recursive: true });
  const file = join(h.home, '..', name);
  await writeFile(file, JSON.stringify(value));
  return file;
}

const BRUCE = { name: 'Bruce', role: 'triage incoming issues', channel: 'telegram' };
const orchestrator = (h: Harness, action: string, extra: { answers?: string; args?: string[] } = {}) =>
  runOrchestrator({ home: h.home, action, args: extra.args ?? [], answers: extra.answers, profile: undefined }, h.deps);

/** A home with Jarvis on WhatsApp, the linked account routed to it, and the user's address known. */
async function withJarvis(env: NodeJS.ProcessEnv = {}): Promise<Harness> {
  const h = await makeHarness({ env });
  h.fake.chat.set('whatsapp', ['default']);
  h.fake.owners.set('whatsapp', '15550100123');
  h.fake.owners.set('telegram', '777');
  expect(await runSetup(setup(await writeJson(h, 'answers.json', answersFor(h.home, { channel: 'whatsapp' }))), h.deps)).toBe(0);
  return h;
}

describe('mind orchestrator add', () => {
  it('gives the new orchestrator its own workspace, agent, tools, model, allowlist and channel, and leaves the first alone', async () => {
    const h = await withJarvis({ MIND_TELEGRAM_TOKEN: '1:test-token' });
    const before = await readConfig(h);
    h.fake.mutations.length = 0;

    expect(await orchestrator(h, 'add', { answers: await writeJson(h, 'bruce.json', BRUCE) })).toBe(0);

    expect(h.fake.agents.get('bruce')).toMatchObject({ name: 'Bruce', workspace: join(h.home, 'agents', 'bruce') });
    for (const f of ['AGENTS.md', 'SOUL.md', 'IDENTITY.md']) expect(await exists(join(h.home, 'agents', 'bruce', f))).toBe(true);
    expect(await readFile(join(h.home, 'agents', 'bruce', 'AGENTS.md'), 'utf8')).toContain('triage incoming issues');
    expect(h.fake.exec.get('bruce')).toEqual({ security: 'allowlist', ask: 'on-miss' });
    expect(h.fake.models.get('bruce')).toEqual({ model: 'anthropic/claude-sonnet-5-5', runtime: 'claude-cli' });
    expect(h.fake.allowTools.get('bruce')?.alsoAllow).toContain('mind_job_new');
    expect(h.fake.bound).toEqual([
      { agentId: 'jarvis', channel: 'whatsapp', accountId: 'default' },
      { agentId: 'bruce', channel: 'telegram', accountId: 'bruce' },
    ]);
    // Nothing that belongs to the first orchestrator or the home was touched.
    expect(h.fake.mutations.filter((m) => m.includes('jarvis') || m.includes('Plugin'))).toEqual([]);

    const after = await readConfig(h);
    expect(after.orchestrators.map((o: { id: string }) => o.id)).toEqual(['jarvis', 'bruce']);
    expect(after.orchestrators[0]).toEqual(before.orchestrators[0]);
    expect(after.orchestrators[1].applied).toEqual(['persona-workspace', 'openclaw-agent', 'persona-tools', 'persona-model', 'orchestrator-delegation', 'exec-allowlist', 'telegram-channel', 'orchestrator-routines']);
    expect(JSON.stringify(after)).not.toContain('test-token');
  });

  it('keeps one workspace manifest per orchestrator, so an edited file of one is not overwritten by the other', async () => {
    const h = await withJarvis({ MIND_TELEGRAM_TOKEN: '1:t' });
    await orchestrator(h, 'add', { answers: await writeJson(h, 'bruce.json', BRUCE) });
    await writeFile(join(h.home, 'agents', 'bruce', 'SOUL.md'), 'bruce soul, edited');
    h.fake.mutations.length = 0;
    expect(await runSetup(setup(await writeJson(h, 'answers.json', answersFor(h.home, { channel: 'whatsapp' }))), h.deps)).toBe(0);
    expect(await readFile(join(h.home, 'agents', 'bruce', 'SOUL.md'), 'utf8')).toBe('bruce soul, edited');
    expect(await exists(join(h.home, 'state', 'workspace-manifest.jarvis.json'))).toBe(true);
    expect(await exists(join(h.home, 'state', 'workspace-manifest.bruce.json'))).toBe(true);
  });

  it('refuses a name that is already an orchestrator, bad answers, and a home with no setup', async () => {
    const empty = await makeHarness();
    expect(await orchestrator(empty, 'add', { answers: await writeJson(empty, 'b.json', BRUCE) })).toBe(1);
    expect(empty.out.join('\n')).toContain('mind setup');

    const h = await withJarvis({ MIND_TELEGRAM_TOKEN: '1:t' });
    h.out.length = 0;
    expect(await orchestrator(h, 'add', { answers: await writeJson(h, 'j.json', { name: 'Jarvis', role: 'again', channel: 'none' }) })).toBe(2);
    expect(h.out.join('\n')).toContain('already an orchestrator');
    expect(await orchestrator(h, 'add', { answers: await writeJson(h, 'bad.json', { name: 'X', channel: 'none' }) })).toBe(2);
    expect(await orchestrator(h, 'add', { answers: await writeJson(h, 'secret.json', { ...BRUCE, botToken: '1:abc' }) })).toBe(2);
    expect(h.out.join('\n')).not.toContain('1:abc');
    expect(h.fake.agents.has('x')).toBe(false);
  });

  it('asks questions when there is no answers file', async () => {
    const h = await withJarvis({ MIND_TELEGRAM_TOKEN: '1:t' });
    h.deps.prompts.askOrchestrator = async () => BRUCE;
    expect(await orchestrator(h, 'add')).toBe(0);
    expect(h.fake.agents.has('bruce')).toBe(true);
  });

  it('does not take a WhatsApp account another orchestrator answers on, and says how to give it its own', async () => {
    const h = await withJarvis();
    h.out.length = 0;
    const code = await orchestrator(h, 'add', { answers: await writeJson(h, 'b.json', { ...BRUCE, channel: 'whatsapp' }) });
    expect(code).toBe(1);
    expect(h.fake.bound).toEqual([{ agentId: 'jarvis', channel: 'whatsapp', accountId: 'default' }]);
    expect(h.out.join('\n')).toMatch(/already answers as the orchestrator "jarvis"[\s\S]*second WhatsApp account/);
  });

  it('routes a second linked WhatsApp account to its own orchestrator, and removing it unroutes only that one', async () => {
    const h = await withJarvis();
    h.fake.chat.set('whatsapp', ['default', 'work']);
    h.fake.owners.set('whatsapp:work', '15550100456');
    expect(await orchestrator(h, 'add', { answers: await writeJson(h, 'b.json', { ...BRUCE, channel: 'whatsapp', account: 'work' }) })).toBe(0);
    expect(h.fake.bound).toEqual([
      { agentId: 'jarvis', channel: 'whatsapp', accountId: 'default' },
      { agentId: 'bruce', channel: 'whatsapp', accountId: 'work' },
    ]);
    expect(await orchestrator(h, 'remove', { args: ['bruce'] })).toBe(0);
    expect(h.fake.bound).toEqual([{ agentId: 'jarvis', channel: 'whatsapp', accountId: 'default' }]);
  });
});

describe('mind orchestrator list and remove', () => {
  it('lists each orchestrator with its role and channel', async () => {
    const h = await withJarvis({ MIND_TELEGRAM_TOKEN: '1:t' });
    await orchestrator(h, 'add', { answers: await writeJson(h, 'b.json', BRUCE) });
    h.out.length = 0;
    expect(await orchestrator(h, 'list')).toBe(0);
    expect(h.out).toEqual([
      'jarvis  Jarvis  whatsapp  anthropic/claude-sonnet-5-5  (8 steps applied)',
      '    chief of staff for engineering',
      'bruce  Bruce  telegram  anthropic/claude-sonnet-5-5  (8 steps applied)',
      '    triage incoming issues',
    ]);
  });

  it('undoes exactly what it added for that orchestrator, keeps its workspace, and leaves the others and the home', async () => {
    const h = await withJarvis({ MIND_TELEGRAM_TOKEN: '1:t' });
    await orchestrator(h, 'add', { answers: await writeJson(h, 'b.json', BRUCE) });
    h.fake.allow.set('main', new Set(['/usr/bin/uname']));
    const jarvisAllow = [...(h.fake.allow.get('jarvis') ?? [])].sort();
    h.out.length = 0;

    expect(await orchestrator(h, 'remove', { args: ['bruce'] })).toBe(0);

    expect(h.fake.agents.has('bruce')).toBe(false);
    expect(h.fake.agents.has('jarvis')).toBe(true);
    expect(h.fake.telegramAccounts.size).toBe(0);
    expect(h.fake.bound).toEqual([{ agentId: 'jarvis', channel: 'whatsapp', accountId: 'default' }]);
    expect([...(h.fake.allow.get('jarvis') ?? [])].sort()).toEqual(jarvisAllow);
    expect([...(h.fake.allow.get('main') ?? [])]).toEqual(['/usr/bin/uname']);
    expect(await exists(join(h.home, 'agents', 'bruce', 'SOUL.md'))).toBe(true);
    expect((await h.fake.plugin('mind-execution'))?.enabled).toBe(true);
    const config = await readConfig(h);
    expect(config.orchestrators.map((o: { id: string }) => o.id)).toEqual(['jarvis']);
    expect(config.orchestrators[0].applied).toContain('openclaw-agent');
    expect(h.out.join('\n')).toContain('Jobs it started now report to jarvis');
  });

  it('refuses the last orchestrator and an unknown id', async () => {
    const h = await withJarvis();
    expect(await orchestrator(h, 'remove', { args: ['jarvis'] })).toBe(2);
    expect(h.out.join('\n')).toContain('mind uninstall');
    expect(await orchestrator(h, 'remove', { args: ['nobody'] })).toBe(2);
    expect(await orchestrator(h, 'remove', { args: [] })).toBe(2);
    expect(h.fake.agents.has('jarvis')).toBe(true);
  });

  it('uninstalls every orchestrator and the runtime', async () => {
    const h = await withJarvis({ MIND_TELEGRAM_TOKEN: '1:t' });
    await orchestrator(h, 'add', { answers: await writeJson(h, 'b.json', BRUCE) });
    expect(await exists(join(h.home, 'runtime', 'main.js'))).toBe(true);
    expect(await runUninstall({ home: h.home, profile: undefined, purge: false }, h.deps)).toBe(0);
    expect([...h.fake.agents.keys()]).toEqual(['main']);
    expect(h.fake.bound).toEqual([]);
    expect(await exists(join(h.home, 'runtime'))).toBe(false);
    const config = await readConfig(h);
    // Only the workspace files stay, as they stay on disk: they are the user's to keep.
    expect(config.orchestrators.map((o: { applied: string[] }) => o.applied)).toEqual([['persona-workspace'], ['persona-workspace']]);
  });
});

describe('setup in a home that has orchestrators', () => {
  it('refuses a new orchestrator and points to `mind orchestrator add`', async () => {
    const h = await withJarvis();
    h.out.length = 0;
    const answers = answersFor(h.home, { channel: 'none', persona: { name: 'Vision', role: 'other' } });
    expect(await runSetup(setup(await writeJson(h, 'v.json', answers)), h.deps)).toBe(1);
    expect(h.out.join('\n')).toMatch(/name "vision"[\s\S]*mind orchestrator add/);
    expect(h.fake.agents.has('vision')).toBe(false);
  });

  it('keeps an orchestrator added since when it is run again with the first answers', async () => {
    const h = await withJarvis({ MIND_TELEGRAM_TOKEN: '1:t' });
    await orchestrator(h, 'add', { answers: await writeJson(h, 'b.json', BRUCE) });
    h.fake.mutations.length = 0;
    expect(await runSetup(setup(await writeJson(h, 'answers.json', answersFor(h.home, { channel: 'whatsapp' }))), h.deps)).toBe(0);
    expect(h.fake.mutations).toEqual([]);
    expect((await readConfig(h)).orchestrators.map((o: { id: string }) => o.id)).toEqual(['jarvis', 'bruce']);
  });

  it('takes several orchestrators at once from an answers file with `orchestrators`', async () => {
    const h = await makeHarness({ env: { MIND_TELEGRAM_TOKEN: '1:t' } });
    h.fake.chat.set('whatsapp', ['default']);
    h.fake.owners.set('whatsapp', '15550100123');
    h.fake.owners.set('telegram', '777');
    const answers = { mindHome: h.home, orchestrators: [{ name: 'Banner', role: 'general', channel: 'whatsapp' }, BRUCE] };
    expect(await runSetup(setup(await writeJson(h, 'two.json', answers)), h.deps)).toBe(0);
    expect([...h.fake.agents.keys()].sort()).toEqual(['banner', 'bruce', 'main']);
    expect(h.out.join('\n')).toContain('Orchestrator model through Claude Code (Banner)');
    h.fake.running = true;
    h.out.length = 0;
    expect(await runDoctor({ home: h.home, profile: undefined }, h.deps)).toBe(0);
    expect(h.out.filter((l) => l.startsWith('FAIL'))).toEqual([]);
  });
});

describe('a config written by the single-persona MIND', () => {
  /** Rewrites what setup left on disk into the shape the earlier MIND wrote. */
  async function asLegacy(h: Harness): Promise<void> {
    const c = await readConfig(h);
    const [o] = c.orchestrators;
    const legacy = {
      mindVersion: c.mindVersion,
      answers: { persona: { id: o.id, name: o.name, role: o.role }, mindHome: c.answers.mindHome, channel: o.channel, mcp: c.answers.mcp, model: o.model },
      applied: [...c.applied.filter((s: string) => s !== 'mind-runtime'), ...o.applied],
      restore: { ...c.restore, ...o.restore },
    };
    await writeFile(join(h.home, 'mind.config.json'), JSON.stringify(legacy));
  }

  it('is read as one orchestrator, doctor asks only for what is new, and setup converges without touching the agent', async () => {
    const h = await withJarvis();
    const before = await readConfig(h);
    await asLegacy(h);
    await runOrchestrator({ home: h.home, action: 'list', args: [], answers: undefined, profile: undefined }, h.deps);
    expect(h.out.at(-2)).toContain('jarvis  Jarvis  whatsapp');

    h.fake.running = true;
    h.fake.mutations.length = 0;
    expect(await runDoctor({ home: h.home, profile: undefined }, h.deps)).toBe(0);
    expect(h.fake.mutations).toEqual([]);

    expect(await runSetup(setup(await writeJson(h, 'answers.json', answersFor(h.home, { channel: 'whatsapp' }))), h.deps)).toBe(0);
    expect(h.fake.mutations).toEqual([]);
    const after = await readConfig(h);
    expect(after.answers.persona).toBeUndefined();
    expect(after.orchestrators).toEqual(before.orchestrators);
    // The runtime was still installed, so setup found it satisfied and has nothing to record.
    expect(after.applied).toEqual(before.applied.filter((s: string) => s !== 'mind-runtime'));
    expect(after.restore).toEqual(before.restore);
  });

  it('installs the runtime and repoints the execution extension on the next setup', async () => {
    const h = await withJarvis();
    await asLegacy(h);
    await runUninstallRuntimeOnly(h);
    const old = { mindHome: h.home, mindCli: '/Users/someone/Documents/projects/mind/apps/mind-cli/dist/main.js' };
    await h.fake.setPluginConfig('mind-execution', old);
    h.fake.running = true;
    h.out.length = 0;
    expect(await runDoctor({ home: h.home, profile: undefined }, h.deps)).toBe(1);
    expect(h.out.filter((l) => l.startsWith('FAIL'))).toEqual(['FAIL  MIND runtime in MIND home', 'FAIL  MIND extensions in OpenClaw']);

    expect(await runSetup(setup(await writeJson(h, 'answers.json', answersFor(h.home, { channel: 'whatsapp' }))), h.deps)).toBe(0);
    expect((await h.fake.plugin('mind-execution'))?.config).toEqual({ mindHome: h.home, mindCli: join(h.home, 'runtime', 'main.js') });
    expect(await exists(join(h.home, 'runtime', 'main.js'))).toBe(true);
  });
});

async function runUninstallRuntimeOnly(h: Harness): Promise<void> {
  const { rm } = await import('node:fs/promises');
  await rm(join(h.home, 'runtime'), { recursive: true, force: true });
}

describe('the runtime step', () => {
  it('installs the runtime, repairs a changed or missing file, and reports a build that cannot run', async () => {
    const h = await withJarvis();
    expect(await readFile(join(h.home, 'runtime', 'main.js'), 'utf8')).toContain('fake mind runtime');
    expect(await exists(join(h.home, 'runtime', 'templates', 'roles', 'builder.md'))).toBe(true);

    await writeFile(join(h.home, 'runtime', 'main.js'), 'tampered');
    h.fake.running = true;
    h.out.length = 0;
    expect(await runDoctor({ home: h.home, profile: undefined }, h.deps)).toBe(1);
    expect(h.out.join('\n')).toMatch(/FAIL  MIND runtime in MIND home\s+the runtime is missing or out of date/);
    const file = await writeJson(h, 'answers.json', answersFor(h.home, { channel: 'whatsapp' }));
    expect(await runSetup(setup(file), h.deps)).toBe(0);
    expect(await readFile(join(h.home, 'runtime', 'main.js'), 'utf8')).toContain('fake mind runtime');

    h.deps.buildRuntime = async () => {
      throw new Error('no dist/main.js');
    };
    h.out.length = 0;
    expect(await runDoctor({ home: h.home, profile: undefined }, h.deps)).toBe(1);
    expect(h.out.join('\n')).toMatch(/cannot build the runtime: no dist\/main\.js[\s\S]*pnpm build/);
  });
});

describe('the notice target step', () => {
  it('is blocked, with how to fix it, when the channel has no allowFrom entry, and passes when notifyTarget is given or notify is none', async () => {
    const h = await makeHarness();
    h.fake.chat.set('whatsapp', ['default']);
    const file = await writeJson(h, 'answers.json', answersFor(h.home, { channel: 'whatsapp' }));
    expect(await runSetup(setup(file), h.deps)).toBe(1);
    expect(h.out.join('\n')).toMatch(/Where job notices are delivered[\s\S]*channels\.whatsapp\.allowFrom is empty[\s\S]*notifyTarget/);
    // The rest was still applied.
    expect(h.fake.agents.has('jarvis')).toBe(true);

    expect(await runSetup(setup(await writeJson(h, 'a2.json', answersFor(h.home, { channel: 'whatsapp', notifyTarget: '15550100123' }))), h.deps)).toBe(0);
    expect((await readConfig(h)).answers.notifyTarget).toBe('15550100123');

    const quiet = await makeHarness();
    quiet.fake.chat.set('whatsapp', ['default']);
    expect(await runSetup(setup(await writeJson(quiet, 'a3.json', answersFor(quiet.home, { channel: 'whatsapp', notify: 'none' }))), quiet.deps)).toBe(0);
  });

  it('takes the first allowFrom entry of the orchestrator\'s own channel account without storing it', async () => {
    const h = await withJarvis();
    expect(JSON.stringify(await readConfig(h))).not.toContain('15550100123');
  });
});

describe('the job records its orchestrator', () => {
  it('is set by `mind job new --orchestrator` and shown in the job status', async () => {
    const { runJob } = await import('../src/commands/job.js');
    const h = await makeHarness();
    const repo = await mkdtemp(join(tmpdir(), 'mind-orch-repo-'));
    const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', ...args], { cwd: repo, encoding: 'utf8' });
    git('init', '-q', '-b', 'main');
    await writeFile(join(repo, 'a.txt'), 'a\n');
    git('add', '.');
    git('commit', '-q', '-m', 'init');
    const { createStubRunner, openHarness } = await import('@openclaw-mind/harness');
    const make = (home: string) => openHarness({ home, runners: { stub: createStubRunner(), claude: createStubRunner() } });
    const base = { home: h.home, action: 'new', args: [], repo, title: 'Add a thing', type: undefined, project: undefined, tags: undefined, planFirst: false, runner: 'stub', issue: undefined, base: undefined, olderThan: undefined, apply: false };
    const out: string[] = [];
    expect(await runJob({ ...base, orchestrator: 'jarvis' }, (l) => out.push(l), make)).toBe(0);
    const id = /Created job (\S+)/.exec(out[0] ?? '')?.[1] ?? '';
    expect((await make(h.home).jobs.read(id)).orchestrator).toBe('jarvis');
    out.length = 0;
    await runJob({ ...base, action: 'status', args: [id] }, (l) => out.push(l), make);
    expect(out.join('\n')).toContain('started by jarvis');
  });
});
