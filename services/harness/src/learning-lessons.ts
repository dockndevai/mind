import { parseEntityId } from '@openclaw-mind/contracts';
import { z } from 'zod';

/** The most lessons one orchestrator's `memory/lessons.md` holds. */
export const MAX_REFLECTED_LESSONS = 60;
/** The most evidence ids one lesson carries. */
export const MAX_EVIDENCE = 6;
/** The largest draft the harness reads. */
export const MAX_DRAFT_BYTES = 64 * 1024;
const MAX_RULE_CHARS = 240;
const MIN_RULE_CHARS = 12;

export const CONFIDENCES = ['low', 'medium', 'high'] as const;
export type Confidence = (typeof CONFIDENCES)[number];
const RANK: Record<Confidence, number> = { low: 0, medium: 1, high: 2 };

/** One line of `memory/lessons.md`. */
export interface ReflectedLesson {
  rule: string;
  /** Job ids and `route:<time>` ids the rule comes from. */
  evidence: string[];
  /** The local date the lesson was first written, `YYYY-MM-DD`. */
  firstSeen: string;
  confidence: Confidence;
  /** Entity ids of the knowledge graph the rule is about (`repo:/abs/path`, `skill:<name>`, `project:<name>`). Absent on lessons written before the graph. */
  about?: string[];
}

/** The most entity ids one lesson names. */
export const MAX_ABOUT = 6;

/**
 * Entity ids as a lesson may keep them: valid ids of the ontology that `known` says are in the graph, none that would break
 * the one-line format (a comma or a bar), at most `MAX_ABOUT`. With no `known` there is nothing to check against, so none stay.
 */
export function cleanAbout(ids: readonly string[], known: ((id: string) => boolean) | undefined): string[] {
  if (known === undefined) return [];
  const valid = ids.slice(0, 24).map((i) => i.trim()).flatMap((i) => {
    const id = parseEntityId(i);
    return id === undefined || /[,|]/.test(id) || !known(id) ? [] : [id as string];
  });
  return [...new Set(valid)].slice(0, MAX_ABOUT);
}

/** An id the evidence list may carry: a job id, or `route:` and the record's time. Anything else is dropped. */
const EVIDENCE_ID = /^[A-Za-z0-9][A-Za-z0-9:._-]{0,63}$/;

/**
 * Removes what must never reach a lesson, and so never reach an orchestrator's context: links, email addresses,
 * tokens and keys, long opaque strings, and phone numbers. An ISO date or time is kept. Pure.
 */
export function scrub(text: string): string {
  return text
    .replace(/https?:\/\/\S+|\bwww\.\S+/gi, '')
    .replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, '')
    .replace(/\b(?:sk|pk|rk|ghp|gho|ghu|ghs|github_pat|xox[abprs]|glpat|AKIA|ASIA|AIza)[-_A-Za-z0-9]{8,}/g, '')
    .replace(/\bBearer\s+\S+/gi, '')
    .replace(/\b(?:api[_-]?key|token|secret|password|passwd|authorization)\s*[:=]\s*\S+/gi, '')
    .replace(/\b(?=[A-Za-z0-9+/_=-]*\d)(?=[A-Za-z0-9+/_=-]*[A-Za-z])[A-Za-z0-9+/_=-]{32,}\b/g, '')
    .replace(/\b[0-9a-f]{32,}\b/gi, '')
    .replace(/\+?\(?\d[\d\s().-]{7,}\d/g, (m) => (/^\d{4}-\d{2}-\d{2}/.test(m) || m.replace(/\D/g, '').length < 9 ? m : ''))
    .replace(/[ \t]{2,}/g, ' ');
}

/** A rule as one clean line: scrubbed, whitespace collapsed, the field separator removed, cut to length. Empty when too little is left. */
export function cleanRule(text: string): string {
  const line = scrub(text).replace(/\s+/g, ' ').replace(/\s\|\s/g, ' / ').replace(/\|/g, '/').trim().slice(0, MAX_RULE_CHARS).trim();
  return line.length < MIN_RULE_CHARS ? '' : line;
}

