import { PHASE_SPECS, PLAN_REVIEW_VERDICTS, jobSchema, teamManifestSchema, type AgentPhase, type Verdict } from '@openclaw-mind/contracts';
import { AgentsNeededError, parseAgentsNeeded } from '@openclaw-mind/agents';
import { readJsonFile } from '@openclaw-mind/memory';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { commitsAhead } from './git.js';

export interface CheckResult {
  ok: boolean;
  /** Exact items that are absent or empty. */
  missing: string[];
  /** For a verdict phase whose first line parsed. */
  verdict?: Verdict;
  /** The text after the verdict line. */
  critique?: string;
  /** The phase needed a verdict and did not get one. */
  noVerdict?: boolean;
  /** Agents whose output is missing, when it is not the phase's own agent. */
  blame?: string[];
}

const readOptional = (file: string): Promise<string | undefined> => readFile(file, 'utf8').catch(() => undefined);
const HEADING = /^(#{1,6})\s+(.*?)\s*#*\s*$/;
const normal = (s: string): string => s.replace(/[*_`:]/g, '').trim().toLowerCase();

/** The text under a heading, up to the next heading of the same or a higher level. Fenced code is not scanned for headings. */
export function sectionBody(markdown: string, name: string): string | undefined {
  const wanted = normal(name);
  let inFence = false;
  let level = 0;
  const body: string[] = [];
  for (const line of markdown.split('\n')) {
    if (line.trim().startsWith('```')) inFence = !inFence;
    const h = inFence ? null : HEADING.exec(line);
    if (level > 0) {
      if (h !== null && (h[1] ?? '').length <= level) break;
      body.push(line);
    } else if (h !== null && normal(h[2] ?? '') === wanted) level = (h[1] ?? '').length;
  }
  return level === 0 ? undefined : body.join('\n').trim();
}

export const missingSections = (markdown: string, names: readonly string[]): string[] =>
  names.filter((n) => (sectionBody(markdown, n) ?? '') === '').map((n) => `section "${n}"`);

/** The verdict on the first non-empty line of a review file, and the text after it. */
export function parseVerdict(markdown: string): { verdict: Verdict; critique: string } | undefined {
  const lines = markdown.split('\n');
  const at = lines.findIndex((l) => l.trim() !== '');
  const m = /^verdict:\s*([a-z-]+)\s*$/i.exec(lines[at]?.trim() ?? '');
  const verdict = m?.[1]?.toLowerCase();
  if (verdict === undefined || !(PLAN_REVIEW_VERDICTS as readonly string[]).includes(verdict)) return undefined;
  return { verdict: verdict as Verdict, critique: lines.slice(at + 1).join('\n').trim().slice(0, 4000) };
}

async function checkBuild(jobDir: string): Promise<CheckResult> {
  const missing: string[] = [];
  const blame: string[] = [];
  const team = await readJsonFile(join(jobDir, 'a2a', 'team.json'), teamManifestSchema.nullable(), null);
  for (const m of team?.members.filter((x) => x.role === 'helper') ?? []) {
    if (((await readOptional(join(jobDir, 'helpers', `${m.id}.md`))) ?? '').trim() === '') {
      missing.push(`helpers/${m.id}.md`);
      blame.push(m.id);
    }
  }
  const job = await readJsonFile(join(jobDir, 'job.json'), jobSchema.nullable(), null);
  const builder = job?.agents.find((a) => a.role === 'builder');
  if (job !== null && builder !== undefined && (await commitsAhead(builder.worktree, job.baseRef)) === 0) {
    missing.push(`a commit on ${builder.branch}`);
    blame.push(builder.id);
  }
  return { ok: missing.length === 0, missing, ...(blame.length > 0 ? { blame } : {}) };
}

/**
 * Checks a phase's deliverable by shape (ADR-0011): required sections exist and are not empty, a verdict
 * starts the file, every hired helper left its notes. It judges nothing about quality.
 */
export async function check(jobDir: string, phase: AgentPhase): Promise<CheckResult> {
  const spec = PHASE_SPECS[phase];
  if (spec.deliverable === null) return checkBuild(jobDir);
  const text = await readOptional(join(jobDir, spec.deliverable));
  if (text === undefined || text.trim() === '') return { ok: false, missing: [spec.deliverable], ...(spec.verdict ? { noVerdict: true } : {}) };
  if (spec.verdict) {
    const parsed = parseVerdict(text);
    return parsed === undefined
      ? { ok: false, missing: [`${spec.deliverable}: first line must be "verdict: pass", "verdict: fail" or "verdict: need-human"`], noVerdict: true }
      : { ok: true, missing: [], verdict: parsed.verdict, critique: parsed.critique };
  }
  const missing = missingSections(text, spec.sections).map((s) => `${spec.deliverable}: ${s}`);
  if (phase === 'plan' && !missing.some((m) => m.endsWith('"Agents needed"'))) {
    try {
      parseAgentsNeeded(text);
    } catch (e) {
      if (!(e instanceof AgentsNeededError)) throw e;
      missing.push(...e.problems.map((p) => `${spec.deliverable}: Agents needed: ${p}`));
    }
  }
  return { ok: missing.length === 0, missing };
}
