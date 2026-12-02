import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { openAgents, renderSeatDecisions } from '@openclaw-mind/agents';
import { createClaudeRunner, reviewSkillAuto, type AgentRunner } from '@openclaw-mind/harness';
import { CONFIG_FILE_NAME, jobId, skillName, TIERS } from '@openclaw-mind/contracts';
import { z } from 'zod';

/** Parses a tool's input at the boundary. The message names every bad field so the model can fix its call. */
export function parseInput<S extends z.ZodType>(schema: S, input: unknown): z.output<S> {
  const parsed = schema.safeParse(input);
  if (parsed.success) return parsed.data;
  throw new Error(`Invalid input: ${parsed.error.issues.map((i) => `${i.path.join('.') || '(input)'}: ${i.message}`).join('; ')}`);
}

const text = (max: number) => z.string().trim().min(1).max(max);

export const noInput = z.object({}).strict();
export const moveInInput = z
  .object({ name: text(60), role: text(200), skills: z.array(text(64)).max(20), tier: z.enum(TIERS).optional() })
  .strict();
export const proposeInput = z.object({ name: skillName, text: text(20_000), evidenceJob: jobId }).strict();
/** The proposal and nothing else. The model, tier and verdict come from the review run, never from the caller. */
export const reviewInput = z.object({ proposal: text(64) }).strict();
export const hirePreviewInput = z.object({ planText: text(50_000) }).strict();

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;

const personaIdView = z.object({ answers: z.object({ persona: z.object({ id: z.string().min(1) }) }) });

/** The persona's id from `<MIND home>/mind.config.json`. A skill proposal is filed under it, so a reviewer is never the proposer. */
export async function personaId(home: string): Promise<string> {
  const where = join(home, CONFIG_FILE_NAME);
  const raw = await readFile(where, 'utf8').catch((e: NodeJS.ErrnoException) => {
    throw new Error(e.code === 'ENOENT' ? `No ${CONFIG_FILE_NAME} in ${home}. Run \`mind setup\`.` : `Cannot read ${where}: ${e.message}`);
  });
  const parsed = personaIdView.safeParse(JSON.parse(raw));
  if (!parsed.success) throw new Error(`${where} has no persona id. Run \`mind setup\`.`);
  return parsed.data.answers.persona.id;
}

export async function residents(home: string, input: unknown) {
  parseInput(noInput, input);
  const rows = (await openAgents(home).roster.list()).map((r) => ({ id: r.id, name: r.name, role: r.role, tier: r.tier, skills: r.skills, equipped: r.equipped }));
  return { residents: rows, message: rows.length === 0 ? 'Nobody lives here yet.' : `${plural(rows.length, 'resident')}.` };
}

export async function moveIn(home: string, input: unknown) {
  const { name, role, skills, tier } = parseInput(moveInInput, input);
  const r = await openAgents(home).roster.moveIn({ name, role, skills, ...(tier === undefined ? {} : { tier }) });
  return {
    resident: { id: r.id, name: r.name, role: r.role, tier: r.tier, skills: r.skills },
    message: `${r.name} moved in as ${r.id} (${r.role}, tier ${r.tier}). Only the user moves a resident out.`,
  };
}

export async function proposeSkill(home: string, input: unknown) {
  const { name, text, evidenceJob } = parseInput(proposeInput, input);
  const p = await openAgents(home).skills.propose({ name, text, evidenceJob, proposedBy: await personaId(home) });
  return {
    proposal: p.id,
    message: `Proposed skill ${p.name} as ${p.id}, from job ${p.evidenceJob}. A different agent must review it, then the user accepts it. You cannot accept it yourself.`,
  };
}

/**
 * Reviews a skill proposal on the high tier and records the verdict. `runner` is the harness's Claude Code runner;
 * tests pass a stub. Accepting stays with the user.
 */
export async function reviewSkill(home: string, input: unknown, runner: AgentRunner = createClaudeRunner()) {
  const { proposal } = parseInput(reviewInput, input);
  const r = await reviewSkillAuto(home, proposal, { runner });
  const review = r.proposal.review;
  return {
    proposal: r.proposal.id,
    verdict: review?.verdict,
    tier: r.tier,
    model: r.model,
    notes: review?.notes ?? '',
    message:
      review?.verdict === 'approve'
        ? `Approved ${r.proposal.name} on the ${r.tier} tier (${r.model}). Only the user can accept it, with \`mind skill accept ${r.proposal.id}\`.`
        : `Rejected ${r.proposal.name} on the ${r.tier} tier (${r.model}). The proposal is closed. Propose a revised skill to try again.`,
  };
}

export async function skills(home: string, input: unknown) {
  parseInput(noInput, input);
  const agents = openAgents(home);
  const [library, proposals, flagged] = await Promise.all([agents.library.list(), agents.skills.list('proposed'), agents.flagFailingSkills()]);
  return {
    library: library.map((s) => ({ name: s.name, version: s.version, acceptedAt: s.acceptedAt.slice(0, 10) })),
    proposals: proposals.map((p) => ({
      id: p.id,
      name: p.name,
      proposedBy: p.proposedBy,
      evidenceJob: p.evidenceJob,
      review: p.review === undefined ? 'awaiting review' : `${p.review.verdict} by ${p.review.by}`,
      needsNewTools: p.needsNewTools,
      userApproved: p.userApproval !== undefined,
    })),
    flagged: flagged.map((f) => ({ name: f.name, failed: f.failed, total: f.total, equippedBy: f.equippedBy })),
    message: `${plural(library.length, 'skill')} in the library, ${plural(proposals.length, 'proposal')} pending, ${flagged.length} flagged for failing.`,
  };
}

export async function hirePreview(home: string, input: unknown) {
  const { planText } = parseInput(hirePreviewInput, input);
  const { decisions } = await openAgents(home).previewHire(planText);
  return {
    seats: decisions.map((d) => ({ seat: d.seat.id, filledBy: d.agent.id, resident: d.agent.kind === 'resident', reason: d.reason })),
    message: decisions.length === 0 ? 'The plan needs no helpers.' : renderSeatDecisions(decisions),
  };
}
