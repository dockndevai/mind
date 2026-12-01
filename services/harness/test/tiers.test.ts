import { DEFAULT_TIERS } from '@openclaw-mind/contracts';
import { writeFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { readTiers } from '../src/files.js';
import { chooseModel } from '../src/tiers.js';
import { agent, fixture } from './helpers.js';

const builder = (model: string) => agent({ id: 'builder', role: 'builder', phase: 'build', model });

describe('tiers file', () => {
  it('defaults to the documented models, and a file overrides them', async () => {
    const { root, home } = await fixture();
    expect(await readTiers(root)).toEqual(DEFAULT_TIERS);
    expect(DEFAULT_TIERS).toEqual({ high: 'claude-opus-5-5', mid: 'claude-sonnet-5-5', low: 'claude-sonnet-5-5' });
    await writeFile(`${root}/tiers.json`, JSON.stringify({ high: 'a', mid: 'b', low: 'c' }));
    expect(await readTiers(root)).toEqual({ high: 'a', mid: 'b', low: 'c' });
    expect(home).toContain('mind-home');
  });
});

describe('chooseModel', () => {
  const tiers = { high: 'opus', mid: 'sonnet', low: 'haiku' };
  it('maps a tier to its model and lets a seat override it', () => {
    expect(chooseModel({ role: 'planner', tier: 'high', tiers, agents: [] })).toEqual({ model: 'opus' });
    expect(chooseModel({ role: 'helper', tier: 'low', tiers, override: 'sonnet', agents: [] })).toEqual({ model: 'sonnet' });
  });
  it('leaves the reviewer alone when its model already differs from the builder', () => {
    expect(chooseModel({ role: 'reviewer', tier: 'high', tiers, agents: [builder('haiku')] })).toEqual({ model: 'opus' });
  });
  it('moves the reviewer off the builder model and records why', () => {
    const r = chooseModel({ role: 'reviewer', tier: 'high', tiers: { high: 'sonnet', mid: 'sonnet', low: 'sonnet' }, agents: [builder('sonnet')] });
    expect(r.model).not.toBe('sonnet');
    expect(r.note).toMatch(/builder ran on/);
  });
  it('with the shipped defaults the reviewer on high differs from a builder on low', () => {
    expect(chooseModel({ role: 'reviewer', tier: 'high', tiers: DEFAULT_TIERS, agents: [builder(DEFAULT_TIERS.low)] }).model).toBe('claude-opus-5-5');
  });
  it('picks another model even when a builder override forces it onto the reviewer tier model', () => {
    const r = chooseModel({ role: 'reviewer', tier: 'high', tiers: DEFAULT_TIERS, agents: [builder('claude-opus-5-5')] });
    expect(r.model).toBe('claude-sonnet-5-5');
    expect(r.note).toBeDefined();
  });
  it('does not apply the rule to other roles', () => {
    expect(chooseModel({ role: 'planner', tier: 'low', tiers: { high: 'a', mid: 'a', low: 'a' }, agents: [builder('a')] })).toEqual({ model: 'a' });
  });
});
