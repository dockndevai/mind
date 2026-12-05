import { approvalSchema, POLICY_FILES } from '@openclaw-mind/contracts';
import { scrub } from '@openclaw-mind/harness';
import { readJsonFile } from '@openclaw-mind/memory';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { idOf, isoOf } from './util.js';
import type { Extractor } from './types.js';

/**
 * `state/approvals/*.json`: what the user was asked. The files are read as they are. The policy service's own `list` marks an
 * overdue request expired and writes the audit log, and a build must never change state.
 */
export const approvals: Extractor = {
  id: 'approvals',
  title: 'approval requests',
  async run({ home }, emit) {
    const dir = join(home, 'state', POLICY_FILES.approvalsDir);
    let unreadable = 0;
    for (const name of (await readdir(dir).catch(() => [] as string[])).filter((n) => n.endsWith('.json'))) {
      const a = await readJsonFile(join(dir, name), approvalSchema.nullable(), null).catch(() => {
        unreadable += 1;
        return null;
      });
      const id = a === null ? undefined : idOf('Approval', a.id);
      if (a === null || id === undefined) continue;
      emit.node({ id, label: scrub(a.action), at: isoOf(a.ts), props: { status: a.status, level: a.level, role: a.role, rule: a.rule } });
      const job = idOf('Job', a.jobId);
      if (job !== undefined) {
        emit.node({ id: job });
        emit.edge({ from: id, to: job, relation: 'approval_for', at: a.ts });
      }
    }
    if (unreadable > 0) emit.warn(`${unreadable} approval file${unreadable === 1 ? '' : 's'} unreadable`);
  },
};
