import type { Approval, AuditRecord, Policy, PolicyDecision } from '@openclaw-mind/contracts';
import { stateDir } from '@openclaw-mind/memory';
import { openApprovals, requestFromDecision } from './approvals.js';
import { openAudit } from './audit.js';
import { decide, type DecideInput } from './decide.js';
import { loadPolicy } from './policy-file.js';

export interface AuthorizeInput {
  input: DecideInput;
  jobId?: string | undefined;
  project?: string | undefined;
}

export interface Outcome {
  decision: PolicyDecision;
  /** Set when the decision is `ask`: the question now waiting for the user. */
  approval?: Approval;
  audit: AuditRecord;
}

/**
 * Everything one MIND home's policy needs in one place. `authorize` is what an enforcement point calls: it loads the
 * project's policy, decides, records the decision, and files an approval request when the answer is `ask`.
 */
export function openPolicy(home: string, opts: { now?: () => Date } = {}) {
  const now = opts.now ?? (() => new Date());
  const dir = stateDir(home);
  const audit = openAudit(dir, now);
  // The approval lifetime is policy data, so each call reads it; this one is for resolving and listing.
  const approvalsFor = (policy: Policy) => openApprovals(dir, audit, { now, ttlMs: policy.approvalTtlMs });
  return {
    audit,
    load: (project?: string): Promise<Policy> => loadPolicy(home, project),
    approvals: async (project?: string) => approvalsFor(await loadPolicy(home, project)),
    authorize: async ({ input, jobId, project }: AuthorizeInput): Promise<Outcome> => {
      const policy = await loadPolicy(home, project);
      const decision = decide(policy, input);
      const action = input.action ?? input.command ?? '';
      const who = { actor: input.actor, role: input.role, ...(jobId === undefined ? {} : { jobId }), ...(project === undefined ? {} : { project }) };
      const record = await audit.append({ ...who, action, level: decision.level, effect: decision.effect, rule: decision.rule, reason: decision.reason });
      if (decision.effect !== 'ask') return { decision, audit: record };
      const approval = await approvalsFor(policy).request(requestFromDecision(who, action, decision));
      return { decision, approval, audit: record };
    },
  };
}
