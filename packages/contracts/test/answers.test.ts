import { describe, expect, it } from 'vitest';
import { eventKey, mindConfigSchema, notifyMode, parseSetupAnswers, toPersonaId, type UserEvent } from '../src/index.js';

const valid = { persona: { name: 'Jarvis', role: 'chief of staff' }, mindHome: '/tmp/mind-home', channel: 'none' };

describe('parseSetupAnswers', () => {
  it('derives the persona id from the name', () => {
    const r = parseSetupAnswers(valid);
    expect(r.ok && r.value.persona.id).toBe('jarvis');
  });

  it('keeps an explicit valid id and the optional profile', () => {
    const r = parseSetupAnswers({ ...valid, persona: { ...valid.persona, id: 'jv' }, profile: 'mindtest' });
    expect(r.ok && [r.value.persona.id, r.value.profile]).toEqual(['jv', 'mindtest']);
  });

  it.each([
    ['relative mindHome', { ...valid, mindHome: 'mind-home' }, /mindHome: must be an absolute path/],
    ['unknown channel', { ...valid, channel: 'carrier-pigeon' }, /channel/],
    ['unknown mcp source', { ...valid, mcp: 'everything' }, /mcp/],
    ['empty name', { ...valid, persona: { name: ' ', role: 'x' } }, /persona\.name/],
    ['name with no slug', { ...valid, persona: { name: '!!!', role: 'x' } }, /persona\.id/],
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

describe('mindConfigSchema', () => {
  it('round-trips a parsed answer set', () => {
    const a = parseSetupAnswers(valid);
    if (!a.ok) throw new Error('setup');
    const config = { mindVersion: '0.1.0', answers: a.value, applied: ['mind-home'], restore: { 'whatsapp-channel': 'main' } };
    expect(mindConfigSchema.parse(JSON.parse(JSON.stringify(config)))).toEqual(config);
  });
});

describe('the notify answer', () => {
  it('defaults to chat on WhatsApp and Telegram and to none otherwise', () => {
    expect(notifyMode({ channel: 'whatsapp' })).toBe('chat');
    expect(notifyMode({ channel: 'telegram' })).toBe('chat');
    expect(notifyMode({ channel: 'none' })).toBe('none');
  });
  it('is the user\'s choice when they made one', () => {
    expect(notifyMode({ channel: 'whatsapp', notify: 'none' })).toBe('none');
    expect(notifyMode({ channel: 'none', notify: 'chat' })).toBe('chat');
  });
  it('is accepted in the answers, and refuses anything else', () => {
    const ok = parseSetupAnswers({ ...valid, channel: 'whatsapp', notify: 'none' });
    expect(ok.ok && ok.value.notify).toBe('none');
    expect(parseSetupAnswers({ ...valid, notify: 'sms' }).ok).toBe(false);
    const unset = parseSetupAnswers({ ...valid, channel: 'whatsapp' });
    expect(unset.ok && unset.value.notify).toBeUndefined();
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
