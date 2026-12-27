import { AGENT_FILES, skillFilePath, skillProposalSchema, type LibrarySkill, type SkillOrigin, type SkillProposal, type Tier } from '@openclaw-mind/contracts';
import { readJsonFile } from '@openclaw-mind/memory';
import { randomBytes } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import type { Library } from './library.js';
import { layout, parse, updateJson } from './store.js';

const fileSchema = z.array(skillProposalSchema);

/** What the reviewer ran on. `tier` is the tier of `model` in this home's `tiers.json`; the caller resolves it. */
export interface ReviewVia {
  tier: Tier;
  model: string;
  /** The model was reported by the runner that ran the review, not named by the caller. Only the review service sets it. */
  verified?: boolean;
}

export interface ProposeInput {
  name: string;
  text: string;
  proposedBy: string;
  /** The job that produced the procedure. Required unless the skill has an `origin`. */
  evidenceJob?: string;
  description?: string;
  /** Where a skill from the public directory came from. */
  origin?: SkillOrigin;
  /** Reference files that go with it. */
  files?: readonly { path: string; text: string }[];
  needsNewTools?: readonly string[];
}

/** Why a proposal cannot be accepted yet, or undefined when it can. Pure: the adapter below only stores the result. */
export function acceptBlocker(p: SkillProposal): string | undefined {
  if (p.status !== 'proposed') return `proposal ${p.id} is already ${p.status}`;
  if (p.review?.verdict !== 'approve') return `proposal ${p.id} has no approving review yet`;
  if (p.review.tier !== 'high') return `proposal ${p.id} was reviewed on ${p.review.tier === undefined ? 'no recorded tier' : `the ${p.review.tier} tier`}. A skill is accepted only after a review on the high tier (ADR-0013)`;
  if (p.review.verified !== true) return `proposal ${p.id} has a review whose model (${p.review.model ?? 'unknown'}) was typed in, not reported by a run. Run \`mind skill review ${p.id} --auto\` (ADR-0013)`;
  if (p.needsNewTools.length > 0 && p.userApproval === undefined) return `proposal ${p.id} needs new tools (${p.needsNewTools.join(', ')}) and the user has not approved it`;
  if (needsUser(p) && p.userApproval === undefined) return `proposal ${p.id} comes from ${p.origin?.source}, ${p.origin?.trusted === true ? 'the security audit warns about it' : 'which is not a trusted publisher'}, and the user has not approved it`;
  return undefined;
}

/** A skill from the public directory that only the user can let in: an unknown publisher, or an audit warning (ADR-0023). */
export const needsUser = (p: Pick<SkillProposal, 'origin'>): boolean => p.origin !== undefined && (!p.origin.trusted || p.origin.warnings.length > 0);

/** Proposals and their review. A proposal is a record of one decision path; accepting it copies the skill into the library. */
export function openSkills(home: string, library: Library, now: () => Date = () => new Date()) {
  const file = join(layout(home).state, AGENT_FILES.skillProposals);
  const read = (): Promise<SkillProposal[]> => readJsonFile(file, fileSchema, []);

  /** Applies `change` to one proposal under the lock. `change` throws to refuse. */
  const mutate = <R>(id: string, change: (p: SkillProposal) => Promise<{ proposal: SkillProposal; result: R }> | { proposal: SkillProposal; result: R }): Promise<R> =>
    updateJson(file, fileSchema, [], async (cur) => {
      const p = cur.find((x) => x.id === id);
      if (p === undefined) throw new Error(`no skill proposal ${id}`);
      const { proposal, result } = await change(p);
      return { next: cur.map((x) => (x.id === id ? proposal : x)), result };
    });

  const filesDir = (id: string): string => join(layout(home).state, AGENT_FILES.skillProposalFiles, id);

  return {
    file,
    /** Where a proposal's reference files are. */
    filesDir,
    list: async (status?: SkillProposal['status']): Promise<SkillProposal[]> => (await read()).filter((p) => status === undefined || p.status === status),
    get: async (id: string): Promise<SkillProposal | undefined> => (await read()).find((p) => p.id === id),

    async propose(input: ProposeInput): Promise<SkillProposal> {
      const id = randomBytes(6).toString('hex');
      const files = input.files ?? [];
      const proposal = parse(
        skillProposalSchema,
        {
          id,
          name: input.name.trim().toLowerCase(),
          text: input.text.trim(),
          proposedBy: input.proposedBy,
          ...(input.description === undefined ? {} : { description: input.description }),
          ...(input.evidenceJob === undefined ? {} : { evidenceJob: input.evidenceJob }),
          ...(input.origin === undefined ? {} : { origin: input.origin }),
          ...(files.length === 0 ? {} : { files: files.map((f) => f.path) }),
          needsNewTools: [...(input.needsNewTools ?? [])],
          status: 'proposed',
        },
        'cannot propose skill',
      );
      for (const f of files) {
        const at = join(filesDir(id), parse(skillFilePath, f.path, 'cannot propose skill'));
        await mkdir(dirname(at), { recursive: true });
        await writeFile(at, f.text);
      }
      return updateJson(file, fileSchema, [], (cur) => ({ next: [...cur, proposal], result: proposal }));
    },

    /** Records a reviewer's verdict and the tier it ran on. The reviewer is never the proposer. A rejection closes the proposal. */
    review(id: string, verdict: 'approve' | 'reject', by: string, via: ReviewVia, notes = ''): Promise<SkillProposal> {
      return mutate(id, (p) => {
        if (p.status !== 'proposed') throw new Error(`proposal ${id} is already ${p.status}`);
        if (p.review !== undefined) throw new Error(`proposal ${id} was already reviewed by ${p.review.by}`);
        if (by === p.proposedBy) throw new Error(`${by} proposed ${p.name} and cannot review it`);
        const proposal = { ...p, status: verdict === 'reject' ? ('rejected' as const) : p.status, review: { by, verdict, notes, at: now().toISOString(), tier: via.tier, model: via.model, ...(via.verified === true ? { verified: true } : {}) } };
        return { proposal, result: proposal };
      });
    },

    /** The user's approval of the new tools a skill needs. Required before `accept` when `needsNewTools` is not empty. */
    approveByUser(id: string): Promise<SkillProposal> {
      return mutate(id, (p) => {
        if (p.status !== 'proposed') throw new Error(`proposal ${id} is already ${p.status}`);
        const proposal = p.userApproval === undefined ? { ...p, userApproval: { at: now().toISOString() } } : p;
        return { proposal, result: proposal };
      });
    },

    /** Notes which request for the user's yes is open for this proposal. */
    askedUser(id: string, approvalId: string): Promise<SkillProposal> {
      return mutate(id, (p) => ({ proposal: { ...p, approvalId }, result: { ...p, approvalId } }));
    },

    /** The user said no. It closes the proposal. */
    declineByUser(id: string): Promise<SkillProposal> {
      return mutate(id, (p) => {
        if (p.status !== 'proposed') throw new Error(`proposal ${id} is already ${p.status}`);
        const proposal = { ...p, status: 'rejected' as const };
        return { proposal, result: proposal };
      });
    },

    /** Writes the skill into the library once it is reviewed (and, if it needs new tools, approved by the user). */
    accept(id: string): Promise<LibrarySkill> {
      return mutate(id, async (p) => {
        const blocker = acceptBlocker(p);
        if (blocker !== undefined) throw new Error(blocker);
        const at = now().toISOString();
        const skill = await library.add(p, at, filesDir(p.id));
        return { proposal: { ...p, status: 'accepted' as const }, result: skill };
      });
    },
  };
}
export type Skills = ReturnType<typeof openSkills>;
