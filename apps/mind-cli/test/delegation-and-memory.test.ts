import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { runSetup } from '../src/commands/setup.js';
import { runUninstall } from '../src/commands/uninstall.js';
import { templatesDir } from '../src/paths.js';
import { ADVISOR_MODEL, BOOTSTRAP_MAX_CHARS, HELPER_MODEL, MAX_HELPERS, CHAT_CONTEXT_TOKENS } from '../src/steps/orchestrator-delegation.js';
import { answersFor, makeHarness, type Harness } from './harness.js';

async function setupWith(h: Harness, answers: Record<string, unknown>): Promise<number> {
  await mkdir(join(h.home, '..'), { recursive: true });
  const file = join(h.home, '..', 'answers.json');
  await writeFile(file, JSON.stringify(answers));
  return runSetup({ config: file, profile: undefined, yes: false }, h.deps);
}

/** A harness with WhatsApp linked, so Jarvis gets a chat channel. */
async function onWhatsApp(): Promise<Harness> {
  const h = await makeHarness();
  h.fake.chat.set('whatsapp', ['default']);
  h.fake.owners.set('whatsapp', 'owner-address');
  return h;
}
const jarvisOnWhatsApp = (h: Harness) => answersFor(h.home, { channel: 'whatsapp' });

describe('orchestrator delegation', () => {
  it('lets the orchestrator run helpers on the cheaper model and consult the stronger one, through its Claude Code login', async () => {
    const h = await onWhatsApp();
    expect(await setupWith(h, jarvisOnWhatsApp(h))).toBe(0);

    const models = h.fake.config.get('agents.entries.jarvis.models') as Record<string, unknown>;
    for (const m of ['anthropic/claude-sonnet-5-5', HELPER_MODEL, ADVISOR_MODEL]) expect(models[m]).toEqual({ agentRuntime: { id: 'claude-cli' } });
    expect(h.fake.config.get('agents.entries.jarvis.modelPolicy')).toEqual({ allow: ['anthropic/claude-sonnet-5-5', HELPER_MODEL, ADVISOR_MODEL] });
    expect(h.fake.config.get('agents.entries.jarvis.subagents')).toEqual({ model: HELPER_MODEL });
    expect(h.fake.config.get('agents.defaults.subagents')).toEqual({ maxChildrenPerAgent: MAX_HELPERS, maxConcurrent: MAX_HELPERS });
    expect(h.fake.config.get('session.resetByChannel')).toEqual({ whatsapp: { mode: 'none' } });
    expect(h.fake.config.get('models.providers.anthropic.models')).toEqual([{ id: 'claude-sonnet-5-5', name: 'claude-sonnet-5-5', contextTokens: CHAT_CONTEXT_TOKENS }]);
    expect(h.fake.config.get('agents.entries.jarvis.memory')).toEqual({
      search: { rememberAcrossConversations: true, sources: ['memory', 'sessions'], experimental: { sessionMemory: true }, query: { maxResults: 12 } },
    });
    expect(h.fake.config.get('commands.ownerAllowFrom')).toEqual(['whatsapp:owner-address']);
    expect(h.fake.config.has('agents.entries.main.subagents')).toBe(false);
  });

  it('keeps what the user set, changes nothing on a second run, and puts it all back on uninstall', async () => {
    const h = await onWhatsApp();
    h.fake.config.set('session.resetByChannel', { discord: { mode: 'idle', idleMinutes: 30 } });
    h.fake.config.set('agents.entries.jarvis.subagents', { maxConcurrent: 3 });
    expect(await setupWith(h, jarvisOnWhatsApp(h))).toBe(0);
    expect(h.fake.config.get('session.resetByChannel')).toEqual({ discord: { mode: 'idle', idleMinutes: 30 }, whatsapp: { mode: 'none' } });
    expect(h.fake.config.get('agents.entries.jarvis.subagents')).toMatchObject({ maxConcurrent: 3, model: HELPER_MODEL });

    h.fake.mutations.length = 0;
    expect(await setupWith(h, jarvisOnWhatsApp(h))).toBe(0);
    expect(h.fake.mutations.filter((m) => m.startsWith('setConfig'))).toEqual([]);

    expect(await runUninstall({ home: h.home, profile: undefined, purge: false }, h.deps)).toBe(0);
    expect(h.fake.config.get('session.resetByChannel')).toEqual({ discord: { mode: 'idle', idleMinutes: 30 } });
    expect(h.fake.config.get('agents.entries.jarvis.subagents')).toEqual({ maxConcurrent: 3 });
    expect(h.fake.config.has('models.providers.anthropic.models')).toBe(false);
  });
});

