import { reposFileSchema } from '@openclaw-mind/contracts';
import { readJsonFile } from '@openclaw-mind/memory';
import { readQueue } from '@openclaw-mind/triage';
import { join } from 'node:path';
import { idOf, isoOf } from './util.js';
import type { Extractor } from './types.js';

/** `state/triage/queue.json`: each issue triage looked at, with its triage item as properties, the fix job it started, and the checkout it belongs to. */
export const triage: Extractor = {
  id: 'triage',
  title: 'triage queue',
  async run({ home }, emit) {
    const queue = await readQueue(home);
    const scan = await readJsonFile(join(home, 'state', 'machine', 'repos.json'), reposFileSchema.nullable(), null).catch(() => null);
    const checkoutOf = (name: string): string | undefined => scan?.repos.find((r) => r.kind === 'repo' && r.remoteName?.toLowerCase() === name.toLowerCase())?.path;
    for (const item of queue.items) {
      const issue = idOf('Issue', `${item.repo}#${item.number}`);
      if (issue === undefined) continue;
      const c = item.classification;
      emit.node({ id: issue, label: item.title, at: isoOf(item.triagedAt), props: { triage: item.id, status: item.status, type: c.type, severity: c.severity, area: c.area, summary: c.summary, url: item.url, fixable: c.fixable } });
      const job = idOf('Job', item.jobId);
      if (job !== undefined) {
        emit.node({ id: job });
        emit.edge({ from: issue, to: job, relation: 'fixed_by', at: item.triagedAt });
      }
      const path = checkoutOf(item.repo);
      const repo = path === undefined ? undefined : idOf('Repo', path);
      if (repo !== undefined) {
        emit.node({ id: repo });
        emit.edge({ from: issue, to: repo, relation: 'filed_in', at: item.triagedAt });
      }
    }
  },
};
