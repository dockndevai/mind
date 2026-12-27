import { needsUser, openAgents } from '@openclaw-mind/agents';
import type { LibrarySkill, SkillProposal } from '@openclaw-mind/contracts';
import { ASKED_IN_CHAT, openPolicy } from '@openclaw-mind/policy';
import { readHarnessConfig } from './files.js';
import type { AgentRunner } from './runner.js';
import { isTrusted, refText, type SkillDirectory, type SkillRef } from './skill-directory.js';
import { reviewSkillAuto } from './skill-review.js';

/** What happened to a skill that was asked for. Only `added` and `current` leave it ready to use. */
export type ImportResult =
  | { outcome: 'added'; skill: LibrarySkill; costUsd?: number }
  | { outcome: 'current'; skill: LibrarySkill }
  /** The reviewer said no, now or when this same content was last looked at. */
  | { outcome: 'rejected'; why: string; costUsd?: number }
  /** Only the user can let it in: `approvalId` is the open question, when one was asked. */
  | { outcome: 'needs_user'; why: string; proposal: SkillProposal; approvalId?: string }
  | { outcome: 'declined' };

export interface ImportDeps {
  home: string;
  directory: SkillDirectory;
  /** Runs the high tier's review. */
  runner: AgentRunner;
  /** Who asked for it: a job's id, the persona's id, or `user`. */
  by: string;
  now?: () => Date;
}

/** Why the user has to decide, for the question put to them. */
const whyUser = (p: SkillProposal): string => {
  const o = p.origin;
  const parts = [...(o?.trusted === false ? [`${o.source} is not a publisher you trust yet`] : []), ...(o !== undefined && o.warnings.length > 0 ? [`the security audit warns: ${o.warnings.join('; ')}`] : [])];
  return parts.join(', and ');
};

/** Reviews a filed proposal and, when the review passes, puts it in the library. */
async function reviewAndAccept(deps: ImportDeps, proposal: SkillProposal): Promise<ImportResult> {
  const { skills } = openAgents(deps.home, deps.now);
  let costUsd: number | undefined;
  if (proposal.review === undefined) {
    const r = await reviewSkillAuto(deps.home, proposal.id, { runner: deps.runner, ...(deps.now === undefined ? {} : { now: deps.now }) });
    costUsd = r.costUsd;
    if (r.proposal.status === 'rejected') return { outcome: 'rejected', why: r.proposal.review?.notes ?? '', ...(costUsd === undefined ? {} : { costUsd }) };
  }
  return { outcome: 'added', skill: await skills.accept(proposal.id), ...(costUsd === undefined ? {} : { costUsd }) };
}

/**
 * Brings one skill from the public directory into the library (ADR-0023): fetched at one commit, checked against the
 * trusted publishers and the security audit, reviewed on the high tier, then accepted. Asking for a skill the library
 * has in the same content does nothing, and new content becomes its next version. A skill that needs the user is filed
 * and left there: `addSkillWithUser` asks.
 */
export async function importSkill(deps: ImportDeps, ref: SkillRef): Promise<ImportResult> {
  const agents = openAgents(deps.home, deps.now);
  const got = await deps.directory.fetch(ref);
  const have = await agents.library.get(got.name);
  if (have !== undefined && have.origin?.source.toLowerCase() !== got.origin.source.toLowerCase()) {
    throw new Error(`the library already has a skill named ${got.name}, from ${have.origin?.source ?? 'your own agents'}. Remove that one first with \`mind skill remove ${got.name}\``);
  }
  if (have?.origin?.hash === got.origin.hash) return { outcome: 'current', skill: have };

  const same = (await agents.skills.list()).filter((p) => p.origin?.hash === got.origin.hash && p.origin.source === got.origin.source);
  const refused = same.find((p) => p.status === 'rejected' && p.review !== undefined);
  if (refused !== undefined) return { outcome: 'rejected', why: refused.review?.notes ?? '' };

  const trusted = isTrusted(got.origin.source, (await readHarnessConfig(deps.home)).skills.trusted);
  const open = same.find((p) => p.status === 'proposed' && p.origin?.trusted === trusted);
  const proposal = open ?? (await agents.skills.propose({ name: got.name, description: got.description, text: got.text, files: got.files, proposedBy: deps.by, origin: { ...got.origin, trusted } }));
  if (needsUser(proposal) && proposal.userApproval === undefined) return { outcome: 'needs_user', why: whyUser(proposal), proposal };
  return reviewAndAccept(deps, proposal);
}

/** An answer older than this no longer counts, as for any question asked in chat. */
const ANSWER_GOOD_MS = 60 * 60_000;

/**
 * The same for a skill the user asked an orchestrator for. One that needs the user files a request on the first call.
 * After the answer the next call goes on: a yes lets the review run, and the review can still refuse it.
 */
export async function addSkillWithUser(deps: ImportDeps, ref: SkillRef): Promise<ImportResult> {
  const now = deps.now ?? (() => new Date());
  const r = await importSkill(deps, ref);
  if (r.outcome !== 'needs_user') return r;
  const { skills } = openAgents(deps.home, deps.now);
  const approvals = await openPolicy(deps.home, { now }).approvals();
  const asked = r.proposal.approvalId === undefined ? undefined : await approvals.get(r.proposal.approvalId);
  if (asked?.status === 'pending') return { ...r, approvalId: asked.id };
  const fresh = asked?.resolvedAt !== undefined && now().getTime() - Date.parse(asked.resolvedAt) < ANSWER_GOOD_MS;
  if (fresh && asked.status === 'approved') return reviewAndAccept(deps, await skills.approveByUser(r.proposal.id));
  if (fresh && asked.status === 'denied') {
    await skills.declineByUser(r.proposal.id);
    return { outcome: 'declined' };
  }
  const approval = await approvals.request({ actor: 'persona', role: 'persona', action: `mind skill add ${refText(ref)}`, level: 2, rule: `${ASKED_IN_CHAT}skill-add`, reason: r.why });
  await skills.askedUser(r.proposal.id, approval.id);
  return { ...r, approvalId: approval.id };
}
