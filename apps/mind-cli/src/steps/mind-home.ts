import { mkdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { Step, StepContext } from '../step.js';

const dirs = (ctx: StepContext): string[] => {
  const home = ctx.answers.mindHome;
  return [home, join(home, 'agents'), join(home, 'projects'), join(home, 'state')];
};

async function isDir(p: string): Promise<boolean> {
  try {
    return (await stat(p)).isDirectory();
  } catch {
    return false;
  }
}

export const mindHome: Step = {
  id: 'mind-home',
  title: 'MIND home directories',
  async check(ctx) {
    const missing: string[] = [];
    for (const d of dirs(ctx)) if (!(await isDir(d))) missing.push(d);
    return missing.length === 0 ? { kind: 'satisfied' } : { kind: 'needed', reason: `missing ${missing.join(', ')}` };
  },
  async apply(ctx) {
    for (const d of dirs(ctx)) await mkdir(d, { recursive: true });
  },
};
