import { describe, expect, it } from 'vitest';
import { holds, merged } from '../src/steps/settings.js';

describe('a list setting whose items have ids', () => {
  const want = [{ id: 'sonnet', contextTokens: 200 }];

  it('is held when OpenClaw reads the item back with more in it, and not when its value differs', () => {
    expect(holds([{ id: 'opus' }, { id: 'sonnet', contextTokens: 200, maxTokens: 9 }], want)).toBe(true);
    expect(holds([{ id: 'sonnet', contextTokens: 500 }], want)).toBe(false);
    expect(holds([{ id: 'opus', contextTokens: 200 }], want)).toBe(false);
  });

  it("changes the user's item in place and keeps the rest", () => {
    expect(merged([{ id: 'opus' }, { id: 'sonnet', contextTokens: 500, maxTokens: 9 }], want)).toEqual([{ id: 'opus' }, { id: 'sonnet', contextTokens: 200, maxTokens: 9 }]);
    expect(merged(['a'], ['a', 'b'])).toEqual(['a', 'b']);
  });
});
