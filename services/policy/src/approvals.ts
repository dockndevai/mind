import { approvalSchema, LEVEL_NAMES, POLICY_FILES, type Approval, type Level, type PolicyDecision } from '@openclaw-mind/contracts';
import { readJsonFile, writeJsonAtomic } from '@openclaw-mind/memory';
import { createHash } from 'node:crypto';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { Audit } from './audit.js';

/** What a request needs to know: who wants what, and why policy asked. */
export interface ApprovalRequest {
  actor: string;
  role: string;
  jobId?: string | undefined;
  project?: string | undefined;
  /** The command line or the named action. */
  action: string;
  level: Level;
  rule: string;
  reason: string;
}

/** The actor of a request the harness makes for itself, with no agent in the loop. */
export const HARNESS_ACTOR = 'harness';

/**
 * How the rule of a request starts when the persona asked for it in the conversation and is waiting for the answer there.
 * The watcher sends no notice about one, or the user would be asked twice.
 */
export const ASKED_IN_CHAT = 'chat:';

/** The answers that mean yes. Anything else, however polite, means no. */
const YES = new Set(['approve', 'yes', 'ok']);

const oneLine = (s: string): string => s.replace(/\s+/g, ' ').trim();

/** The same request always gets the same id, so asking twice reaches the same question. */
export function approvalId(r: Pick<ApprovalRequest, 'actor' | 'role' | 'jobId' | 'project' | 'action'>): string {
  return `ap_${createHash('sha256').update([r.actor, r.role, r.jobId ?? '', r.project ?? '', r.action].join('\0')).digest('hex').slice(0, 8)}`;
}

/** Fields for a request from what `decide` returned. */
export const requestFromDecision = (who: Pick<ApprovalRequest, 'actor' | 'role' | 'jobId' | 'project'>, action: string, d: PolicyDecision): ApprovalRequest => ({ ...who, action, level: d.level, rule: d.rule, reason: d.reason });

export function openApprovals(stateDir: string, audit: Audit, opts: { now?: () => Date; ttlMs: number }) {
  const now = opts.now ?? (() => new Date());
  const dir = join(stateDir, POLICY_FILES.approvalsDir);
  const fileOf = (id: string): string => join(dir, `${id}.json`);

  /** Writes an expired request as such, and records the denial. */
  const expireIfDue = async (a: Approval): Promise<Approval> => {
    if (a.status !== 'pending' || new Date(a.expiresAt).getTime() > now().getTime()) return a;
    const expired: Approval = { ...a, status: 'expired', resolvedAt: now().toISOString() };
    await writeJsonAtomic(fileOf(a.id), expired);
    await audit.append({ actor: 'policy', role: a.role, ...(a.jobId === undefined ? {} : { jobId: a.jobId }), ...(a.project === undefined ? {} : { project: a.project }), action: a.action, level: a.level, effect: 'deny', rule: 'approval:expired', reason: `No answer before ${a.expiresAt}, so the request counts as a no.` });
    return expired;
  };

  const get = async (id: string): Promise<Approval | undefined> => {
    const a = await readJsonFile(fileOf(id), approvalSchema.nullable(), null);
    return a === null ? undefined : expireIfDue(a);
  };

  return {
    dir,
    get,
    /** Asks the user. A request still waiting under the same id is returned as it is. */
    request: async (r: ApprovalRequest): Promise<Approval> => {
      const id = approvalId(r);
      const existing = await get(id);
      if (existing?.status === 'pending') return existing;
      const ts = now();
      const approval: Approval = {
        id,
        ts: ts.toISOString(),
        expiresAt: new Date(ts.getTime() + opts.ttlMs).toISOString(),
        status: 'pending',
        actor: r.actor,
        role: r.role,
        ...(r.jobId === undefined ? {} : { jobId: r.jobId }),
        ...(r.project === undefined ? {} : { project: r.project }),
        action: r.action,
        level: r.level,
        rule: r.rule,
        reason: r.reason,
        context: oneLine(`${r.actor === HARNESS_ACTOR ? `MIND's own test step${r.jobId === undefined ? '' : ` for job ${r.jobId}`} wants to run "${r.action}" on the machine itself, outside the agents' sandbox, each time it tests this job's work. That` : `The ${r.role}${r.jobId === undefined ? '' : ` on job ${r.jobId}`} wants to run "${r.action}", which`} is ${LEVEL_NAMES[r.level]} level (${r.reason.replace(/[.\s]+$/, '')}).`),
        question: 'Should it go ahead?',
      };
      await writeJsonAtomic(fileOf(id), approval);
      return approval;
    },
    /** `approve`, `yes` and `ok` allow; anything else denies. Answering twice returns the first answer. */
    resolve: async (id: string, answer: string, by = 'user'): Promise<Approval> => {
      const a = await get(id);
      if (a === undefined) throw new Error(`No approval request with id ${id}.`);
      if (a.status !== 'pending') return a;
      const yes = YES.has(answer.trim().toLowerCase().replace(/[.!\s]+$/, ''));
      const done: Approval = { ...a, status: yes ? 'approved' : 'denied', resolvedAt: now().toISOString(), answer };
      await writeJsonAtomic(fileOf(id), done);
      await audit.append({ actor: by, role: a.role, ...(a.jobId === undefined ? {} : { jobId: a.jobId }), ...(a.project === undefined ? {} : { project: a.project }), action: a.action, level: a.level, effect: yes ? 'allow' : 'deny', rule: 'approval:answered', reason: `${by} answered "${oneLine(answer)}" to ${id}.` });
      return done;
    },
    /** Every request, oldest first. Overdue ones are marked expired on the way. */
    list: async (): Promise<Approval[]> => {
      let names: string[];
      try {
        names = await readdir(dir);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ENOENT') return [];
        throw e;
      }
      const all = await Promise.all(names.filter((n) => n.endsWith('.json')).map((n) => get(n.slice(0, -5))));
      return all.filter((a): a is Approval => a !== undefined).sort((a, b) => a.ts.localeCompare(b.ts));
    },
    pending: async function (): Promise<Approval[]> {
      return (await this.list()).filter((a) => a.status === 'pending');
    },
  };
}
export type Approvals = ReturnType<typeof openApprovals>;
