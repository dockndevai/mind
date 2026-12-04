import type { RepoRecord, ReposFile } from '@openclaw-mind/contracts';
import { describe, expect, it } from 'vitest';
import { findRepos } from '../src/index.js';

const repo = (path: string, over: Partial<RepoRecord> = {}): RepoRecord => ({ path, name: path.split('/').pop() as string, kind: 'repo', ...over });
const file = (repos: RepoRecord[]): ReposFile => ({ version: 1, scannedAt: '2026-12-05T00:00:00Z', roots: ['/Users/ada'], maxDepth: 4, repos, unreadable: 0, truncated: false });

const FILE = file([
  repo('/Users/ada/projects/mind', { remoteName: 'acme/mind', branch: 'main', dirty: true, changedFiles: 3, lastCommitAt: '2026-12-04T00:00:00Z', lastCommitSubject: 'x' }),
  repo('/Users/ada/projects/mind-wt-scan', { kind: 'worktree', mainCheckout: '/Users/ada/projects/mind' }),
  repo('/Users/ada/projects/blog-engine', { remoteName: 'ada/my-blog' }),
  repo('/Users/ada/work/Payments Service', { project: 'payments' }),
  repo('/Users/ada/clients/zeta/site'),
]);

describe('findRepos', () => {
  it('puts an exact folder name first and carries the fields the orchestrator needs', () => {
    const [best] = findRepos(FILE, 'mind');
    expect(best).toMatchObject({ path: '/Users/ada/projects/mind', matchedOn: 'folder name', branch: 'main', dirty: true, changedFiles: 3, lastCommitSubject: 'x' });
  });

  it('prefers the main checkout to a worktree that contains the name', () => {
    expect(findRepos(FILE, 'mind').map((m) => m.name)).toEqual(['mind', 'mind-wt-scan']);
  });

  it('ignores case, separators and spacing', () => {
    expect(findRepos(FILE, 'payments-service')[0]?.path).toBe('/Users/ada/work/Payments Service');
    expect(findRepos(FILE, 'PAYMENTS_SERVICE')[0]?.project).toBe('payments');
  });

  it('matches the origin repository name, a path part and a near spelling', () => {
    expect(findRepos(FILE, 'my-blog')[0]).toMatchObject({ name: 'blog-engine', matchedOn: 'origin repo name' });
    expect(findRepos(FILE, 'zeta')[0]).toMatchObject({ path: '/Users/ada/clients/zeta/site', matchedOn: 'a folder in the path' });
    expect(findRepos(FILE, 'paymnts service')[0]?.name).toBe('Payments Service');
  });

  it('returns nothing for a name that is nowhere, and honours the limit', () => {
    expect(findRepos(FILE, 'kubernetes-operator')).toEqual([]);
    expect(findRepos(FILE, 'mind', 1)).toHaveLength(1);
    expect(findRepos(FILE, '   ')).toEqual([]);
  });
});
