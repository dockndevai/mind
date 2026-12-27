import { PHASE_SPECS, type AgentPhase, type AgentRecord, type Job } from '@openclaw-mind/contracts';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

/** ARCHITECTURE: Rules every job agent works under. Written into every prompt, and partly enforced by the runner. */
export const SAFETY_RULES = [
  '- You may comment on issues and pull requests, open pull requests, push branches, and message teammates. In this environment pushing is blocked, so commit to your branch and stop there.',
  '- Never merge or close a pull request. Never force-push. Never deploy. Never change production data.',
  '- Never delete files outside your worktree, and never delete branches, worktrees, or another agent\'s output.',
  '- Never widen your own assignment. If the job needs more than you were given, say so in your deliverable.',
  '- Never edit job.json, notes.md, or any file in agents/ or logs/. The harness owns them.',
  '- Reversible work proceeds without asking. Anything irreversible goes to the user through the harness.',
].join('\n');

/** The layers of an agent's instructions, in the order the agent reads them (ARCHITECTURE: What an agent is started with). */
export const LAYERS = ['role', 'persona', 'job', 'brief', 'earlier', 'others', 'skills', 'helpers', 'team', 'safety', 'lessons', 'experience', 'past', 'hiring'] as const;
export type LayerName = (typeof LAYERS)[number];

const TITLES: Record<LayerName, string> = {
  role: 'Role',
  persona: 'Persona',
  job: 'Job context',
  brief: "The orchestrator's brief, written from the user's conversation",
  earlier: 'Earlier work on this project',
  others: 'Other work in this repository',
  skills: 'Skills',
  helpers: "Earlier helpers' output",
  team: 'Team protocol',
  safety: 'Safety rules',
  lessons: 'Lessons from the user',
  experience: 'Prior experience',
  past: 'What stopped earlier jobs here',
  hiring: 'Hiring history',
};

/**
 * Layers that exist only when there is something to say, so an agent without one has no empty heading: `brief` when the
 * job has one, `earlier` when the orchestrator has notes on the project, `others` when other jobs share the repository (planner, plan reviewer and builder), `skills` when the agent has any, `past` for the planner and the builder when earlier jobs had
 * problems or taught lessons, `hiring` for the planner.
 */
const OPTIONAL = ['brief', 'earlier', 'others', 'skills', 'past', 'hiring'] as const;
type Optional = (typeof OPTIONAL)[number];

/** Layers as text. Leave an optional one undefined and its heading is omitted. */
export type Layers = Record<Exclude<LayerName, Optional>, string> & { [K in Optional]?: string };

/** Headings number the layers an agent has, in order. */
export const layerHeading = (n: LayerName, present: readonly LayerName[] = LAYERS): string => `# ${present.indexOf(n) + 1}. ${TITLES[n]}`;

export function assemblePrompt(layers: Layers): string {
  const present = LAYERS.filter((n) => !(OPTIONAL as readonly string[]).includes(n) || layers[n as Optional] !== undefined);
  const parts = present.map((n) => `${layerHeading(n, present)}\n\n${(layers[n] ?? '').trim() === '' ? '(none)' : (layers[n] ?? '').trim()}`);
  return `${parts.join('\n\n')}\n\nBegin your assignment now.\n`;
}

/** Caps text at `max` characters and says so, so an agent knows when it is looking at a prefix. */
export const cap = (text: string, max: number): string => (text.length <= max ? text : `${text.slice(0, max)}\n[truncated: ${text.length - max} more characters in the file]`);

/** Longest brief shown in full. A longer one shows its start and its end, where the newest update is. */
export const BRIEF_CAP = 32 * 1024;
export const HELPER_OUTPUT_CAP = 4096;
const PLAN_CAP = 16 * 1024;

export const renderHelperOutputs = (outputs: readonly { id: string; text: string }[]): string =>
  outputs.map((o) => `## ${o.id}\n\n${cap(o.text.trim(), HELPER_OUTPUT_CAP)}`).join('\n\n');

/** The brief layer: what the orchestrator wrote from the user's conversation, and where to find it again. */
export function renderBrief(text: string, file: string): string {
  const body = text.trim();
  const shown = body.length <= BRIEF_CAP ? body : `${body.slice(0, BRIEF_CAP / 4)}\n[truncated: ${body.length - BRIEF_CAP} characters from the middle. The whole brief is in ${file}.]\n${body.slice(-(BRIEF_CAP * 3) / 4)}`;
  return [
    'The orchestrator wrote this brief from its conversation with the user. It holds more of what the user wants than the job title does: follow it, and say in your deliverable where the code or the plan cannot.',
    `It is kept at ${file}, and gains an "Update" section when the user says more. An update is also posted to the team discussion when the job has a team. Read the file again before you hand over.`,
    '',
    shown,
  ].join('\n');
}

