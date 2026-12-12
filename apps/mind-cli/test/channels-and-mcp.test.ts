import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { runDoctor } from '../src/commands/doctor.js';
import { runSetup } from '../src/commands/setup.js';
import { runUninstall } from '../src/commands/uninstall.js';
import { MIND_EXTENSIONS } from '../src/extensions.js';
import { answersFor, makeHarness, type Harness } from './harness.js';

async function writeAnswers(home: string, extra: Record<string, unknown>): Promise<string> {
  await mkdir(join(home, '..'), { recursive: true });
  const file = join(home, '..', 'answers.json');
  await writeFile(file, JSON.stringify(answersFor(home, extra)));
  return file;
}
const setup = (config: string) => ({ config, profile: undefined, yes: false });
const uninstall = (h: Harness) => runUninstall({ home: h.home, profile: undefined, purge: false }, h.deps);
const readConfig = async (h: Harness) => JSON.parse(await readFile(join(h.home, 'mind.config.json'), 'utf8'));

describe('whatsapp channel', () => {
  async function linkedWithNova(): Promise<Harness> {
    const h = await makeHarness();
    h.fake.chat.set('whatsapp', ['default']);
    h.fake.owners.set('whatsapp', 'owner-address');
    h.fake.bound.push({ agentId: 'main', channel: 'whatsapp', accountId: 'default' });
    return h;
  }

  it('takes the WhatsApp route from the agent that had it and gives it back on uninstall', async () => {
    const h = await linkedWithNova();
    expect(await runSetup(setup(await writeAnswers(h.home, { channel: 'whatsapp' })), h.deps)).toBe(0);
    expect(h.fake.bound).toEqual([{ agentId: 'jarvis', channel: 'whatsapp', accountId: 'default' }]);
    const config = await readConfig(h);
    expect(config.orchestrators[0].restore).toEqual({ 'whatsapp-channel': 'main', 'persona-tools': expect.any(String), 'orchestrator-delegation': expect.any(String), 'orchestrator-routines': expect.any(String) });
    expect(config.restore).toMatchObject({ 'mind-extensions': JSON.stringify(MIND_EXTENSIONS.map((e) => e.name).sort()) });

    h.fake.mutations.length = 0;
    expect(await runSetup(setup(await writeAnswers(h.home, { channel: 'whatsapp' })), h.deps)).toBe(0);
    expect(h.fake.mutations).toEqual([]);

    expect(await uninstall(h)).toBe(0);
    expect(h.fake.bound).toEqual([{ agentId: 'main', channel: 'whatsapp', accountId: 'default' }]);
    const after = await readConfig(h);
    expect(after.restore).toEqual({});
    expect(after.orchestrators[0].restore).toEqual({});
  });

  it('removes a wildcard route held by another agent', async () => {
    const h = await makeHarness();
    h.fake.chat.set('whatsapp', ['default']);
    h.fake.owners.set('whatsapp', 'owner-address');
    h.fake.bound.push({ agentId: 'main', channel: 'whatsapp', accountId: '*' });
    expect(await runSetup(setup(await writeAnswers(h.home, { channel: 'whatsapp' })), h.deps)).toBe(0);
    expect(h.fake.bound).toEqual([{ agentId: 'jarvis', channel: 'whatsapp', accountId: 'default' }]);
  });

  it('is blocked with the link command when WhatsApp is not linked', async () => {
    const h = await makeHarness();
    expect(await runSetup(setup(await writeAnswers(h.home, { channel: 'whatsapp' })), h.deps)).toBe(1);
    expect(h.out.join('\n')).toContain('channels login --channel whatsapp');
    expect(h.fake.agents.has('jarvis')).toBe(true);
  });
});

