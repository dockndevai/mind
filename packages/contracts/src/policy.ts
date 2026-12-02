import { z } from 'zod';

/** ADR-0007: what an agent may do is data, decided outside its reasoning. ARCHITECTURE: Governance. */
export const levelSchema = z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3)]);
/** 0 read, 1 workspace, 2 system, 3 consequential. */
export type Level = z.infer<typeof levelSchema>;
export const LEVEL_NAMES = ['read', 'workspace', 'system', 'consequential'] as const;

export const EFFECTS = ['allow', 'ask', 'deny'] as const;
export const effectSchema = z.enum(EFFECTS);
export type Effect = z.infer<typeof effectSchema>;

const nonEmpty = z.string().min(1);
const isoTime = z.iso.datetime({ offset: true });

/**
 * Which command a rule is about. `program` is the command name (a path is reduced to its last segment).
 * `args` is a prefix of the arguments after git's global options; a token of `*` stands for any one argument.
 * `anyOf` needs one of its entries among the remaining arguments: a flag (`--force`, `-f`, which also matches
 * `-fd`) or a pattern containing `*` (`+*` is a refspec that forces).
 */
export const ruleMatchSchema = z.strictObject({
  program: nonEmpty,
  args: z.array(nonEmpty).optional(),
  anyOf: z.array(nonEmpty).optional(),
  /** An argument only known when the command runs counts as one of `anyOf`: it might be the flag. For deny rules. */
  unknownMatches: z.literal(true).optional(),
});
export type RuleMatch = z.infer<typeof ruleMatchSchema>;

/** Facts about the call that must also hold. A rule whose conditions fail does not apply. */
export const ruleConditionSchema = z.strictObject({
  /** The working directory is inside the agent's worktree. */
  worktree: z.literal(true).optional(),
  /** Every path argument and redirect target is inside, or at least one is outside, the worktree. */
  paths: z.enum(['inside', 'outside']).optional(),
  /** The checked-out branch is not a shared one (`own`), or is one or is unknown (`shared`). */
  branch: z.enum(['own', 'shared']).optional(),
});
export type RuleCondition = z.infer<typeof ruleConditionSchema>;

export const RULE_ORIGINS = ['default', 'project'] as const;

export const commandRuleSchema = z.strictObject({
  id: nonEmpty,
  match: ruleMatchSchema,
  when: ruleConditionSchema.optional(),
  level: levelSchema,
  effect: effectSchema,
  reason: nonEmpty,
  /** The command changes the repository or the files in it. Roles that may not write cannot use it. */
  writes: z.boolean().default(false),
  /** A project rule cannot override this one. Only defaults carry it. */
  locked: z.boolean().default(false),
  /** Only these roles. Absent means every role. */
  roles: z.array(nonEmpty).optional(),
  origin: z.enum(RULE_ORIGINS).default('default'),
});
export type CommandRule = z.infer<typeof commandRuleSchema>;

/** A named action that is not a shell command, such as `pr.merge` or `deploy`. `action` may end in `*`. */
export const actionRuleSchema = z.strictObject({
  id: nonEmpty,
  action: nonEmpty,
  level: levelSchema,
  effect: effectSchema,
  reason: nonEmpty,
  locked: z.boolean().default(false),
  roles: z.array(nonEmpty).optional(),
  origin: z.enum(RULE_ORIGINS).default('default'),
});
export type ActionRule = z.infer<typeof actionRuleSchema>;

/** What a role may reach at most, whatever the rules say. */
export const roleCeilingSchema = z.strictObject({
  maxLevel: levelSchema,
  /** May change the repository or the files in it. */
  write: z.boolean(),
  /** What `ask` becomes. Job agents cannot ask the user, so theirs is `deny`. */
  onAsk: z.enum(['ask', 'deny']),
});
export type RoleCeiling = z.infer<typeof roleCeilingSchema>;

