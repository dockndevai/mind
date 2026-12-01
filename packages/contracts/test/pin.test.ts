import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { TESTED_OPENCLAW_VERSION } from '../src/index.js';

describe('the OpenClaw pin', () => {
  it('is the same version in CI as in packages/contracts', () => {
    const ci = readFileSync(fileURLToPath(new URL('../../../.github/workflows/ci.yml', import.meta.url)), 'utf8');
    const pinned = [...ci.matchAll(/npm install -g openclaw@(\S+)/g)].map((m) => m[1]);
    expect(pinned).toEqual([TESTED_OPENCLAW_VERSION]);
  });
});
