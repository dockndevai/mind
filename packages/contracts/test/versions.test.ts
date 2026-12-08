import { describe, expect, it } from 'vitest';
import {
  compareOpenClawVersions,
  extractOpenClawVersion,
  isSupportedNode,
  MIN_OPENCLAW_VERSION,
  TESTED_OPENCLAW_VERSION,
} from '../src/index.js';

describe('compareOpenClawVersions', () => {
  it.each([
    ['2026.11.13', '2026.11.13', 0],
    ['2026.11.12', '2026.11.13', -1],
    ['2026.11.14', '2026.11.13', 1],
    ['2026.9.1', '2026.11.1', -1],
    ['2026.10.30', '2026.9.30', 1],
    ['2025.12.99', '2026.1.1', -1],
    ['2026.11.100', '2026.11.9', 1],
    ['2026.11.13-beta.1', '2026.11.13', -1],
    ['2026.11.13', '2026.11.13-beta.9', 1],
    ['2026.11.13-beta.2', '2026.11.13-beta.10', -1],
    ['2026.11.13-beta.3', '2026.11.13-beta.3', 0],
    ['2026.11.14-beta.1', '2026.11.13', 1],
  ] as const)('%s vs %s is %i', (a, b, expected) => {
    expect(compareOpenClawVersions(a, b)).toBe(expected);
    expect(compareOpenClawVersions(b, a)).toBe(-expected || 0);
  });

  it('rejects text that is not a version', () => {
    expect(() => compareOpenClawVersions('latest', '2026.11.13')).toThrow(/latest/);
  });

  it('declares a tested version that satisfies the minimum', () => {
    expect(compareOpenClawVersions(TESTED_OPENCLAW_VERSION, MIN_OPENCLAW_VERSION)).toBeGreaterThanOrEqual(0);
  });
});

describe('extractOpenClawVersion', () => {
  it('reads the version out of `openclaw --version` output', () => {
    expect(extractOpenClawVersion('OpenClaw 2026.11.13 (4325eea)')).toBe('2026.11.13');
    expect(extractOpenClawVersion('OpenClaw 2026.12.1-beta.4 (abc1234)')).toBe('2026.12.1-beta.4');
    expect(extractOpenClawVersion('command not found')).toBeNull();
  });
});

describe('isSupportedNode', () => {
  it.each([
    ['v24.23.0', true],
    ['24.22.1', true],
    ['v24.22.0', false],
    ['v24.16.0', false],
    ['v25.0.0', false],
    ['v26.8.2', false],
    ['v26.12.0', false],
    ['v26.12.1', true],
    ['v26.13.0', true],
    ['v27.0.0', true],
    ['v22.12.0', false],
    ['garbage', false],
  ])('%s -> %s', (v, ok) => expect(isSupportedNode(v)).toBe(ok));
});
