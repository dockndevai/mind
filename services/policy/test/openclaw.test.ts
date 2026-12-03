import { describe, expect, it } from 'vitest';
import { defaultPolicy, openclawAllowlist } from '../src/index.js';

describe('openclawAllowlist', () => {
  const { patterns, broader } = openclawAllowlist(defaultPolicy());

  it('lists the programs that were on the old starter allowlist, now that policy is the only source', () => {
    for (const p of ['ls', 'cat', 'git', 'rg', 'node', 'npm', 'pnpm']) expect(patterns).toContain(p);
  });
  it('names programs, not paths, so a Homebrew or nvm install matches whatever its version', () => {
    // OpenClaw matches a path pattern against the real path, which for Homebrew and nvm holds a version number.
    for (const p of patterns) expect(p).not.toContain('/');
  });
  it('lists no program that policy denies or asks about as a whole', () => {
    for (const p of ['rm', 'sudo', 'curl', 'docker', 'gh', 'kubectl', 'terraform', 'ssh', 'find']) expect(patterns).not.toContain(p);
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
