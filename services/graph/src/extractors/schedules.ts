import { runRecordSchema, schedulesFileSchema } from '@openclaw-mind/contracts';
import { schedulePaths } from '@openclaw-mind/harness';
import { readJsonFile, readJsonl } from '@openclaw-mind/memory';
import { idOf, isoOf } from './util.js';
import type { Extractor } from './types.js';

/** `state/schedules.json` and the runs in `state/schedules/runs.jsonl`: recurring work, its owner, and the jobs it created. */
export const schedules: Extractor = {
  id: 'schedules',
  title: 'schedules and their runs',
  async run({ home }, emit) {
    const p = schedulePaths(home);
    for (const s of await readJsonFile(p.file, schedulesFileSchema, [])) {
      const id = idOf('Schedule', s.id);
      if (id === undefined) continue;
      emit.node({ id, label: s.title, at: isoOf(s.createdAt), props: { cadence: s.cadence, enabled: s.enabled, action: s.action.kind, ...(s.lastOutcome === undefined ? {} : { lastOutcome: s.lastOutcome }) } });
      const owner = idOf('Agent', s.owner);
      if (owner !== undefined) {
        emit.node({ id: owner });
        emit.edge({ from: id, to: owner, relation: 'owned_by' });
      }
    }
    const { items, malformed } = await readJsonl(p.runs, runRecordSchema);
    if (malformed.length > 0) emit.warn(`${malformed.length} malformed schedule run line${malformed.length === 1 ? '' : 's'} skipped`);
    for (const r of items) {
      const schedule = idOf('Schedule', r.scheduleId);
      const job = idOf('Job', r.jobId);
      if (schedule === undefined || job === undefined) continue;
      emit.node({ id: schedule });
      emit.node({ id: job });
      emit.edge({ from: schedule, to: job, relation: 'created', at: r.startedAt });
    }
  },
};
