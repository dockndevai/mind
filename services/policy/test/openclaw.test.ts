import { basename } from 'node:path';
import { describe, expect, it } from 'vitest';
import { defaultPolicy, openclawAllowlist } from '../src/index.js';

describe('openclawAllowlist', () => {
  const { patterns, broader } = openclawAllowlist(defaultPolicy());

  it('lists the programs that were on the old starter allowlist, now that policy is the only source', () => {
    for (const p of ['/bin/ls', '/bin/cat', '/usr/bin/git', '/opt/homebrew/bin/git', '/opt/homebrew/bin/rg', '/opt/homebrew/bin/node', '/opt/homebrew/bin/npm', '/opt/homebrew/bin/pnpm']) expect(patterns).toContain(p);
  });
  it('lists no program that policy denies or asks about as a whole', () => {
    const programs = patterns.map((p) => basename(p));
    for (const p of ['rm', 'sudo', 'curl', 'docker', 'gh', 'kubectl', 'terraform', 'ssh', 'find']) expect(programs).not.toContain(p);
  });

  it('documents what a program-level pattern cannot express', () => {
    const git = broader.find((b) => b.program === 'git');
    expect(git?.why).toMatch(/allows every use of it/);
    expect(git?.why).toMatch(/push/);
    expect(git?.why).toMatch(/merge/);
    // pnpm test is routine and pnpm install is not, but one pattern covers both.
    expect(broader.find((b) => b.program === 'pnpm')?.why).toMatch(/install/);
    // Programs the policy allows without any condition are not broader than it.
    expect(broader.map((b) => b.program)).not.toContain('ls');
    expect(broader.map((b) => b.program)).not.toContain('date');
  });

  it('tracks a project that changes the rules', () => {
    const p = defaultPolicy();
    p.rules = p.rules.filter((r) => r.match.program !== 'rg');
    expect(openclawAllowlist(p).patterns).not.toContain('/opt/homebrew/bin/rg');
  });
});
