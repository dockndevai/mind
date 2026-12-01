import { describe, expect, it } from 'vitest';
import { parseJsonOutput } from '../src/openclaw/cli.js';

describe('parseJsonOutput', () => {
  it('parses plain JSON', () => {
    expect(parseJsonOutput('[{"id":"main"}]')).toEqual([{ id: 'main' }]);
  });
  it('skips log lines that precede the JSON', () => {
    expect(parseJsonOutput('[state/agent-db] clean-close\n{\n  "agentId": "x"\n}\n')).toEqual({ agentId: 'x' });
  });
  it('fails clearly when there is no JSON', () => {
    expect(() => parseJsonOutput('nope')).toThrow(/Expected JSON/);
  });
});
