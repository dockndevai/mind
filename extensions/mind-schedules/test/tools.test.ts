import { describe, expect, it } from 'vitest';
import { parseInput, addInput, idInput } from '../src/tools.js';

describe('input parsing', () => {
  it('names every bad field in one message', () => {
    expect(() => parseInput(addInput, { title: '', cadence: 'sometimes', action: { kind: 'nope' } })).toThrow(/Invalid input: .*title.*cadence.*action/);
  });

  it('accepts a schedule id and nothing that could be a path', () => {
    expect(parseInput(idInput, { id: 'nightly-tidy-1a2b' })).toEqual({ id: 'nightly-tidy-1a2b' });
    for (const id of ['', '../x', 'A', 'a b', 'x'.repeat(60)]) expect(() => parseInput(idInput, { id })).toThrow(/Invalid input/);
  });
});