describe('the orchestrator\'s workspace files', () => {
  it('reach its prompt whole: OpenClaw is told the larger limit, and every template stays well under it', async () => {
    const h = await makeHarness();
    expect(await setupWith(h, answersFor(h.home, {}))).toBe(0);
    expect(await h.fake.getConfig('agents.entries.jarvis.bootstrapMaxChars')).toBe(BOOTSTRAP_MAX_CHARS);
    for (const file of ['AGENTS.md', 'SOUL.md', 'IDENTITY.md', 'USER.md', 'MEMORY.md']) {
      const chars = (await readFile(join(templatesDir, file), 'utf8')).length;
      // Headroom for what setup and the user add to the copy in the workspace.
      expect(chars, file).toBeLessThanOrEqual(BOOTSTRAP_MAX_CHARS * 0.8);
    }
  });
});

describe('memory plugins', () => {
  it('turns on active memory for every orchestrator and the memory wiki in bridge mode, and turns them off again on uninstall', async () => {
    const h = await makeHarness({ env: { MIND_TELEGRAM_TOKEN: '1:t' } });
    h.fake.owners.set('telegram', '777');
    const two = { mindHome: h.home, orchestrators: [{ name: 'Jarvis', role: 'chief of staff', channel: 'none' }, { name: 'Bruce', role: 'research', channel: 'telegram' }] };
    expect(await setupWith(h, two)).toBe(0);

    const active = await h.fake.plugin('active-memory');
    expect(active?.enabled).toBe(true);
    expect(active?.config).toMatchObject({ agents: ['jarvis', 'bruce'], mode: 'escalate', model: HELPER_MODEL });
    const wiki = await h.fake.plugin('memory-wiki');
    expect(wiki?.enabled).toBe(true);
    expect(wiki?.config).toMatchObject({ vaultMode: 'bridge', bridge: { enabled: true } });

    expect(await runUninstall({ home: h.home, profile: undefined, purge: false }, h.deps)).toBe(0);
    expect((await h.fake.plugin('active-memory'))?.enabled).toBe(false);
    expect((await h.fake.plugin('active-memory'))?.config).toBeUndefined();
    expect((await h.fake.plugin('memory-wiki'))?.enabled).toBe(false);
  });

  it('enables the memory wiki in config even when OpenClaw already reports it on because active memory pulls it in', async () => {
    const h = await makeHarness();
    h.fake.pulledIn.add('memory-wiki');
    expect(await setupWith(h, answersFor(h.home, {}))).toBe(0);
    // Without `enabled: true`, `openclaw plugins doctor` warns that the wiki is configured but disabled.
    expect(await h.fake.getConfig('plugins.entries.memory-wiki.enabled')).toBe(true);
  });
});

describe('acknowledging a message', () => {
  it('has OpenClaw react to direct messages as they arrive, and puts back what was there on uninstall', async () => {
    const h = await makeHarness();
    // OpenClaw answers with its default for a scope nobody set.
    h.fake.config.set('messages.ackReactionScope', 'group-mentions');
    expect(await setupWith(h, answersFor(h.home, {}))).toBe(0);
    expect(h.fake.config.get('messages.ackReaction')).toBe('👀');
    expect(h.fake.config.get('messages.ackReactionScope')).toBe('direct');
    expect(h.fake.config.get('messages.statusReactions.enabled')).toBe(true);
    expect(await runUninstall({ home: h.home, profile: undefined, purge: false }, h.deps)).toBe(0);
    expect(h.fake.config.get('messages.ackReaction')).toBeUndefined();
  });

  it('keeps an emoji and a scope the user chose', async () => {
    const h = await makeHarness();
    h.fake.config.set('messages.ackReaction', '👍');
    h.fake.config.set('messages.ackReactionScope', 'all');
    expect(await setupWith(h, answersFor(h.home, {}))).toBe(0);
    expect(h.fake.config.get('messages.ackReaction')).toBe('👍');
    expect(h.fake.config.get('messages.ackReactionScope')).toBe('all');
  });
});

