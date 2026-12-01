import { randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { z } from 'zod';
import { appendLine } from './append-line.js';

export interface MalformedLine {
  /** 1-based line number in the file. */
  line: number;
  reason: string;
}

export interface JsonlRead<T> {
  items: T[];
  malformed: MalformedLine[];
}

async function readText(file: string): Promise<string | undefined> {
  try {
    return await readFile(file, 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw e;
  }
}

/** Parses every line against the schema. A bad line is reported and skipped; it never throws. */
export async function readJsonl<T>(file: string, schema: z.ZodType<T>): Promise<JsonlRead<T>> {
  const text = await readText(file);
  const out: JsonlRead<T> = { items: [], malformed: [] };
  if (text === undefined) return out;
  text.split('\n').forEach((raw, i) => {
    if (raw.trim() === '') return;
    let json: unknown;
    try {
      json = JSON.parse(raw);
    } catch {
      out.malformed.push({ line: i + 1, reason: 'not valid JSON' });
      return;
    }
    const r = schema.safeParse(json);
    if (r.success) out.items.push(r.data);
    else out.malformed.push({ line: i + 1, reason: r.error.issues.map((x) => `${x.path.join('.') || '(root)'}: ${x.message}`).join('; ') });
  });
  return out;
}

export async function appendJsonl<T>(file: string, schema: z.ZodType<T>, value: unknown): Promise<T> {
  const parsed = schema.parse(value);
  await appendLine(file, JSON.stringify(parsed));
  return parsed;
}

/** Reads a whole JSON file. A missing file yields `fallback`; a corrupt one throws, so a caller never overwrites it unseen. */
export async function readJsonFile<T>(file: string, schema: z.ZodType<T>, fallback: T): Promise<T> {
  const text = await readText(file);
  if (text === undefined) return fallback;
  try {
    return schema.parse(JSON.parse(text));
  } catch (e) {
    throw new Error(`${file} is not valid: ${e instanceof Error ? e.message : String(e)}. Fix or remove it.`);
  }
}

/** Writes a temp file beside the target, then renames it over the target. Readers see the old file or the new one. */
export async function writeJsonAtomic(file: string, value: unknown): Promise<void> {
  await mkdir(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  await writeFile(tmp, `${JSON.stringify(value, null, 2)}\n`);
  await rename(tmp, file);
}
