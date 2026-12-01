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
export const LAYERS = ['role', 'persona', 'job', 'helpers', 'team', 'safety', 'lessons', 'experience', 'hiring'] as const;
export type LayerName = (typeof LAYERS)[number];

const TITLES: Record<LayerName, string> = {
  role: 'Role',
  persona: 'Persona',
  job: 'Job context',
  helpers: "Earlier helpers' output",
  team: 'Team protocol',
  safety: 'Safety rules',
  lessons: 'Lessons from the user',
  experience: 'Prior experience',
  hiring: 'Hiring history',
};

/** Layers as text. `hiring` is for the planner only; leave it undefined for everyone else and its heading is omitted. */
export type Layers = Record<Exclude<LayerName, 'hiring'>, string> & { hiring?: string };

export const layerHeading = (n: LayerName): string => `# ${LAYERS.indexOf(n) + 1}. ${TITLES[n]}`;

export function assemblePrompt(layers: Layers): string {
  const parts = LAYERS.filter((n) => n !== 'hiring' || layers.hiring !== undefined).map((n) => `${layerHeading(n)}\n\n${(layers[n] ?? '').trim() === '' ? '(none)' : (layers[n] ?? '').trim()}`);
  return `${parts.join('\n\n')}\n\nBegin your assignment now.\n`;
}

/** Caps text at `max` characters and says so, so an agent knows when it is looking at a prefix. */
export const cap = (text: string, max: number): string => (text.length <= max ? text : `${text.slice(0, max)}\n[truncated: ${text.length - max} more characters in the file]`);

export const HELPER_OUTPUT_CAP = 4096;
const PLAN_CAP = 16 * 1024;

export const renderHelperOutputs = (outputs: readonly { id: string; text: string }[]): string =>
  outputs.map((o) => `## ${o.id}\n\n${cap(o.text.trim(), HELPER_OUTPUT_CAP)}`).join('\n\n');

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
    `Your working directory is your own git worktree: ${input.worktree}, on branch ${input.branch}. Work there.`,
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
