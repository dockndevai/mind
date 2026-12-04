import { describe, expect, it } from 'vitest';
import { formatUptime, parseDf, parseLoadAvg, parsePs, parseStatus, remoteNameOf, sanitizeRemote, pickRemote } from '../src/index.js';
import { DF, PS } from './fake.js';

describe('sanitizeRemote', () => {
  it.each([
    ['https://ghp_secret123@github.com/acme/app.git', 'https://github.com/acme/app.git'],
    ['https://user:pa55word@git.example.com:8443/acme/app.git?token=abc#frag', 'https://git.example.com:8443/acme/app.git'],
    ['ssh://git@github.com/acme/app.git', 'ssh://git@github.com/acme/app.git'],
    ['ssh://git:secret@github.com/acme/app.git', 'ssh://git@github.com/acme/app.git'],
    ['git@github.com:acme/app.git', 'git@github.com:acme/app.git'],
    ['deploy:s3cret@host.example.com:acme/app.git', 'host.example.com:acme/app.git'],
    ['/Users/ada/src/app', '/Users/ada/src/app'],
  ])('%s', (input, out) => {
    const clean = sanitizeRemote(input);
    expect(clean).toBe(out);
    expect(clean).not.toMatch(/secret|pa55word|abc|s3cret/);
  });

  it('names the owner and repo', () => {
    expect(remoteNameOf('git@github.com:acme/app.git')).toBe('acme/app');
    expect(remoteNameOf('https://github.com/acme/app')).toBe('acme/app');
    expect(remoteNameOf('/Users/ada/app')).toBe('ada/app');
  });
});

describe('parsers', () => {
  it('keeps real volumes and drops the macOS helper ones', () => {
    expect(parseDf(DF).map((d) => d.mount)).toEqual(['/', '/System/Volumes/Data', '/Volumes/Backup Drive']);
  });

  it('adds helper processes to their program and never sees arguments', () => {
    const rows = parsePs(PS);
    expect(rows.find((r) => r.name === 'Google Chrome')).toMatchObject({ cpu: 75.5, count: 2 });
  });

  it('reads load, uptime and git status', () => {
    expect(parseLoadAvg('{ 2.48 2.31 2.20 }')).toEqual([2.48, 2.31, 2.2]);
    expect(formatUptime(90_000)).toBe('1d 1h');
    expect(parseStatus('# branch.oid abc\n# branch.head main\n# branch.upstream origin/main\n# branch.ab +2 -1\n1 .M N... 100644 100644 100644 a b f\n? new.txt\n')).toEqual({
      branch: 'main', upstream: 'origin/main', ahead: 2, behind: 1, changedFiles: 2,
    });
    expect(parseStatus('# branch.head (detached)\n')).toMatchObject({ detached: true, changedFiles: 0 });
  });

  it('prefers origin, else the first remote', () => {
    expect(pickRemote('remote.up.url https://a/x\nremote.origin.url https://b/y\n')).toBe('https://b/y');
    expect(pickRemote('remote.up.url https://a/x\n')).toBe('https://a/x');
    expect(pickRemote('')).toBeUndefined();
  });
});
