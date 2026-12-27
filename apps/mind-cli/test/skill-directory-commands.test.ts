import { openAgents } from '@openclaw-mind/agents';
import type { AgentRunner, SkillDirectory } from '@openclaw-mind/harness';
import { mkdir, mkdtemp, realpath, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { runSkill } from '../src/commands/skills.js';

const directory: SkillDirectory = {
  search: () => Promise.resolve([{ source: 'android/skills', skill: 'compose', installs: 5 }, { source: 'someone/skills', skill: 'compose', installs: 9 }]),
  fetch: (ref) => Promise.resolve({ name: 'compose', description: 'Use for Compose.', text: 'Do it.', files: [], origin: { ...ref, commit: 'a'.repeat(40), hash: 'b'.repeat(64), warnings: [], leftOut: [] } }),
};
const reviewer = (verdict: string): AgentRunner => ({
  id: 'claude',
  async start(run) {
    await writeFile(run.deliverables[0] as string, `Verdict: ${verdict}\nIt is so.\n`);
    return { pid: undefined, stop: () => undefined, done: Promise.resolve({ code: 0, timedOut: false, model: 'claude-opus-5-5', costUsd: 0.3 }) };
  },
});

async function cli() {
  const home = join(await realpath(await mkdtemp(join(tmpdir(), 'mind-skill-cmd-'))), 'mind-home');
  await mkdir(home, { recursive: true });
  await writeFile(join(home, 'tiers.json'), JSON.stringify({ high: 'opus', mid: 'sonnet', low: 'haiku' }));
  const run = async (action: string, args: string[], { verdict = 'approve', ...over }: { yes?: boolean; json?: boolean; verdict?: string } = {}) => {
    const out: string[] = [];
    const code = await runSkill({ home, action, args, text: undefined, file: undefined, by: undefined, evidence: undefined, needsTools: undefined, verdict: undefined, notes: undefined, model: undefined, directory, runner: reviewer(verdict), ...over }, (l) => out.push(l));
    return { code, out: out.join('\n') };
  };
  return { home, run };
}

describe('mind skill find, add and remove', () => {
  it('marks trusted publishers, and prints JSON for the extension', async () => {
    const { run } = await cli();
    expect((await run('find', ['compose'])).out).toBe('android/skills@compose  5 installs  trusted\nsomeone/skills@compose  9 installs');
    expect(JSON.parse((await run('find', ['compose'], { json: true })).out)).toHaveLength(2);
    expect(JSON.parse((await run('fetch', ['android/skills@compose'])).out)).toMatchObject({ name: 'compose' });
  });

  it('adds a trusted skill after its review, and removes it', async () => {
    const { home, run } = await cli();
    expect(await run('add', ['android/skills@compose'])).toMatchObject({ code: 0, out: expect.stringContaining('Added compose v1. The review cost $0.30.') });
    expect(await run('remove', ['compose'])).toMatchObject({ code: 0 });
    expect(await openAgents(home).library.list()).toEqual([]);
  });

  it('adds an unknown publisher only with --yes, and never against the review', async () => {
    const { home, run } = await cli();
    expect(await run('add', ['someone/skills@compose'])).toMatchObject({ code: 1, out: expect.stringContaining('--yes') });
    expect(await run('add', ['someone/skills@compose'], { yes: true, verdict: 'reject' })).toMatchObject({ code: 1, out: expect.stringContaining('refused') });
    expect(await openAgents(home).library.list()).toEqual([]);
  });
});
