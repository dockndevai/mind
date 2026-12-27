import { z } from 'zod';

/** The agent community: residents, hires, messages and skills. Files live under `<MIND home>` (ADR-0013, 0014, 0016). */
export const TIERS = ['low', 'mid', 'high'] as const;
export const SEAT_SCOPES = ['phase', 'job'] as const;
export const MESSAGE_TYPES = ['Assign', 'TeamChat', 'PhaseChange', 'Teardown', 'NeedHuman', 'HumanAnswer', 'Progress'] as const;
/** What a `Progress` message says about its sender: it reached a milestone, or it is stuck and the user may need to know. */
export const PROGRESS_STATUSES = ['working', 'blocked'] as const;
/** A plan may name at most this many helpers (ADR-0014). */
export const MAX_SEATS = 4;
/** Message parties that are not agents on a team. */
export const HARNESS = 'harness';
export const USER = 'user';
/** `to` of a message posted to a job's discussion channel. */
export const EVERYONE = 'all';

const isoTime = z.iso.datetime({ offset: true });
const nonEmpty = z.string().min(1);
const tier = z.enum(TIERS);
const scope = z.enum(SEAT_SCOPES);
export type Tier = z.infer<typeof tier>;
export type SeatScope = z.infer<typeof scope>;

/** Lowercase words joined by hyphens. Safe as a file name and as a message address. */
const slug = z.string().regex(/^[a-z0-9][a-z0-9-]*$/, 'use lowercase letters, digits and hyphens, starting with a letter or digit');
/** Skill names are written in plans and become directory names, so they stay path-safe. */
export const skillName = z.string().regex(/^[a-z0-9][a-z0-9._+-]*$/, 'use lowercase letters, digits and . _ + -, starting with a letter or digit');
const hex12 = z.string().regex(/^[0-9a-f]{12}$/, 'expected 12 hex characters');
/** Job ids become directory names. */
export const jobId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/, 'use letters, digits and . _ -, starting with a letter or digit');

const RESERVED = new Set<string>([HARNESS, USER, EVERYONE]);
/** A resident's id is an address on the bus, so it cannot be a party name or collide with a hire's id. */
export const residentId = slug.refine((id) => !RESERVED.has(id) && !id.startsWith('hire-'), 'reserved: harness, user, all and hire-* are not resident ids');

/** An agent that stays between jobs. An element of `state/roster.json`. */
export const residentSchema = z.object({
  id: residentId,
  name: nonEmpty,
  role: nonEmpty,
  /** Absolute path to the persona Markdown. Only its owner and the user write it. */
  persona: nonEmpty,
  /** What the resident can do. A seat is filled only when these cover its skills. */
  skills: z.array(skillName),
  /** Accepted library skills equipped on top of `skills` (ADR-0013). */
  equipped: z.array(skillName).default([]),
  tier,
  model: nonEmpty.optional(),
  workspace: nonEmpty,
  movedInAt: isoTime,
  kind: z.literal('resident'),
});
export type Resident = z.infer<typeof residentSchema>;

export const rosterFileSchema = z.object({ residents: z.array(residentSchema) });
export type RosterFile = z.infer<typeof rosterFileSchema>;

/** A resident who has moved out. One line of `state/roster-archive.jsonl`. */
export const archivedResidentSchema = residentSchema.extend({ movedOutAt: isoTime, archivedTo: nonEmpty.optional() });
export type ArchivedResident = z.infer<typeof archivedResidentSchema>;

/** Generated for one job from a template when no resident fits a seat. */
export const temporaryHireSchema = z.object({
  id: nonEmpty,
  jobId,
  skills: z.array(skillName),
  tier,
  model: nonEmpty.optional(),
  scope,
  kind: z.literal('hire'),
});
export type TemporaryHire = z.infer<typeof temporaryHireSchema>;

/** A temporary hire whose scope ended. One line of `state/hire-archive.jsonl`. */
export const endedHireSchema = temporaryHireSchema.extend({
  endedAt: isoTime,
  /** What ended it: the phase the hire was scoped to, or the job. */
  endedBy: z.enum(['phase', 'job']),
  /** The phase that closed, or the job's final phase (done, cancelled, failed). */
  endedAtPhase: nonEmpty,
});
export type EndedHire = z.infer<typeof endedHireSchema>;

/** One line of a plan's `## Agents needed` section. */
export const seatSpecSchema = z.object({
  id: slug,
  skills: z.array(skillName).min(1),
  tools: z.array(nonEmpty).default([]),
  tier: tier.default('low'),
  model: nonEmpty.optional(),
  scope: scope.default('phase'),
  /** `builder` marks a helper whose output the builder needs, so it runs first. */
  feeds: z.literal('builder').optional(),
});
export type SeatSpec = z.infer<typeof seatSpecSchema>;

const base = { id: hex12, from: nonEmpty, to: nonEmpty, jobId, ts: isoTime };

/** One line of an inbox or of `discussion.jsonl`. The payload shape depends on the type. */
export const messageSchema = z.discriminatedUnion('type', [
  z.object({ ...base, type: z.literal('Assign'), payload: z.object({ phase: nonEmpty, instructions: nonEmpty }) }),
  z.object({ ...base, type: z.literal('TeamChat'), payload: z.object({ text: nonEmpty }) }),
  z.object({ ...base, type: z.literal('PhaseChange'), payload: z.object({ phase: nonEmpty }) }),
  z.object({ ...base, type: z.literal('Teardown'), payload: z.object({ reason: nonEmpty }) }),
  z.object({ ...base, type: z.literal('NeedHuman'), payload: z.object({ question: nonEmpty }) }),
  z.object({ ...base, type: z.literal('HumanAnswer'), payload: z.object({ answer: nonEmpty }) }),
  /** An agent's short account of where it is, to the harness. `blocked` is raised with the user at once. */
  z.object({ ...base, type: z.literal('Progress'), payload: z.object({ status: z.enum(PROGRESS_STATUSES).default('working'), text: nonEmpty }) }),
]);
export type Message = z.infer<typeof messageSchema>;
export type MessageType = Message['type'];

