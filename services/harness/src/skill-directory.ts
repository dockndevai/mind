import { SKILL_REF, skillFilePath, skillName, type SkillOrigin } from '@openclaw-mind/contracts';
import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';

/** A skill in the public directory (skills.sh), by the GitHub repository it lives in and its name there. */
export interface SkillRef {
  source: string;
  skill: string;
}
export interface SkillHit extends SkillRef {
  installs: number;
}

/** A skill as MIND keeps it: text only, pinned to one commit. */
export interface FetchedSkill {
  /** Its name in MIND's library. */
  name: string;
  description: string;
  text: string;
  files: { path: string; text: string }[];
  origin: Omit<SkillOrigin, 'trusted'>;
}

/** The public skills directory. The real one is `createSkillDirectory` in the `mind` CLI, which is the
 * only place the `skills` package is loaded: OpenClaw will not pack an extension that has it inside. Tests pass their own. */
export interface SkillDirectory {
  search(query: string): Promise<SkillHit[]>;
  fetch(ref: SkillRef): Promise<FetchedSkill>;
}

export function parseSkillRef(text: string): SkillRef | undefined {
  const m = SKILL_REF.exec(text.trim());
  return m?.[1] === undefined || m[2] === undefined ? undefined : { source: m[1], skill: m[2] };
}
export const refText = (r: SkillRef): string => `${r.source}@${r.skill}`;

/** The name a skill gets in the library, or undefined when its own cannot be one. */
export function libraryName(skill: string): string | undefined {
  const name = skill.trim().toLowerCase().replace(/\s+/g, '-');
  return skillName.safeParse(name).success && name.length <= 64 ? name : undefined;
}

/** `owner` or `owner/repo` on the trusted list. GitHub names ignore case. */
export const isTrusted = (source: string, trusted: readonly string[]): boolean =>
  trusted.some((t) => {
    const [want, have] = [t.toLowerCase(), source.toLowerCase()];
    return want === have || (!want.includes('/') && have.startsWith(`${want}/`));
  });

/** Only prose and data come in. Scripts stay out: a job agent must not run code nobody on this machine chose. */
const TEXT_FILES = new Set(['.md', '.mdx', '.txt', '.json', '.yaml', '.yml', '.csv']);
const MAX_FILES = 120;
/** Large enough for the biggest skills of the trusted publishers, and small enough for one reviewer to read. */
const MAX_BYTES = 300 * 1024;

/** Reads a fetched skill's folder into what MIND keeps. Refuses one that is too large, rather than cutting it. */
export async function readSkillFolder(dir: string): Promise<{ text: string; files: FetchedSkill['files']; leftOut: string[] }> {
  const files: FetchedSkill['files'] = [];
  const leftOut: string[] = [];
  let text: string | undefined;
  let bytes = 0;
  const entries = (await readdir(dir, { recursive: true, withFileTypes: true })).filter((e) => !e.isDirectory());
  for (const e of entries) {
    const path = join(e.parentPath, e.name).slice(dir.length + 1).replaceAll('\\', '/');
    const isSkill = path === 'SKILL.md';
    if (!e.isFile() || (!isSkill && (!TEXT_FILES.has(extname(path).toLowerCase()) || !skillFilePath.safeParse(path).success))) {
      leftOut.push(path);
      continue;
    }
    const content = await readFile(join(e.parentPath, e.name), 'utf8');
    bytes += Buffer.byteLength(content);
    if (isSkill) text = content.replace(/\r\n/g, '\n').replace(/^---\n[\s\S]*?\n---\n/, '').trim();
    else files.push({ path, text: content });
  }
  if (text === undefined || text === '') throw new Error('it has no instructions in SKILL.md');
  if (files.length > MAX_FILES || bytes > MAX_BYTES) throw new Error(`it is too large to review: ${files.length + 1} files, ${Math.round(bytes / 1024)} KB (the limit is ${MAX_FILES} files and ${MAX_BYTES / 1024} KB)`);
  files.sort((a, b) => (a.path < b.path ? -1 : 1));
  return { text, files, leftOut: leftOut.sort() };
}

/** One hash over everything an agent would read, so the same content is recognised whatever commit it came from. */
export function skillHash(skill: Pick<FetchedSkill, 'description' | 'text' | 'files'>): string {
  const h = createHash('sha256');
  for (const part of [skill.description, skill.text, ...skill.files.flatMap((f) => [f.path, f.text])]) h.update(`${Buffer.byteLength(part)}\0${part}`);
  return h.digest('hex');
}

const RISKY = new Set(['medium', 'high', 'critical']);

/**
 * What the directory's security scanners warned about, from the service the `skills` command asks. It is a second pair
 * of eyes: when it does not answer or does not know the skill, the publisher check and the review still stand.
 */
export function auditWarnings(answer: unknown, skill: string): string[] {
  const row = typeof answer === 'object' && answer !== null ? (answer as Record<string, unknown>)[skill] : undefined;
  if (typeof row !== 'object' || row === null) return [];
  return Object.entries(row).flatMap(([scanner, v]) => {
    const { risk, alerts, status } = (v ?? {}) as { risk?: unknown; alerts?: unknown; status?: unknown };
    if (typeof risk === 'string' && RISKY.has(risk)) return [`${scanner}: ${risk} risk`];
    if (typeof alerts === 'number' && alerts > 0) return [`${scanner}: ${alerts} alert${alerts === 1 ? '' : 's'}`];
    return status === 'warn' || status === 'fail' ? [`${scanner}: ${status}`] : [];
  });
}