/** The brief's dated "Update" sections written after `since`, as they stand in the file. */
export function briefUpdatesSince(text: string, since: string): string {
  return text
    .split(/^(?=## Update \S+$)/m)
    .filter((s) => Date.parse(/^## Update (\S+)$/m.exec(s)?.[1] ?? '') > Date.parse(since) && s.startsWith('## Update '))
    .map((s) => s.trim())
    .join('\n\n');
}

/** What a resumed agent is told about the brief: its session holds the instructions from before these updates. */
export const renderBriefNews = (updates: string, file: string): string =>
  `The brief gained this since you last started. It is newer than your instructions and the plan, so follow it where they differ. The whole brief is in ${file}.\n\n${updates}`;

export interface JobContextInput {
  job: Job;
  agent: Pick<AgentRecord, 'id' | 'role' | 'kind' | 'phase' | 'attempts'>;
  jobDir: string;
  worktree: string;
  branch: string;
  /** Files in the job directory this agent writes. */
  deliverables: readonly string[];
  planText?: string;
  /** Extra lines for the job layer, such as where an earlier attempt was archived. */
  notes?: readonly string[];
  builderBranch?: string;
}

function deliverableLines(input: JobContextInput): string[] {
  const { agent, deliverables } = input;
  if (agent.kind === 'helper') return [`Write your notes to ${deliverables[0] ?? '(unset)'}. The builder and the reviewer read them. The harness checks that the file exists and is not empty.`];
  const spec = PHASE_SPECS[agent.phase as AgentPhase];
  if (spec.deliverable === null) return ['Commit your work to your branch. The harness checks the branch has at least one commit beyond the base, and that every helper left its notes.'];
  const file = deliverables[0] ?? join(input.jobDir, spec.deliverable);
  return [
    `Write your deliverable to ${file}. The harness checks its shape before the job can move on.`,
    ...(spec.verdict ? [`The first line of the file must be exactly one of: verdict: pass, verdict: fail, verdict: need-human. Put your reasoning after it.`] : []),
    ...(spec.sections.length > 0 ? [`It needs these Markdown sections, each with text under it: ${spec.sections.map((s) => `"## ${s}"`).join(', ')}.`] : []),
  ];
}

/** The job layer: who you are, where you work, what to produce, and what came before. Pure text from the job's state. */
export function renderJobContext(input: JobContextInput): string {
  const { job, agent } = input;
  const lines = [
    `Job ${job.id}: ${job.title}`,
    `Type ${job.type}, project ${job.project}${job.issue === undefined ? '' : `, issue ${job.issue}`}${job.tags.length > 0 ? `, tags ${job.tags.join(',')}` : ''}.`,
    `You are ${agent.id} (${agent.role}) in phase ${agent.phase}, attempt ${agent.attempts}.`,
    `Repository: ${job.repo}, base commit ${job.baseRef}.`,
    job.checkout === undefined
      ? `Your working directory is your own git worktree: ${input.worktree}, on branch ${input.branch}. Work there.`
      : `Your working directory is the project's own checkout: ${input.worktree}, on branch ${input.branch}, which the user works in too. Work there, commit on ${input.branch}, and never switch or create branches. Where your role says worktree, it means this checkout. No other agent of the job works in it while you do.`,
    `The job directory is ${input.jobDir}. Deliverables and messages live there.`,
    'Run shell commands one at a time, each on its own. A command line that chains several with ; or && or adds echo or redirects is refused as a whole when any part of it is not allowed, and you will not see its output.',
    '',
    ...deliverableLines(input),
  ];
  if (input.builderBranch !== undefined) {
    lines.push(
      '',
      `The change is on branch ${input.builderBranch}. Your worktree already starts from its latest commit, so the code is in front of you: run the test commands there directly. Do not check out or switch branches.`,
      `See the change with: git diff ${job.baseRef}...${input.builderBranch}`,
    );
  }
  if (job.feedback !== undefined && job.feedback.trim() !== '') lines.push('', 'Feedback to address:', '', cap(job.feedback.trim(), 4000));
  if (input.notes !== undefined && input.notes.length > 0) lines.push('', ...input.notes);
  if (input.planText !== undefined) lines.push('', `## The plan (${join(input.jobDir, 'plan.md')})`, '', cap(input.planText.trim(), PLAN_CAP));
  return lines.join('\n');
}

/** A role template from `templates/roles/<role>.md`. Helpers have none of their own and use the hire template instead. */
export async function readRoleTemplate(rolesDir: string, role: string): Promise<string> {
  try {
    return await readFile(join(rolesDir, `${role}.md`), 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') throw new Error(`no role template for "${role}" in ${rolesDir}`);
    throw e;
  }
}
