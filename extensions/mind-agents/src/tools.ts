import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { openAgents, renderSeatDecisions, skillDescription } from '@openclaw-mind/agents';
import { addSkillWithUser, createClaudeRunner, isTrusted, parseSkillRef, readHarnessConfig, refText, reviewSkillAuto, type AgentRunner, type FetchedSkill, type SkillDirectory, type SkillHit } from '@openclaw-mind/harness';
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
export const findInput = z.object({ words: text(80) }).strict();
export const addInput = z.object({ skill: text(200) }).strict();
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
  const [library, proposals, flagged, cfg] = await Promise.all([agents.library.list(), agents.skills.list('proposed'), agents.flagFailingSkills(), readHarnessConfig(home)]);
  return {
    library: library.map((s) => ({ name: s.name, version: s.version, acceptedAt: s.acceptedAt.slice(0, 10), about: skillDescription(s).slice(0, 200), ...(s.origin === undefined ? {} : { from: s.origin.source }) })),
    proposals: proposals.map((p) => ({
      id: p.id,
      name: p.name,
      proposedBy: p.proposedBy,
      ...(p.origin === undefined ? { evidenceJob: p.evidenceJob } : { from: p.origin.source }),
      review: p.review === undefined ? 'awaiting review' : `${p.review.verdict} by ${p.review.by}`,
      needsNewTools: p.needsNewTools,
      userApproved: p.userApproval !== undefined,
    })),
    flagged: flagged.map((f) => ({ name: f.name, failed: f.failed, total: f.total, equippedBy: f.equippedBy })),
    message: `${plural(library.length, 'skill')} in the library, ${plural(proposals.length, 'proposal')} pending, ${flagged.length} flagged for failing. ${cfg.skills.autoAdd ? 'A job adds the default skills and the ones its plan asks for by itself when its build starts, from trusted publishers and after a review, so an empty library is fine.' : 'Jobs use only what is in the library, because skills.autoAdd is off.'}`,
  };
}

/** The public directory, asked through the `mind` CLI that setup keeps in MIND home. The arguments are a fixed array, and `--` keeps the words from being read as options. */
export function cliSkillDirectory(home: string, cli = join(home, 'runtime', 'main.js')): SkillDirectory {
  const ask = async (args: string[]): Promise<unknown> => {
    const { stdout } = await promisify(execFile)(process.execPath, [cli, 'skill', ...args], { timeout: 180_000, maxBuffer: 8 * 1024 * 1024 }).catch((e: Error & { stderr?: string }) => {
      throw new Error(e.stderr?.trim().split('\n').at(-1) || e.message);
    });
    return JSON.parse(stdout);
  };
  return {
    search: async (words) => (await ask(['find', '--json', '--home', home, '--', words])) as SkillHit[],
    fetch: async (ref) => (await ask(['fetch', '--home', home, '--', refText(ref)])) as FetchedSkill,
  };
}

/** Searches the public skills directory. The user's trusted publishers come first. */
export async function findSkills(home: string, input: unknown, directory: SkillDirectory = cliSkillDirectory(home)) {
  const { words } = parseInput(findInput, input);
  const [hits, cfg] = await Promise.all([directory.search(words), readHarnessConfig(home)]);
  const found = hits.map((h) => ({ skill: refText(h), installs: h.installs, trusted: isTrusted(h.source, cfg.skills.trusted) })).sort((a, b) => Number(b.trusted) - Number(a.trusted) || b.installs - a.installs);
  return { skills: found.slice(0, 10), message: found.length === 0 ? 'Nothing found. Try one or two other words.' : `${plural(found.length, 'skill')} found. Add one with mind_skill_add. Install counts can be faked, so prefer a trusted one.` };
}

/** Adds a skill from the public directory after the high tier's review, and after the user's yes where one is needed (ADR-0023). */
export async function addSkill(home: string, input: unknown, deps: { directory?: SkillDirectory; runner?: AgentRunner; now?: () => Date } = {}) {
  const ref = parseSkillRef(parseInput(addInput, input).skill);
  if (ref === undefined) throw new Error('Invalid input: skill: write it as owner/repo@skill, as mind_skill_find gives it');
  const r = await addSkillWithUser({ home, directory: deps.directory ?? cliSkillDirectory(home), runner: deps.runner ?? createClaudeRunner(), by: await personaId(home), ...(deps.now === undefined ? {} : { now: deps.now }) }, ref);
  switch (r.outcome) {
    case 'added':
      return { outcome: r.outcome, skill: r.skill.name, message: `Added ${r.skill.name} v${r.skill.version}. The review passed${r.costUsd === undefined ? '' : ` and cost $${r.costUsd.toFixed(2)}`}. Agents of later jobs can use it.` };
    case 'current':
      return { outcome: r.outcome, skill: r.skill.name, message: `The library already has the latest ${r.skill.name}.` };
    case 'rejected':
      return { outcome: r.outcome, message: `Not added: the reviewer refused it. ${r.why}` };
    case 'declined':
      return { outcome: r.outcome, message: 'The user said no, so it was not added.' };
    case 'needs_user':
      return { outcome: r.outcome, approvalId: r.approvalId, message: `Not added yet: ${r.why}. Tell the user that and ask for a yes or no. On their answer call mind_approval_answer with ${r.approvalId}, and after a yes call mind_skill_add again.` };
  }
}

export async function hirePreview(home: string, input: unknown) {
  const { planText } = parseInput(hirePreviewInput, input);
  const { decisions } = await openAgents(home).previewHire(planText);
  return {
    seats: decisions.map((d) => ({ seat: d.seat.id, filledBy: d.agent.id, resident: d.agent.kind === 'resident', reason: d.reason })),
    message: decisions.length === 0 ? 'The plan needs no helpers.' : renderSeatDecisions(decisions),
  };
}
