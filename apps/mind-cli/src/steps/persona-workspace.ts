import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import type { Step, StepContext } from '../step.js';

export const WORKSPACE_FILES = ['AGENTS.md', 'SOUL.md', 'IDENTITY.md', 'USER.md', 'MEMORY.md'] as const;

const manifestSchema = z.record(z.string(), z.string());
const sha = (text: string): string => createHash('sha256').update(text).digest('hex');

const workspaceDir = (ctx: StepContext): string => join(ctx.answers.mindHome, 'agents', ctx.answers.persona.id);
const manifestFile = (ctx: StepContext): string => join(ctx.answers.mindHome, 'state', 'workspace-manifest.json');

async function readOptional(path: string): Promise<string | null> {
  try {
    return await readFile(path, 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw e;
  }
}

async function readManifest(ctx: StepContext): Promise<Record<string, string>> {
  const text = await readOptional(manifestFile(ctx));
  return text === null ? {} : manifestSchema.parse(JSON.parse(text));
}

/** Fill `{{persona.id}}`, `{{persona.name}}` and `{{persona.role}}`. Any other placeholder is an error. */
export function renderTemplate(template: string, persona: StepContext['answers']['persona']): string {
  const out = template.replace(/\{\{persona\.(id|name|role)\}\}/g, (_m, key: 'id' | 'name' | 'role') => persona[key]);
  const left = /\{\{[^}]*\}\}/.exec(out);
  if (left) throw new Error(`Template has an unknown placeholder ${left[0]}`);
  return out;
}

async function renderAll(ctx: StepContext): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (const name of WORKSPACE_FILES) {
    out.set(name, renderTemplate(await readFile(join(ctx.templatesDir, name), 'utf8'), ctx.answers.persona));
  }
  return out;
}

/**
 * A file is MIND's to write when it is missing, or when it still holds exactly what MIND last rendered.
 * Anything else was edited by the user and stays as it is.
 */
async function filesToWrite(ctx: StepContext): Promise<Map<string, string>> {
  const manifest = await readManifest(ctx);
  const todo = new Map<string, string>();
  for (const [name, rendered] of await renderAll(ctx)) {
    const actual = await readOptional(join(workspaceDir(ctx), name));
    if (actual === null) todo.set(name, rendered);
    else if (actual !== rendered && manifest[name] === sha(actual)) todo.set(name, rendered);
  }
  return todo;
}

export const personaWorkspace: Step = {
  id: 'persona-workspace',
  title: 'Persona workspace files',
  async check(ctx) {
    const todo = await filesToWrite(ctx);
    return todo.size === 0 ? { kind: 'satisfied' } : { kind: 'needed', reason: `write ${[...todo.keys()].join(', ')}` };
  },
  async apply(ctx) {
    const todo = await filesToWrite(ctx);
    const manifest = await readManifest(ctx);
    await mkdir(join(workspaceDir(ctx), 'memory'), { recursive: true });
    await mkdir(join(ctx.answers.mindHome, 'state'), { recursive: true });
    for (const [name, text] of todo) {
      await writeFile(join(workspaceDir(ctx), name), text);
      manifest[name] = sha(text);
    }
    await writeFile(manifestFile(ctx), `${JSON.stringify(manifest, null, 2)}\n`);
  },
};
