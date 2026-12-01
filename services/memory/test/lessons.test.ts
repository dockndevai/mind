import { readdir, writeFile, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { describe, expect, it } from 'vitest';
import { openMemory, renderLessons, stateDir } from '../src/index.js';
import { tempHome } from './helpers.js';

const clock = (start = Date.UTC(2026, 11, 2, 10)) => {
  let t = start;
  return () => new Date((t += 60_000));
};

describe('lessons', () => {
  it('keeps the newest first and returns the top n', async () => {
    const { lessons } = openMemory(await tempHome(), clock());
    for (const t of ['one', 'two', 'three']) await lessons.learn(t);
    expect((await lessons.top()).map((l) => l.text)).toEqual(['three', 'two', 'one']);
    expect((await lessons.top(2)).map((l) => l.text)).toEqual(['three', 'two']);
  });

  it('dedupes ignoring case and whitespace, and a repeat moves to the front', async () => {
    const { lessons } = openMemory(await tempHome(), clock());
    await lessons.learn('Always run  the tests');
    await lessons.learn('other');
    const again = await lessons.learn('  always RUN the\ttests ');
    expect(again.created).toBe(false);
    const all = await lessons.all();
    expect(all.map((l) => l.text)).toEqual(['Always run the tests', 'other']);
    expect(all[0]?.addedAt).toBe(again.lesson.addedAt);
  });

  it('caps the file at 50, dropping the oldest', async () => {
    const { lessons } = openMemory(await tempHome(), clock());
    for (let i = 1; i <= 55; i++) await lessons.learn(`lesson ${i}`);
    const all = await lessons.all();
    expect(all).toHaveLength(50);
    expect(all[0]?.text).toBe('lesson 55');
    expect(all.at(-1)?.text).toBe('lesson 6');
  });

  it('rejects empty text', async () => {
    const { lessons } = openMemory(await tempHome());
    await expect(lessons.learn('   ')).rejects.toThrow(/text/);
  });

  it('surfaces a new lesson to the user once', async () => {
    const { lessons } = openMemory(await tempHome(), clock());
    await lessons.learn('a');
    await lessons.learn('b');
    expect((await lessons.unshown()).map((l) => l.text)).toEqual(['b', 'a']);
    const at = new Date('2026-12-03T09:00:00.000Z');
    await lessons.markShown(['B'], at);
    expect((await lessons.unshown()).map((l) => l.text)).toEqual(['a']);
    await lessons.markShown(['b'], new Date('2027-01-01T00:00:00.000Z'));
    expect((await lessons.all()).find((l) => l.text === 'b')?.shownAt).toBe(at.toISOString());
  });

  it('leaves no temp files behind and refuses to overwrite a corrupt file', async () => {
    const home = await tempHome();
    const { lessons } = openMemory(home);
    await lessons.learn('x');
    expect(await readdir(dirname(lessons.file))).toEqual(['lessons.json']);
    await writeFile(lessons.file, '{oops');
    await expect(lessons.learn('y')).rejects.toThrow(/not valid/);
    await expect(lessons.top()).rejects.toThrow(/lessons\.json/);
  });

  it('puts a planted lesson into the rendered instructions for the next agent', async () => {
    const home = await tempHome();
    await mkdir(stateDir(home), { recursive: true });
    const token = `zebra-${Math.random().toString(36).slice(2)}`;
    await openMemory(home).lessons.learn(`Never deploy on Fridays (${token})`);
    // A later agent opens the store fresh, as a new process would.
    const rendered = renderLessons(await openMemory(home).lessons.top());
    expect(rendered).toContain(token);
  });
});
