import { describe, expect, it } from 'vitest';
import { mindConfigSchema, STEP_IDS } from '@openclaw-mind/contracts';
import { readStatus } from '../src/status.js';

const HOME = '/home/ada/mind-home';

const config = (over: Record<string, unknown> = {}) => ({
  mindVersion: '0.1.0',
  answers: { persona: { id: 'ada', name: 'Ada', role: 'tester' }, mindHome: HOME, channel: 'none', mcp: 'none', model: 'anthropic/claude-sonnet-5-5' },
  applied: ['mind-home', 'openclaw-agent'],
  restore: {},
  ...over,
});

describe('readStatus', () => {
  it('reports the version, home, persona and applied steps', () => {
    const r = readStatus(HOME, JSON.stringify(config()));
    expect(r).toEqual({
      kind: 'ok',
      status: {
        mindVersion: '0.1.0',
        mindHome: HOME,
        persona: { id: 'ada', name: 'Ada' },
        appliedSteps: ['mind-home', 'openclaw-agent'],
      },
    });
  });

  it('tells the user to run setup when the config file is missing', () => {
    expect(readStatus(HOME, null)).toEqual({
      kind: 'error',
      message: `No mind.config.json in ${HOME}. Run \`mind setup\`.`,
    });
  });

  it('rejects text that is not JSON', () => {
    const r = readStatus(HOME, '{ nope');
    expect(r.kind).toBe('error');
    expect(r.kind === 'error' && r.message).toContain('not valid JSON');
  });

  it('names the field that is missing', () => {
    const broken: Record<string, unknown> = config();
    delete broken['applied'];
    const r = readStatus(HOME, JSON.stringify(broken));
    expect(r.kind === 'error' && r.message).toMatch(/applied/);
  });

  it('keeps working when a newer mind adds step ids and fields', () => {
    const newer = config({ applied: ['mind-home', 'a-step-from-the-future'], somethingNew: true });
    const r = readStatus(HOME, JSON.stringify(newer));
    expect(r.kind === 'ok' && r.status.appliedSteps).toEqual(['mind-home', 'a-step-from-the-future']);
  });

  it('reads whatever the CLI writes, for every step id', () => {
    const written = mindConfigSchema.parse(config({ applied: [...STEP_IDS] }));
    const r = readStatus(HOME, JSON.stringify(written));
    expect(r.kind === 'ok' && r.status.appliedSteps).toEqual([...STEP_IDS]);
  });
});