/** Hosts a job agent's shell may reach. Anything not listed is blocked by the sandbox. */
export const networkPolicySchema = z.strictObject({ allowedDomains: z.array(nonEmpty) });
export type NetworkPolicy = z.infer<typeof networkPolicySchema>;

/** The resolved policy: defaults with a project's overrides applied. */
export const policySchema = z.strictObject({
  project: nonEmpty.optional(),
  rules: z.array(commandRuleSchema),
  actions: z.array(actionRuleSchema),
  roles: z.record(nonEmpty, roleCeilingSchema),
  /** Branch names, or patterns ending in `*`, where history must not be rewritten. */
  sharedBranches: z.array(nonEmpty),
  /** How long an unanswered approval waits before it counts as a no. */
  approvalTtlMs: z.number().int().positive(),
  /** What a sandboxed job agent can reach. Absent means nothing. */
  network: networkPolicySchema.optional(),
});
export type Policy = z.infer<typeof policySchema>;

/** `<MIND home>/projects/<project>/policy.json`. Edited by the user, never by an agent. */
export const projectPolicySchema = z.strictObject({
  rules: z.array(commandRuleSchema).optional(),
  actions: z.array(actionRuleSchema).optional(),
  roles: z.record(nonEmpty, roleCeilingSchema.partial()).optional(),
  sharedBranches: z.array(nonEmpty).optional(),
  approvalTtlMs: z.number().int().positive().optional(),
  /** Hosts added to the defaults. */
  network: networkPolicySchema.optional(),
});
export type ProjectPolicy = z.infer<typeof projectPolicySchema>;

/** What was decided for one command or action. */
export const partDecisionSchema = z.strictObject({
  /** The command or action this part is about. */
  subject: nonEmpty,
  level: levelSchema,
  effect: effectSchema,
  /** Id of the rule that decided, or a built-in such as `default:unlisted`, `ceiling:level` or `parse`. */
  rule: nonEmpty,
  reason: nonEmpty,
});
export type PartDecision = z.infer<typeof partDecisionSchema>;

/** The strictest part of a command line decides; `parts` has one entry per command in it. */
export const policyDecisionSchema = z.strictObject({
  level: levelSchema,
  effect: effectSchema,
  rule: nonEmpty,
  reason: nonEmpty,
  parts: z.array(partDecisionSchema).min(1),
});
export type PolicyDecision = z.infer<typeof policyDecisionSchema>;

/** One line of `state/audit.jsonl`. */
export const auditRecordSchema = z.strictObject({
  ts: isoTime,
  actor: nonEmpty,
  role: nonEmpty,
  jobId: nonEmpty.optional(),
  project: nonEmpty.optional(),
  /** The command line or the named action. */
  action: nonEmpty,
  level: levelSchema,
  effect: effectSchema,
  rule: nonEmpty,
  reason: nonEmpty,
});
export type AuditRecord = z.infer<typeof auditRecordSchema>;

export const APPROVAL_STATUSES = ['pending', 'approved', 'denied', 'expired'] as const;

/** One file in `state/approvals/`. The chat formatter shows `context` and asks `question`. */
export const approvalSchema = z.strictObject({
  id: nonEmpty,
  ts: isoTime,
  expiresAt: isoTime,
  status: z.enum(APPROVAL_STATUSES),
  actor: nonEmpty,
  role: nonEmpty,
  jobId: nonEmpty.optional(),
  project: nonEmpty.optional(),
  action: nonEmpty,
  level: levelSchema,
  rule: nonEmpty,
  reason: nonEmpty,
  /** One sentence. */
  context: nonEmpty,
  /** One question. */
  question: nonEmpty,
  resolvedAt: isoTime.optional(),
  /** The user's words. */
  answer: z.string().optional(),
});
export type Approval = z.infer<typeof approvalSchema>;

export const POLICY_FILES = { audit: 'audit.jsonl', approvalsDir: 'approvals' } as const;