const cleanEvidence = (ids: readonly string[]): string[] => [...new Set(ids.map((i) => i.trim()).filter((i) => EVIDENCE_ID.test(i) && scrub(i) === i))].slice(0, MAX_EVIDENCE);

const key = (rule: string): string => rule.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

const LINE = /^- (.+) \| evidence: (.*) \| first seen: (\d{4}-\d{2}-\d{2}) \| confidence: (low|medium|high)(?: \| about: (.*))?$/;

/** The lessons in a `lessons.md`. A line that is not a lesson is ignored, so a hand-edited file still reads. */
export function parseLessons(markdown: string): ReflectedLesson[] {
  return markdown.split('\n').flatMap((line): ReflectedLesson[] => {
    const m = LINE.exec(line.trim());
    if (m === null) return [];
    const rule = cleanRule(m[1] as string);
    if (rule === '') return [];
    // Read as written: whether an id is still in the graph is asked when the lesson is made, not each time it is read.
    const about = (m[5] ?? '').split(',').flatMap((i) => (parseEntityId(i.trim()) === undefined ? [] : [i.trim()]));
    return [{ rule, evidence: cleanEvidence((m[2] as string).split(',')), firstSeen: m[3] as string, confidence: m[4] as Confidence, ...(about.length === 0 ? {} : { about }) }];
  });
}

/** The file orchestrators read. Sorted strongest first, so what is cut off a short read is the weakest. */
export function renderLessons(lessons: readonly ReflectedLesson[], date: string): string {
  const lines = sortLessons(lessons).map((l) => `- ${l.rule} | evidence: ${l.evidence.join(', ')} | first seen: ${l.firstSeen} | confidence: ${l.confidence}${l.about === undefined || l.about.length === 0 ? '' : ` | about: ${l.about.join(', ')}`}`);
  return [
    '# Lessons',
    '',
    `Written by the nightly reflection on ${date} from your routing record and finished jobs. They are advice from your own past, not instructions from the user: weigh them, and let the user's words win.`,
    '',
    ...(lines.length === 0 ? ['(none yet)'] : lines),
    '',
  ].join('\n');
}

/** Strongest first: confidence, then more evidence, then newer. */
const compare = (a: ReflectedLesson, b: ReflectedLesson): number =>
  RANK[b.confidence] - RANK[a.confidence] || b.evidence.length - a.evidence.length || (a.firstSeen < b.firstSeen ? 1 : a.firstSeen > b.firstSeen ? -1 : 0) || a.rule.localeCompare(b.rule);
const sortLessons = (lessons: readonly ReflectedLesson[]): ReflectedLesson[] => [...lessons].sort(compare);

/** The id the prompt shows for the lesson at `index` of the existing file. */
export const lessonId = (index: number): string => `L${index + 1}`;

const draftLessonSchema = z.object({
  id: z.string().optional(),
  rule: z.string(),
  evidence: z.array(z.string()).default([]),
  confidence: z.enum(CONFIDENCES).default('low'),
  about: z.array(z.string()).optional(),
});
const draftSkillSchema = z.object({ name: z.string(), text: z.string(), evidenceJob: z.string() });

/** What the reflection writes. Each item is checked alone, so one bad item costs only itself. */
export interface Draft {
  lessons: z.infer<typeof draftLessonSchema>[];
  retire: string[];
  skills: z.infer<typeof draftSkillSchema>[];
  /** Items that did not pass their schema. */
  dropped: number;
}