describe('microsoft teams channel', () => {
  it('routes the Teams app to the orchestrator, sends notices to the owner and gives the route back on uninstall', async () => {
    const h = await makeHarness();
    h.fake.chat.set('msteams', ['default']);
    h.fake.owners.set('msteams', 'owner-object-id');
    h.fake.bound.push({ agentId: 'main', channel: 'msteams', accountId: '*' });
    expect(await runSetup(setup(await writeAnswers(h.home, { channel: 'msteams' })), h.deps)).toBe(0);
    expect(h.fake.bound).toEqual([{ agentId: 'jarvis', channel: 'msteams', accountId: 'default' }]);
    const config = await readConfig(h);
    expect(config.orchestrators[0].restore).toMatchObject({ 'msteams-channel': 'main' });
    expect(config.notify ?? 'orchestrator').toBe('orchestrator');

    expect(await uninstall(h)).toBe(0);
    expect(h.fake.bound).toEqual([{ agentId: 'main', channel: 'msteams', accountId: 'default' }]);
  });

  it('installs the Teams plugin, then asks for the Teams app settings it cannot supply', async () => {
    const h = await makeHarness();
    expect(await runSetup(setup(await writeAnswers(h.home, { channel: 'msteams' })), h.deps)).toBe(1);
    expect(h.fake.mutations).toContain('installPackage @openclaw/msteams');
    expect(await h.fake.plugin('msteams')).not.toBeNull();
    const out = h.out.join('\n');
    expect(out).toContain('Microsoft Teams is not linked in OpenClaw');
    expect(out).toContain('channels.msteams');

    h.fake.mutations.length = 0;
    await runSetup(setup(await writeAnswers(h.home, { channel: 'msteams' })), h.deps);
    expect(h.fake.mutations).not.toContain('installPackage @openclaw/msteams');
  });

  it('is blocked until it knows which Teams user gets the notices', async () => {
    const h = await makeHarness();
    h.fake.chat.set('msteams', ['default']);
    expect(await runSetup(setup(await writeAnswers(h.home, { channel: 'msteams' })), h.deps)).toBe(1);
    expect(h.out.join('\n')).toContain('channels.msteams.allowFrom is empty');
  });
});