describe('web search', () => {
  it('moves a keyed provider to the free Parallel search, changes nothing on a second run, and puts the provider back on uninstall', async () => {
    const h = await makeHarness();
    h.fake.config.set('tools.web.search', { enabled: true, provider: 'gemini' });
    expect(await setupWith(h, answersFor(h.home, {}))).toBe(0);
    expect(h.fake.config.get('tools.web.search')).toEqual({ enabled: true, provider: 'parallel-free' });
    expect(await h.fake.plugin('parallel')).not.toBeNull();

    h.fake.mutations.length = 0;
    expect(await setupWith(h, answersFor(h.home, {}))).toBe(0);
    expect(h.fake.mutations.filter((m) => m.includes('parallel') || m.includes('web.search'))).toEqual([]);

    expect(await runUninstall({ home: h.home, profile: undefined, purge: false }, h.deps)).toBe(0);
    expect(h.fake.config.get('tools.web.search')).toEqual({ enabled: true, provider: 'gemini' });
    expect(await h.fake.plugin('parallel')).toBeNull();
  });
});

describe('morning brief and check-ins', () => {
  const ids = ['jarvis-evening-check-in', 'jarvis-midday-check-in', 'jarvis-morning-brief'];
  const schedules = async (h: Harness): Promise<Array<{ id: string; cadence: string; enabled: boolean; action: { kind: string; agentId?: string } }>> =>
    JSON.parse(await readFile(join(h.home, 'state', 'schedules.json'), 'utf8').catch(() => '[]'));

  it('schedules a daily brief and two weekday check-ins as turns of the orchestrator, once', async () => {
    const h = await onWhatsApp();
    expect(await setupWith(h, jarvisOnWhatsApp(h))).toBe(0);
    const list = await schedules(h);
    expect(list.map((s) => s.id).sort()).toEqual(ids);
    expect(list.find((s) => s.id === 'jarvis-morning-brief')).toMatchObject({ cadence: 'daily 08:30', enabled: true, action: { kind: 'agent', agentId: 'jarvis' } });
    expect(list.find((s) => s.id === 'jarvis-midday-check-in')?.cadence).toBe('weekdays 13:00');

    expect(await setupWith(h, jarvisOnWhatsApp(h))).toBe(0);
    expect((await schedules(h)).length).toBe(3);
  });

  it('leaves a routine the user removed removed, and takes the rest away on uninstall', async () => {
    const h = await onWhatsApp();
    expect(await setupWith(h, jarvisOnWhatsApp(h))).toBe(0);
    const file = join(h.home, 'state', 'schedules.json');
    await writeFile(file, JSON.stringify((await schedules(h)).filter((s) => s.id !== 'jarvis-midday-check-in')));

    expect(await setupWith(h, jarvisOnWhatsApp(h))).toBe(0);
    expect((await schedules(h)).map((s) => s.id).sort()).toEqual(['jarvis-evening-check-in', 'jarvis-morning-brief']);

    expect(await runUninstall({ home: h.home, profile: undefined, purge: false }, h.deps)).toBe(0);
    expect(await schedules(h)).toEqual([]);
  });

  it('gives an orchestrator with no chat channel no routines', async () => {
    const h = await makeHarness();
    expect(await setupWith(h, answersFor(h.home, {}))).toBe(0);
    expect(await schedules(h)).toEqual([]);
  });
});

describe('webhook triggers', () => {
  it('turns hooks on for the orchestrators with a token kept only in OpenClaw, and turns them off on uninstall', async () => {
    const h = await makeHarness();
    expect(await setupWith(h, answersFor(h.home, {}))).toBe(0);
    const token = h.fake.config.get('hooks.token') as string;
    expect(token.length).toBeGreaterThanOrEqual(32);
    expect(h.fake.config.get('hooks.enabled')).toBe(true);
    expect(h.fake.config.get('hooks.allowedAgentIds')).toEqual(['jarvis']);
    expect(h.fake.config.get('hooks.allowRequestSessionKey')).toBe(false);
    expect(await readFile(join(h.home, 'mind.config.json'), 'utf8')).not.toContain(token);

    expect(await setupWith(h, answersFor(h.home, {}))).toBe(0);
    expect(h.fake.config.get('hooks.token')).toBe(token);

    expect(await runUninstall({ home: h.home, profile: undefined, purge: false }, h.deps)).toBe(0);
    expect(h.fake.config.get('hooks.enabled')).toBe(false);
    expect(h.fake.config.has('hooks.token')).toBe(false);
  });

  it('keeps hooks the user already had on, adding only the orchestrators', async () => {
    const h = await makeHarness();
    h.fake.config.set('hooks.enabled', true);
    h.fake.config.set('hooks.token', 'u'.repeat(40));
    h.fake.config.set('hooks.allowedAgentIds', ['main']);
    expect(await setupWith(h, answersFor(h.home, {}))).toBe(0);
    expect(h.fake.config.get('hooks.token')).toBe('u'.repeat(40));
    expect(h.fake.config.get('hooks.allowedAgentIds')).toEqual(['main', 'jarvis']);

    expect(await runUninstall({ home: h.home, profile: undefined, purge: false }, h.deps)).toBe(0);
    expect(h.fake.config.get('hooks.enabled')).toBe(true);
  });
});