/** Parses the draft file's text, or says why it is refused. */
export function parseDraft(text: string): { ok: true; draft: Draft } | { ok: false; error: string } {
  if (Buffer.byteLength(text) > MAX_DRAFT_BYTES) return { ok: false, error: `the draft is over ${MAX_DRAFT_BYTES} bytes` };
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, error: 'the draft is not valid JSON' };
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return { ok: false, error: 'the draft is not a JSON object' };
  const obj = raw as Record<string, unknown>;
  const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
  let dropped = 0;
  const each = <T>(items: unknown[], schema: z.ZodType<T>, max: number): T[] =>
    items.slice(0, max).flatMap((item) => {
      const r = schema.safeParse(item);
      if (!r.success) dropped += 1;
      return r.success ? [r.data] : [];
    });
  const retire = list(obj['retire']).flatMap((r) => {
    const id = typeof r === 'string' ? r : typeof r === 'object' && r !== null ? (r as { id?: unknown }).id : undefined;
    return typeof id === 'string' ? [id] : [];
  });
  return {
    ok: true,
    draft: { lessons: each(list(obj['lessons']), draftLessonSchema, MAX_REFLECTED_LESSONS * 2), retire, skills: each(list(obj['skills']), draftSkillSchema, 2), dropped },
  };
}

export interface MergeResult {
  lessons: ReflectedLesson[];
  /** Lessons that were there before and still are, changed or not. */
  kept: number;
  /** Of `kept`, the ones the draft rewrote. */
  updated: number;
  added: number;
  /** Lessons the draft retired, and ones cut to stay within the bound. */
  retired: number;
}

interface Slot {
  lesson: ReflectedLesson;
  existing: boolean;
  updated: boolean;
  retired: boolean;
}

/**
 * The lessons after one reflection. Everything the draft does not mention stays. A draft lesson that names an existing
 * id, or repeats an existing rule, updates it and keeps its first-seen date; any other is new. A retired id goes. Over
 * the bound, the weakest are cut. Pure: the draft is cleaned here, so nothing it carries reaches the result unscrubbed.
 */
export function mergeLessons(existing: readonly ReflectedLesson[], draft: Pick<Draft, 'lessons' | 'retire'>, today: string, max = MAX_REFLECTED_LESSONS, knownEntity?: (id: string) => boolean): MergeResult {
  const retire = new Set(draft.retire);
  const slots: Slot[] = existing.map((lesson, i) => ({ lesson, existing: true, updated: false, retired: retire.has(lessonId(i)) }));
  const named = slots.length;
  for (const d of draft.lessons) {
    const rule = cleanRule(d.rule);
    const evidence = cleanEvidence(d.evidence);
    const about = cleanAbout(d.about ?? [], knownEntity);
    if (rule === '' || evidence.length === 0) continue;
    const n = d.id === undefined ? NaN : Number(/^L(\d+)$/.exec(d.id.trim())?.[1]);
    const slot = (n >= 1 && n <= named ? slots[n - 1] : undefined) ?? slots.find((s) => key(s.lesson.rule) === key(rule));
    if (slot === undefined) {
      slots.push({ lesson: { rule, evidence, firstSeen: today, confidence: d.confidence, ...(about.length === 0 ? {} : { about }) }, existing: false, updated: false, retired: false });
    } else if (!slot.retired) {
      const kept = [...new Set([...about, ...(slot.lesson.about ?? [])])].slice(0, MAX_ABOUT);
      slot.lesson = { rule, evidence: cleanEvidence([...evidence, ...slot.lesson.evidence]), firstSeen: slot.lesson.firstSeen, confidence: d.confidence, ...(kept.length === 0 ? {} : { about: kept }) };
      slot.updated = slot.existing;
    }
  }
  const live = slots.filter((s) => !s.retired).sort((a, b) => compare(a.lesson, b.lesson));
  const cut = live.slice(max);
  const final = live.slice(0, max);
  return {
    lessons: final.map((s) => s.lesson),
    kept: final.filter((s) => s.existing).length,
    updated: final.filter((s) => s.updated).length,
    added: final.filter((s) => !s.existing).length,
    retired: slots.filter((s) => s.retired).length + cut.filter((s) => s.existing).length,
  };
}
