import { openMemory } from '@openclaw-mind/memory';
import { printReflectedLessons } from './reflect.js';

type Print = (line: string) => void;

export async function runLearn(opts: { home: string; text: string }, print: Print): Promise<number> {
  if (opts.text.trim() === '') {
    print('Usage: mind learn "<lesson>"');
    return 2;
  }
  const { lesson, created } = await openMemory(opts.home).lessons.learn(opts.text);
  print(created ? `Learned: ${lesson.text}` : `Already known, moved to the front: ${lesson.text}`);
  return 0;
}

export async function runLessons(opts: { home: string }, print: Print): Promise<number> {
  const lessons = await openMemory(opts.home).lessons.all();
  if (lessons.length === 0) print('No lessons yet. Add one with: mind learn "<lesson>"');
  lessons.forEach((l, i) => print(`${String(i + 1).padStart(2)}. ${l.text}  (${l.addedAt.slice(0, 10)})`));
  await printReflectedLessons(opts.home, print);
  return 0;
}