describe.runIf(process.platform === 'darwin')('voice replies', () => {
  it('answers voice notes with a voice spoken by macOS, and puts the speech settings back on uninstall', async () => {
    const h = await makeHarness();
    expect(await setupWith(h, answersFor(h.home, {}))).toBe(0);
    expect(h.fake.config.get('tts')).toMatchObject({ auto: 'inbound', provider: 'tts-local-cli' });
    expect(h.fake.config.get('tts.providers.tts-local-cli')).toMatchObject({ command: 'say', outputFormat: 'wav' });

    expect(await runUninstall({ home: h.home, profile: undefined, purge: false }, h.deps)).toBe(0);
    expect(h.fake.config.has('tts')).toBe(false);
    expect(h.fake.config.has('tts.providers.tts-local-cli')).toBe(false);
  });

  it('speaks with the most natural voice the Mac has installed', async () => {
    const h = await makeHarness();
    const bin = join(h.home, '..', 'voices-bin');
    await mkdir(bin, { recursive: true });
    const list = ['Albert              en_US    # Hello! My name is Albert.', 'Aman (English (India)) en_IN    # Hello there.'].join('\\n');
    await writeFile(join(bin, 'say'), `#!/bin/sh\nprintf '${list}\\n'\n`, { mode: 0o755 });
    const path = process.env.PATH;
    process.env.PATH = `${bin}:${path ?? ''}`;
    try {
      expect(await setupWith(h, answersFor(h.home, {}))).toBe(0);
    } finally {
      process.env.PATH = path;
    }
    const { args } = h.fake.config.get('tts.providers.tts-local-cli') as { args: string[] };
    expect(args.slice(0, 2)).toEqual(['-v', 'Aman (English (India))']);
  });

  it('replaces an older say command whole, so the voice comes before the text it speaks', async () => {
    const h = await makeHarness();
    const old = { command: 'say', args: ['-o', '{{OutputPath}}', '{{Text}}'], outputFormat: 'wav' };
    h.fake.config.set('tts.providers.tts-local-cli', old);
    expect(await setupWith(h, answersFor(h.home, {}))).toBe(0);
    const { args } = h.fake.config.get('tts.providers.tts-local-cli') as { args: string[] };
    expect(args.at(-1)).toBe('{{Text}}');
    expect(args.filter((a) => a === '{{Text}}')).toHaveLength(1);

    expect(await runUninstall({ home: h.home, profile: undefined, purge: false }, h.deps)).toBe(0);
    expect(h.fake.config.get('tts.providers.tts-local-cli')).toEqual(old);
  });

  it('transcribes voice notes with whisper.cpp on this Mac once whisper-cli and the model are there', async () => {
    const h = await makeHarness();
    const bin = join(h.home, '..', 'bin');
    await mkdir(bin, { recursive: true });
    await writeFile(join(bin, 'whisper-cli'), '#!/bin/sh\n', { mode: 0o755 });
    await mkdir(join(h.home, 'models', 'whisper'), { recursive: true });
    await writeFile(join(h.home, 'models', 'whisper', 'ggml-base.bin'), 'model');
    const path = process.env.PATH;
    process.env.PATH = `${bin}:${path ?? ''}`;
    try {
      expect(await setupWith(h, answersFor(h.home, {}))).toBe(0);
      const media = h.fake.config.get('tools.media') as { models: Array<Record<string, unknown>>; audio: { enabled: boolean } };
      expect(media.audio.enabled).toBe(true);
      expect(media.models[0]?.command).toBe(join(bin, 'whisper-cli'));
      expect(media.models[0]?.args).toContain(join(h.home, 'models', 'whisper', 'ggml-base.bin'));

      // OpenClaw saves the entry with its keys in its own order; the next setup must still find it in place.
      const reordered = media.models.map((m) => Object.fromEntries(Object.entries(m).reverse()));
      h.fake.config.set('tools.media', { ...media, models: reordered });
      expect(await setupWith(h, answersFor(h.home, {}))).toBe(0);
      expect((h.fake.config.get('tools.media') as { models: unknown[] }).models).toHaveLength(1);
    } finally {
      process.env.PATH = path;
    }
  });

  it('leaves transcription to OpenClaw while whisper.cpp is not installed', async () => {
    const h = await makeHarness();
    expect(await setupWith(h, answersFor(h.home, {}))).toBe(0);
    expect(h.fake.config.has('tools.media')).toBe(false);
  });
});
