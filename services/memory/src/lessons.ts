import { lessonsFileSchema, MAX_LESSONS, MEMORY_FILES, type Lesson } from '@openclaw-mind/contracts';
import { join } from 'node:path';
import { readJsonFile, writeJsonAtomic } from './files.js';

const clean = (text: string): string => text.trim().replace(/\s+/g, ' ');
const key = (text: string): string => clean(text).toLowerCase();

export interface LearnResult {
  lesson: Lesson;
  /** False when the lesson was already known and only moved to the front. */
  created: boolean;
}

/** Pure: the list after learning `text`. A repeat moves to the front and keeps its `shownAt`. */
export function withLesson(lessons: readonly Lesson[], text: string, at: string): LearnResult & { lessons: Lesson[] } {
  const display = clean(text);
  if (display === '') throw new Error('A lesson needs some text.');
  const existing = lessons.find((l) => key(l.text) === key(display));
  const lesson: Lesson = existing ? { ...existing, addedAt: at } : { text: display, addedAt: at };
  const rest = lessons.filter((l) => l !== existing);
  return { lesson, created: existing === undefined, lessons: [lesson, ...rest].slice(0, MAX_LESSONS) };
}

export function withShown(lessons: readonly Lesson[], texts: readonly string[], at: string): Lesson[] {
  const shown = new Set(texts.map(key));
  return lessons.map((l) => (shown.has(key(l.text)) && l.shownAt === undefined ? { ...l, shownAt: at } : l));
}

/**
 * The file adapter. Writes are read, change, atomic rename. There is one writer for now (the `mind`
 * CLI and later the memory extension, never at once), so two concurrent `learn` calls can lose one lesson.
 */
export function openLessons(stateDir: string, now: () => Date = () => new Date()) {
  const file = join(stateDir, MEMORY_FILES.lessons);
  const all = (): Promise<Lesson[]> => readJsonFile(file, lessonsFileSchema, []);
  return {
    file,
    all,
    learn: async (text: string): Promise<LearnResult> => {
      const { lessons, ...result } = withLesson(await all(), text, now().toISOString());
      await writeJsonAtomic(file, lessons);
      return result;
    },
    top: async (n = 5): Promise<Lesson[]> => (await all()).slice(0, n),
    unshown: async (): Promise<Lesson[]> => (await all()).filter((l) => l.shownAt === undefined),
    markShown: async (texts: readonly string[], at: Date = now()): Promise<void> => {
      await writeJsonAtomic(file, withShown(await all(), texts, at.toISOString()));
    },
  };
}
export type Lessons = ReturnType<typeof openLessons>;
