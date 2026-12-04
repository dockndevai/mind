import type { RepoRecord, ReposFile } from '@openclaw-mind/contracts';

export interface RepoMatch {
  path: string;
  name: string;
  kind: RepoRecord['kind'];
  score: number;
  /** What matched: the folder name, the origin repo name, a path part or a near spelling. */
  matchedOn: string;
  branch?: string;
  dirty?: boolean;
  changedFiles?: number;
  lastCommitAt?: string;
  lastCommitSubject?: string;
  remote?: string;
  project?: string;
}

/** Lower case, letters and digits only, so `My-App`, `my_app` and `myapp` meet. */
const squash = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]+/g, '');
const words = (s: string): string[] => s.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 2);

function distance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min((row[j] as number) + 1, (next[j - 1] as number) + 1, (row[j - 1] as number) + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length] as number;
}
const similarity = (a: string, b: string): number => (a === '' || b === '' ? 0 : 1 - distance(a, b) / Math.max(a.length, b.length));

function score(r: RepoRecord, query: string): { score: number; matchedOn: string } {
  const q = squash(query);
  if (q === '') return { score: 0, matchedOn: '' };
  const qWords = words(query);
  const name = squash(r.name);
  const remoteRepo = squash((r.remoteName ?? '').split('/').pop() ?? '');
  const parts = r.path.split('/').filter((p) => p !== '').map(squash);
  const tries: Array<{ score: number; matchedOn: string }> = [];
  if (name === q) tries.push({ score: 100, matchedOn: 'folder name' });
  if (remoteRepo !== '' && remoteRepo === q) tries.push({ score: 92, matchedOn: 'origin repo name' });
  if (squash(r.remoteName ?? '') === q) tries.push({ score: 92, matchedOn: 'origin repo name' });
  if (q.length >= 3 && name.includes(q)) tries.push({ score: 70 + 20 * (q.length / name.length), matchedOn: 'folder name contains it' });
  if (q.length >= 3 && remoteRepo.includes(q)) tries.push({ score: 65 + 20 * (q.length / remoteRepo.length), matchedOn: 'origin repo name contains it' });
  if (q.length >= 3 && name.length >= 3 && q.includes(name)) tries.push({ score: 55, matchedOn: 'folder name is part of it' });
  if (parts.includes(q)) tries.push({ score: 60, matchedOn: 'a folder in the path' });
  if (q.length >= 4 && parts.some((p) => p.includes(q))) tries.push({ score: 40, matchedOn: 'the path' });
  if (qWords.length > 1) {
    const hay = [name, remoteRepo, ...parts].join(' ');
    const hit = qWords.filter((w) => hay.includes(w)).length;
    if (hit === qWords.length) tries.push({ score: 50 + 10 * (hit / qWords.length), matchedOn: 'every word of the name' });
    else if (hit > 0) tries.push({ score: 20 + 20 * (hit / qWords.length), matchedOn: 'some words of the name' });
  }
  const near = Math.max(similarity(q, name), similarity(q, remoteRepo));
  if (q.length >= 4 && near >= 0.7) tries.push({ score: 30 + 30 * near, matchedOn: 'a similar name' });
  return tries.sort((a, b) => b.score - a.score)[0] ?? { score: 0, matchedOn: '' };
}

/** A fuzzy match of a project name against the scanned repositories, best first. The file is already newest-commit first, which breaks ties. */
export function findRepos(file: ReposFile, query: string, limit = 5): RepoMatch[] {
  return file.repos
    .map((r, i) => {
      const s = score(r, query);
      // A checkout the user registered, and the main one over a linked worktree, are the likelier answer.
      const adjusted = s.score === 0 ? 0 : s.score + (r.project === undefined ? 0 : 3) - (r.kind === 'repo' ? 0 : 8) - (r.nestedIn === undefined ? 0 : 2);
      return { r, i, ...s, score: adjusted };
    })
    .filter((m) => m.score >= 30)
    .sort((a, b) => b.score - a.score || a.i - b.i)
    .slice(0, limit)
    .map(({ r, score: s, matchedOn }) => ({
      path: r.path,
      name: r.name,
      kind: r.kind,
      score: Math.round(s),
      matchedOn,
      ...(r.branch === undefined ? {} : { branch: r.branch }),
      ...(r.dirty === undefined ? {} : { dirty: r.dirty }),
      ...(r.changedFiles === undefined ? {} : { changedFiles: r.changedFiles }),
      ...(r.lastCommitAt === undefined ? {} : { lastCommitAt: r.lastCommitAt }),
      ...(r.lastCommitSubject === undefined ? {} : { lastCommitSubject: r.lastCommitSubject }),
      ...(r.remote === undefined ? {} : { remote: r.remote }),
      ...(r.project === undefined ? {} : { project: r.project }),
    }));
}
