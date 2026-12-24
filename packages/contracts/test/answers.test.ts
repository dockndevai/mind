import { describe, expect, it } from 'vitest';
import { answersOf, eventKey, mindConfigSchema, notifyMode, parseOrchestratorAnswers, parseSetupAnswers, toPersonaId, type UserEvent } from '../src/index.js';

const valid = { persona: { name: 'Jarvis', role: 'chief of staff' }, mindHome: '/tmp/mind-home', channel: 'none' };

describe('parseSetupAnswers', () => {
  it('derives the persona id from the name', () => {
    const r = parseSetupAnswers(valid);
    expect(r.ok && r.value.orchestrators[0]?.id).toBe('jarvis');
  });

  it('keeps an explicit valid id and the optional profile', () => {
    const r = parseSetupAnswers({ ...valid, persona: { ...valid.persona, id: 'jv' }, profile: 'mindtest' });
    expect(r.ok && [r.value.orchestrators[0]?.id, r.value.profile]).toEqual(['jv', 'mindtest']);
  });

  it.each([
    ['relative mindHome', { ...valid, mindHome: 'mind-home' }, /mindHome: must be an absolute path/],
    ['unknown channel', { ...valid, channel: 'carrier-pigeon' }, /channel/],
    ['unknown mcp source', { ...valid, mcp: 'everything' }, /mcp/],
    ['empty name', { ...valid, persona: { name: ' ', role: 'x' } }, /orchestrators\.0\.name/],
    ['name with no slug', { ...valid, persona: { name: '!!!', role: 'x' } }, /orchestrators\.0\.id/],
    ['reserved id', { ...valid, persona: { name: 'Main', role: 'x' } }, /reserved/],
    ['unknown key', { ...valid, extra: 1 }, /extra/],
    ['bad profile', { ...valid, profile: '../x' }, /profile/],
  ])('rejects %s', (_label, input, message) => {
    const r = parseSetupAnswers(input);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.join('\n')).toMatch(message);
  });

  it.each([
    [{ ...valid, telegramToken: '123:abc' }, 'telegramToken'],
    [{ ...valid, persona: { ...valid.persona, apiKey: 'x' } }, 'persona.apiKey'],
  ])('refuses secrets anywhere in the answers and names the key', (input, key) => {
    const r = parseSetupAnswers(input);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.errors[0]).toContain(key);
      expect(r.errors[0]).toContain('MIND_TELEGRAM_TOKEN');
      expect(r.errors[0]).not.toContain('123:abc');
    }
  });
});

describe('toPersonaId', () => {
  it.each([
    ['Banner', 'banner'],
    ['Dr. Strange 2', 'dr-strange-2'],
    ['Jörg Müller', 'jorg-muller'],
  ])('%s -> %s', (name, id) => expect(toPersonaId(name)).toBe(id));
});

describe('orchestrators in the answers', () => {
  it('takes the earlier single persona as a one-orchestrator list, with its channel and model', () => {
    const r = parseSetupAnswers({ ...valid, channel: 'whatsapp', model: 'anthropic/claude-opus-4-1' });
    expect(r.ok && r.value.orchestrators).toEqual([
      { id: 'jarvis', name: 'Jarvis', role: 'chief of staff', channel: 'whatsapp', model: 'anthropic/claude-opus-4-1' },
    ]);
  });

  it('takes several orchestrators, each with its own channel, and refuses a repeated id', () => {
    const two = {
      mindHome: '/tmp/mind-home',
      orchestrators: [
        { name: 'Banner', role: 'general work', channel: 'whatsapp' },
        { name: 'Bruce', role: 'issue triage', channel: 'telegram', id: 'bruce' },
      ],
    };
    const r = parseSetupAnswers(two);
    expect(r.ok && r.value.orchestrators.map((o) => [o.id, o.channel])).toEqual([['banner', 'whatsapp'], ['bruce', 'telegram']]);
    const twice = parseSetupAnswers({ ...two, orchestrators: [two.orchestrators[0], { ...two.orchestrators[0] }] });
    expect(twice.ok).toBe(false);
    if (!twice.ok) expect(twice.errors.join('\n')).toMatch(/"banner" is used twice/);
  });

  it('needs at least one orchestrator', () => {
    const r = parseSetupAnswers({ mindHome: '/tmp/mind-home', orchestrators: [] });
    expect(r.ok).toBe(false);
  });

  it('parses one orchestrator for `mind orchestrator add`, and refuses secrets there too', () => {
    const ok = parseOrchestratorAnswers({ name: 'Bruce', role: 'issue triage', channel: 'telegram' });
    expect(ok.ok && [ok.value.id, ok.value.model]).toEqual(['bruce', 'anthropic/claude-sonnet-5-5']);
    expect(parseOrchestratorAnswers({ name: 'Bruce', role: 'x' }).ok).toBe(false);
    const secret = parseOrchestratorAnswers({ name: 'Bruce', role: 'x', channel: 'telegram', botToken: '1:a' });
    expect(secret.ok).toBe(false);
  });
});