describe('mcp servers from claude code', () => {
  async function withClaudeConfig(): Promise<Harness> {
    const h = await makeHarness();
    await mkdir(join(h.home, '..'), { recursive: true });
    await writeFile(
      h.deps.claudeConfigFile,
      JSON.stringify({
        mcpServers: {
          obsidian: { type: 'stdio', command: 'npx', args: ['-y', 'obsidian-mcp', '/vault'], env: {} },
          'mac-control': { type: 'stdio', command: 'node', args: ['/mc.js'] },
          'computer-use': { type: 'stdio', command: 'npx', args: ['-y', 'mac-use-mcp'] },
          context7: { type: 'http', url: 'https://mcp.context7.com/mcp', headers: { CONTEXT7_API_KEY: 'ctx-SECRET' } },
          oci: { command: 'node', args: ['/oci.js'], env: { OCI_PROFILE: 'oci-SECRET' } },
        },
        projects: {
          '/work': { mcpServers: { 'mcp-azure': { type: 'stdio', command: 'npx', args: ['-y', '@x/mcp-azure'] }, obsidian: { command: 'other' } } },
        },
      }),
    );
    return h;
  }

  it('imports the servers, applies the safety policy, hides them from other agents, and keeps secrets out of MIND files', async () => {
    const h = await withClaudeConfig();
    h.fake.deny.set('main', ['web__*']);
    expect(await runSetup(setup(await writeAnswers(h.home, { mcp: 'claude-code' })), h.deps)).toBe(0);

    expect(Object.keys(h.fake.mcp).sort()).toEqual(['context7', 'mac-control', 'mcp-azure', 'obsidian', 'oci']);
    expect(h.fake.mcp['obsidian']).toEqual({ command: 'npx', args: ['-y', 'obsidian-mcp', '/vault'] });
    expect(h.fake.mcp['context7']).toEqual({ url: 'https://mcp.context7.com/mcp', transport: 'streamable-http', headers: { CONTEXT7_API_KEY: 'ctx-SECRET' } });
    expect(h.fake.mcp['mac-control']?.['toolFilter']).toEqual({ exclude: expect.arrayContaining(['run_command', 'delete_path', 'type_text']) });
    expect(h.fake.deny.get('main')).toEqual(['web__*', 'context7__*', 'mac-control__*', 'mcp-azure__*', 'obsidian__*', 'oci__*']);
    expect(h.fake.deny.has('jarvis')).toBe(false);

    const saved = await readFile(join(h.home, 'mind.config.json'), 'utf8');
    expect(saved).not.toContain('SECRET');
    expect(h.out.join('\n')).not.toContain('SECRET');

    h.fake.mutations.length = 0;
    h.fake.running = true;
    expect(await runDoctor({ home: h.home, profile: undefined }, h.deps)).toBe(0);
    expect(await runSetup(setup(await writeAnswers(h.home, { mcp: 'claude-code' })), h.deps)).toBe(0);
    expect(h.fake.mutations).toEqual([]);

    expect(await uninstall(h)).toBe(0);
    expect(h.fake.mcp).toEqual({});
    expect(h.fake.deny.get('main')).toEqual(['web__*']);
    expect((await readConfig(h)).restore).toEqual({});
  });

  it('never overwrites a server of the same name the user already has in OpenClaw', async () => {
    const h = await withClaudeConfig();
    h.fake.mcp['obsidian'] = { command: 'my-own-obsidian' };
    expect(await runSetup(setup(await writeAnswers(h.home, { mcp: 'claude-code' })), h.deps)).toBe(0);
    expect(h.fake.mcp['obsidian']).toEqual({ command: 'my-own-obsidian' });
    expect(await uninstall(h)).toBe(0);
    expect(h.fake.mcp).toEqual({ obsidian: { command: 'my-own-obsidian' } });
  });

  it('removes a server it imported once Claude Code no longer has it, and leaves the user\'s own alone', async () => {
    const h = await withClaudeConfig();
    expect(await runSetup(setup(await writeAnswers(h.home, { mcp: 'claude-code' })), h.deps)).toBe(0);
    h.fake.mcp['mine'] = { command: 'my-own' };
    const claude = JSON.parse(await readFile(h.deps.claudeConfigFile, 'utf8'));
    delete claude.mcpServers.oci;
    await writeFile(h.deps.claudeConfigFile, JSON.stringify(claude));

    expect(await runSetup(setup(await writeAnswers(h.home, { mcp: 'claude-code' })), h.deps)).toBe(0);
    expect(Object.keys(h.fake.mcp).sort()).toEqual(['context7', 'mac-control', 'mcp-azure', 'mine', 'obsidian']);
    expect(JSON.parse((await readConfig(h)).restore['mcp-servers'])).not.toContain('oci');
  });

  it('imports only the servers chosen at setup', async () => {
    const h = await withClaudeConfig();
    expect(await runSetup(setup(await writeAnswers(h.home, { mcp: 'claude-code', mcpOnly: ['obsidian', 'context7'] })), h.deps)).toBe(0);
    expect(Object.keys(h.fake.mcp).sort()).toEqual(['context7', 'obsidian']);
    expect(h.fake.deny.get('main')).toEqual(['context7__*', 'obsidian__*']);
  });

  it('notices a new agent that can see the servers', async () => {
    const h = await withClaudeConfig();
    expect(await runSetup(setup(await writeAnswers(h.home, { mcp: 'claude-code' })), h.deps)).toBe(0);
    h.fake.agents.set('newcomer', { id: 'newcomer', name: undefined, workspace: '/fake/newcomer' });
    h.fake.running = true;
    expect(await runDoctor({ home: h.home, profile: undefined }, h.deps)).toBe(1);
    expect(h.out.join('\n')).toContain('also visible to newcomer');
  });
});

describe('persona tools', () => {
  it('allows the persona exactly the MIND tools, keeps what was there, and removes only its own on uninstall', async () => {
    const h = await makeHarness();
    h.fake.allowTools.set('jarvis', { alsoAllow: ['tts'] });
    expect(await runSetup(setup(await writeAnswers(h.home, {})), h.deps)).toBe(0);
    const granted = h.fake.allowTools.get('jarvis')?.alsoAllow ?? [];
    expect(granted).toContain('tts');
    expect(granted).toEqual(expect.arrayContaining(['mind_status', 'mind_job_new', 'mind_learn', 'mind_residents']));
    expect(h.fake.allowTools.has('main')).toBe(false);

    h.fake.mutations.length = 0;
    expect(await runSetup(setup(await writeAnswers(h.home, {})), h.deps)).toBe(0);
    expect(h.fake.mutations).toEqual([]);
  });

  it('adds to allow instead when the persona already has an allow list', async () => {
    const h = await makeHarness();
    h.fake.allowTools.set('jarvis', { allow: ['read'] });
    expect(await runSetup(setup(await writeAnswers(h.home, {})), h.deps)).toBe(0);
    expect(h.fake.allowTools.get('jarvis')?.alsoAllow).toBeUndefined();
    expect(h.fake.allowTools.get('jarvis')?.allow).toEqual(expect.arrayContaining(['read', 'mind_job_new']));
  });
});
