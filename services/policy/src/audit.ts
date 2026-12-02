import { auditRecordSchema, POLICY_FILES, type AuditRecord } from '@openclaw-mind/contracts';
import { appendJsonl, readJsonl, type MalformedLine } from '@openclaw-mind/memory';
import { join } from 'node:path';

export interface AuditFilter {
  actor?: string | undefined;
  jobId?: string | undefined;
  /** Records at or after this time. */
  since?: Date | string | undefined;
  effect?: AuditRecord['effect'] | undefined;
}

export type NewAuditRecord = Omit<AuditRecord, 'ts'>;

/** `state/audit.jsonl`: one line per decision, appended with a single write so concurrent writers never interleave. */
export function openAudit(stateDir: string, now: () => Date = () => new Date()) {
  const file = join(stateDir, POLICY_FILES.audit);
  const read = async (): Promise<{ records: AuditRecord[]; malformed: MalformedLine[] }> => {
    const { items, malformed } = await readJsonl(file, auditRecordSchema);
    return { records: items, malformed };
  };
  return {
    file,
    read,
    append: (record: NewAuditRecord): Promise<AuditRecord> => appendJsonl(file, auditRecordSchema, { ...record, ts: now().toISOString() }),
    query: async (filter: AuditFilter = {}): Promise<AuditRecord[]> => {
      const since = filter.since === undefined ? undefined : new Date(filter.since).getTime();
      if (since !== undefined && Number.isNaN(since)) throw new Error(`"${String(filter.since)}" is not a time.`);
      const { records } = await read();
      return records.filter(
        (r) =>
          (filter.actor === undefined || r.actor === filter.actor) &&
          (filter.jobId === undefined || r.jobId === filter.jobId) &&
          (filter.effect === undefined || r.effect === filter.effect) &&
          (since === undefined || new Date(r.ts).getTime() >= since),
      );
    },
  };
}
export type Audit = ReturnType<typeof openAudit>;
