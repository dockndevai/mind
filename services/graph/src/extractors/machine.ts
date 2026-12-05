import { reposFileSchema, workerRecordSchema } from '@openclaw-mind/contracts';
import { readJsonFile } from '@openclaw-mind/memory';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { idOf, isoOf } from './util.js';
import type { Extractor } from './types.js';

/** `state/machine/repos.json`, the scan of this Mac: its repositories, newest commit first. Worktrees and submodules are not repositories of their own. */
export const machine: Extractor = {
  id: 'machine',
  title: 'machine scan',
  async run({ home }, emit) {
    const scan = await readJsonFile(join(home, 'state', 'machine', 'repos.json'), reposFileSchema.nullable(), null);
    if (scan === null) return;
    const local = idOf('Machine', 'local');
    if (local !== undefined) emit.node({ id: local, label: 'This Mac', at: isoOf(scan.scannedAt), props: { scannedAt: scan.scannedAt, repos: scan.repos.length } });
    for (const r of scan.repos) {
      if (r.kind !== 'repo') continue;
      const repo = idOf('Repo', r.path);
      if (repo === undefined) continue;
      emit.node({
        id: repo,
        label: r.name,
        at: isoOf(r.lastCommitAt),
        props: { ...(r.branch === undefined ? {} : { branch: r.branch }), ...(r.remoteName === undefined ? {} : { remote: r.remoteName }), ...(r.dirty === undefined ? {} : { dirty: r.dirty }), ...(r.lastCommitSubject === undefined ? {} : { lastCommit: r.lastCommitSubject }) },
      });
      if (local !== undefined) emit.edge({ from: repo, to: local, relation: 'on_machine' });
      const project = idOf('Project', r.project);
      if (project !== undefined) {
        emit.node({ id: project });
        emit.edge({ from: repo, to: project, relation: 'belongs_to' });
      }
    }
  },
};

/** `state/workers/<id>/worker.json`: the remote machines. The token's hash and the last-seen time stay out. */
export const workers: Extractor = {
  id: 'workers',
  title: 'remote workers',
  async run({ home }, emit) {
    const root = join(home, 'state', 'workers');
    for (const name of await readdir(root).catch(() => [] as string[])) {
      const w = await readJsonFile(join(root, name, 'worker.json'), workerRecordSchema.nullable(), null).catch(() => null);
      const id = w === null ? undefined : idOf('Machine', w.id);
      if (w === null || id === undefined) continue;
      emit.node({ id, label: `worker ${w.id}`, at: w.createdAt, props: { ...(w.info === undefined ? {} : { platform: w.info.platform, mindVersion: w.info.mindVersion }) } });
    }
  },
};
