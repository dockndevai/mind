import type { Approval, AuditRecord, Level, Policy, PolicyDecision } from '@openclaw-mind/contracts';
import { stateDir } from '@openclaw-mind/memory';
import { approvalId, HARNESS_ACTOR, openApprovals, requestFromDecision } from './approvals.js';
import { openAudit } from './audit.js';
import { decide, type DecideInput } from './decide.js';
import { loadPolicy } from './policy-file.js';
import { isEvasive, isLiteral } from './tool-rules.js';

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

/** A denied tool call, judged again as if the agent could ask. */
export interface Escalation {
  decision: PolicyDecision;
  /** The request waiting for the user. Set only when the command is one a person may approve. */
  approval?: Approval;
  /** The exact commands that run if it is approved. */
  grants: string[];
  /** Set when no new request was filed because this one was already answered, or can never be asked. */
  refused?: 'answered' | 'not-askable';
}

/** The highest level a person can approve in the middle of a job. Level 3 (deploy, push, delete data) is never offered. */
export const MAX_APPROVABLE_LEVEL: Level = 2;

/**
 * Whether a yes could be acted on. What an agent may run has to be stated as one of Claude Code's rules. The harness runs
 * its own line itself, so it may also ask about a script handed to a shell, which is the same as running the script.
 */
const offerable = (actor: string, command: string): boolean =>
  actor === HARNESS_ACTOR ? !isEvasive(command.replace(/^\s*(?:sh|bash|zsh)\s+(?=[\w./])/, '')) : !isEvasive(command) && isLiteral(command);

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
    /**
     * A job agent's tool call the runner refused. Its role cannot ask, so `authorize` would only say no. This decides
     * again as if it could: when the answer is an `ask` at level 2 or below, and nothing in the line is denied
     * outright, a request is filed for the user. Anything else (a deny, a level 3 action, a read-only role writing)
     * stays refused. A request already answered for the same agent and command is not filed again, so an agent
     * that is told no, or tries again after a yes, cannot loop the job through the user.
     */
    escalate: async ({ input, jobId, project }: AuthorizeInput): Promise<Escalation> => {
      const policy = await loadPolicy(home, project);
      const ceiling = policy.roles[input.role];
      const action = input.action ?? input.command ?? '';
      if (ceiling === undefined) return { decision: decide(policy, input), grants: [], refused: 'not-askable' };
      const askable: Policy = { ...policy, roles: { ...policy.roles, [input.role]: { ...ceiling, maxLevel: Math.max(ceiling.maxLevel, MAX_APPROVABLE_LEVEL) as Level, onAsk: 'ask' } } };
      const decision = decide(askable, input);
      if (decision.effect !== 'ask' || decision.level > MAX_APPROVABLE_LEVEL || input.command === undefined || !offerable(input.actor, input.command)) return { decision, grants: [], refused: 'not-askable' };
      const who = { actor: input.actor, role: input.role, ...(jobId === undefined ? {} : { jobId }), ...(project === undefined ? {} : { project }) };
      const approvals = approvalsFor(policy);
      const prior = await approvals.get(approvalId({ ...who, action }));
      const grants = [...new Set([action, ...decision.parts.map((p) => p.subject)])];
      if (prior !== undefined && prior.status !== 'pending') return { decision, grants, refused: 'answered' };
      if (prior === undefined) await audit.append({ ...who, action, level: decision.level, effect: 'ask', rule: decision.rule, reason: decision.reason });
      return { decision, approval: await approvals.request(requestFromDecision(who, action, decision)), grants };
    },
  };
}