/** `team.json` of a job: who is on the team and who leads it. */
export const teamManifestSchema = z
  .object({
    jobId,
    members: z.array(z.object({ id: nonEmpty, role: nonEmpty })).min(1),
    lead: nonEmpty,
    createdAt: isoTime,
  })
  .refine((m) => new Set(m.members.map((x) => x.id)).size === m.members.length, 'member ids must be unique')
  .refine((m) => m.members.some((x) => x.id === m.lead), 'the lead must be a member');
export type TeamManifest = z.infer<typeof teamManifestSchema>;

export const PROPOSAL_STATUSES = ['proposed', 'accepted', 'rejected'] as const;
export const REVIEW_VERDICTS = ['approve', 'reject'] as const;

/** `owner/repo` on GitHub, where the skills MIND adds from the public directory live (ADR-0023). */
const githubRepo = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9-]*\/[A-Za-z0-9._-]+$/, 'must look like owner/repo');

/** Where a skill from the public skills directory came from, pinned to what was fetched and reviewed (ADR-0023). */
export const skillOriginSchema = z.object({
  source: githubRepo,
  /** The skill's name in that repository. */
  skill: nonEmpty,
  commit: z.string().regex(/^[0-9a-f]{40}$/, 'expected a full commit hash'),
  /** SHA-256 over the text and files as MIND stored them. */
  hash: z.string().regex(/^[0-9a-f]{64}$/, 'expected a SHA-256 hash'),
  /** The publisher was on `skills.trusted` in `harness.json` when it was fetched. */
  trusted: z.boolean(),
  /** What the public security audit warned about. Any warning needs the user's approval, whoever published it. */
  warnings: z.array(nonEmpty),
  /** Files that were not brought in, because an agent only gets text. */
  leftOut: z.array(nonEmpty),
});
export type SkillOrigin = z.infer<typeof skillOriginSchema>;

/** A file next to `SKILL.md`, by its path inside the skill. Relative, with no way out of the skill's folder. */
export const skillFilePath = z
  .string()
  .max(200)
  .refine((p) => p.split('/').every((s) => /^[A-Za-z0-9_][A-Za-z0-9._ -]*$/.test(s)), 'must be a plain relative path')
  .refine((p) => p.toLowerCase() !== 'skill.md', 'SKILL.md is the skill itself');

/** A skill someone wants in the library. An element of `state/skill-proposals.json`. */
export const skillProposalSchema = z.object({
  id: hex12,
  name: skillName,
  text: nonEmpty,
  proposedBy: nonEmpty,
  /** One line saying when to use it. A skill without one is described by its first line of prose. */
  description: nonEmpty.optional(),
  /** The job that produced the procedure. A skill from the public directory has an `origin` instead. */
  evidenceJob: jobId.optional(),
  origin: skillOriginSchema.optional(),
  /** Reference files that belong to the skill, kept in `state/skill-proposals/<id>/`. */
  files: z.array(skillFilePath).optional(),
  /** The request for the user's yes that is open for this proposal. */
  approvalId: nonEmpty.optional(),
  /** Tools or permissions the skill needs beyond what its users already have. */
  needsNewTools: z.array(nonEmpty),
  status: z.enum(PROPOSAL_STATUSES),
  /**
   * `tier` and `model` say what the reviewer ran on. Accepting needs `tier: 'high'` and `verified: true` (ADR-0013).
   * `verified` is set only by the review service, when `model` is the one the runner reported running. A verdict
   * typed in by a caller carries a model name nobody checked and never counts toward acceptance.
   */
  review: z.object({ by: nonEmpty, verdict: z.enum(REVIEW_VERDICTS), notes: z.string(), at: isoTime, tier: tier.optional(), model: nonEmpty.optional(), verified: z.boolean().optional() }).optional(),
  userApproval: z.object({ at: isoTime }).optional(),
}).refine((p) => p.evidenceJob !== undefined || p.origin !== undefined, 'a skill needs the job that produced it, or where it came from');
export type SkillProposal = z.infer<typeof skillProposalSchema>;

/** An accepted skill. The text lives in `skills/<name>/SKILL.md`; the index holds the rest. */
export const librarySkillSchema = z.object({
  name: skillName,
  version: z.number().int().positive(),
  text: nonEmpty,
  description: nonEmpty.optional(),
  origin: skillOriginSchema.optional(),
  files: z.array(skillFilePath).optional(),
  acceptedAt: isoTime,
  fromProposal: hex12,
});
export type LibrarySkill = z.infer<typeof librarySkillSchema>;

export const libraryIndexSchema = z.object({ skills: z.array(librarySkillSchema.omit({ text: true })) });
export type LibraryIndex = z.infer<typeof libraryIndexSchema>;

/** Paths under `<MIND home>`. */
export const AGENT_FILES = {
  roster: 'roster.json',
  rosterArchive: 'roster-archive.jsonl',
  skillProposals: 'skill-proposals.json',
  /** The files of proposals that have more than a `SKILL.md`, one directory per proposal. */
  skillProposalFiles: 'skill-proposals',
  hireArchive: 'hire-archive.jsonl',
} as const;