describe('mindConfigSchema', () => {
  const home = { mindHome: '/tmp/mind-home', mcp: 'none' };
  const banner = { id: 'banner', name: 'Banner', role: 'general work', channel: 'whatsapp', model: 'anthropic/claude-sonnet-5-5' };

  it('round-trips a config with several orchestrators and their own records', () => {
    const config = {
      mindVersion: '0.1.0',
      answers: home,
      orchestrators: [
        { ...banner, applied: ['openclaw-agent'], restore: { 'whatsapp-channel': 'main' } },
        { id: 'bruce', name: 'Bruce', role: 'triage', channel: 'telegram', model: 'anthropic/claude-sonnet-5-5', applied: [], restore: {} },
      ],
      applied: ['mind-home'],
      restore: {},
    };
    expect(mindConfigSchema.parse(JSON.parse(JSON.stringify(config)))).toEqual(config);
  });

  it('reads a config from when setup installed OpenHands', () => {
    const config = mindConfigSchema.parse({ mindVersion: '0.1.0', answers: { ...home, openhands: true }, orchestrators: [{ ...banner, applied: [], restore: {} }], applied: ['mind-home', 'openhands'], restore: {} });
    expect(config.answers).toEqual(home);
    expect(config.applied).toEqual(['mind-home']);
  });

  it('reads the config the single-persona MIND wrote as one orchestrator that owns its own steps and records', () => {
    const legacy = {
      mindVersion: '0.1.0',
      answers: { persona: { id: 'banner', name: 'Banner', role: 'general work' }, mindHome: '/tmp/mind-home', channel: 'whatsapp', mcp: 'claude-code', model: 'anthropic/claude-sonnet-5-5', notify: 'chat' },
      applied: ['mind-home', 'persona-workspace', 'openclaw-agent', 'mind-extensions', 'persona-tools', 'whatsapp-channel', 'mcp-servers', 'mind-config'],
      restore: { 'whatsapp-channel': 'main', 'persona-tools': '["mind_approval_answer"]', 'mind-extensions': '["mind-core"]', 'mcp-servers': '["context7"]', 'mcp-servers:deny:main': '[]' },
    };
    const config = mindConfigSchema.parse(legacy);
    expect(config.answers).toEqual({ mindHome: '/tmp/mind-home', mcp: 'claude-code', notify: 'orchestrator' });
    expect(config.orchestrators).toEqual([
      {
        ...banner,
        applied: ['persona-workspace', 'openclaw-agent', 'persona-tools', 'whatsapp-channel'],
        restore: { 'whatsapp-channel': 'main', 'persona-tools': '["mind_approval_answer"]' },
      },
    ]);
    expect(config.applied).toEqual(['mind-home', 'mind-extensions', 'mcp-servers', 'mind-config']);
    expect(config.restore).toEqual({ 'mind-extensions': '["mind-core"]', 'mcp-servers': '["context7"]', 'mcp-servers:deny:main': '[]' });
    expect(answersOf(config).orchestrators.map((o) => o.id)).toEqual(['banner']);
  });
});

describe('the notify answer', () => {
  const on = (channel: string) => ({ orchestrators: [{ channel }] });
  it('defaults to the orchestrator on WhatsApp and Telegram and to none otherwise', () => {
    expect(notifyMode(on('whatsapp'))).toBe('orchestrator');
    expect(notifyMode(on('telegram'))).toBe('orchestrator');
    expect(notifyMode(on('none'))).toBe('none');
    expect(notifyMode({ orchestrators: [{ channel: 'none' }, { channel: 'telegram' }] })).toBe('orchestrator');
  });
  it("is the user's choice when they made one", () => {
    expect(notifyMode({ ...on('whatsapp'), notify: 'none' })).toBe('none');
    expect(notifyMode({ ...on('none'), notify: 'direct' })).toBe('direct');
  });
  it('is accepted in the answers, reads the earlier "chat" as orchestrator, and refuses anything else', () => {
    const ok = parseSetupAnswers({ ...valid, channel: 'whatsapp', notify: 'none' });
    expect(ok.ok && ok.value.notify).toBe('none');
    const chat = parseSetupAnswers({ ...valid, channel: 'whatsapp', notify: 'chat' });
    expect(chat.ok && chat.value.notify).toBe('orchestrator');
    expect(parseSetupAnswers({ ...valid, notify: 'sms' }).ok).toBe(false);
    const unset = parseSetupAnswers({ ...valid, channel: 'whatsapp' });
    expect(unset.ok && unset.value.notify).toBeUndefined();
  });
  it('takes an explicit target', () => {
    const r = parseSetupAnswers({ ...valid, channel: 'whatsapp', notifyTarget: 'owner-address' });
    expect(r.ok && r.value.notifyTarget).toBe('owner-address');
  });
});

describe('event keys', () => {
  const base = { job: 'j1', title: 'T', at: '2026-12-02T10:00:00.000Z' };
  it('identify one occurrence: the same event twice is one key, a later one is another', () => {
    const parked: UserEvent = { type: 'parked', kind: 'agent_failed', from: 'build', reason: 'x', missing: [], ...base };
    expect(eventKey(parked)).toBe(eventKey({ ...parked }));
    expect(eventKey(parked)).not.toBe(eventKey({ ...parked, at: '2026-12-02T11:00:00.000Z' }));
    expect(eventKey({ type: 'done', outcome: 'x', branch: 'b', costUsd: 1, ...base })).toBe('done:j1');
  });
});
