import { execFileSync } from 'node:child_process';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { openProjects } from '@openclaw-mind/harness';
import { parseSetupAnswers } from '@openclaw-mind/contracts';
import { runExport } from '../src/commands/export.js';
import { runSetup } from '../src/commands/setup.js';
import { answersFor, makeHarness } from './harness.js';

describe('export', () => {
  it('writes a bundle another Mac can set up from, with home-relative paths and nothing private', async () => {
    const h = await makeHarness();
    h.deps.homeDir = join(h.home, '..');
    const answers = join(h.home, '..', 'answers.json');
    await writeFile(answers, JSON.stringify(answersFor(h.home, { mcp: 'claude-code', mcpOnly: ['context7'], notifyTarget: '+15550001111' })));
    expect(await runSetup({ config: answers, profile: undefined, yes: false }, h.deps)).toBe(0);

    const repo = join(h.home, '..', 'code', 'web');
    await mkdir(repo, { recursive: true });
    execFileSync('git', ['init', '-q', repo]);
    await openProjects(h.home).add({ name: 'web', repo, maxActiveJobs: 2 });
    await writeFile(join(h.home, 'projects', 'web', 'policy.json'), JSON.stringify({ sharedBranches: ['main'] }));
    await writeFile(join(h.home, 'harness.json'), JSON.stringify({ budgets: { jobCostUsd: 15 } }));

    const out = join(h.home, '..', 'bundle');
    expect(await runExport({ home: h.home, dir: out }, h.deps)).toBe(0);

    expect((await readdir(out)).sort()).toEqual(['answers.json', 'harness.json', 'projects-policy', 'projects.json']);
    const text = await readFile(join(out, 'answers.json'), 'utf8');
    expect(text).not.toContain('5550001111');
    const exported = JSON.parse(text);
    expect(exported.mindHome).toBe('~/mind-home');
    expect(exported.mcpOnly).toEqual(['context7']);
    expect(parseSetupAnswers({ ...exported, mindHome: '/x/mind-home' }).ok).toBe(true);
    expect(JSON.parse(await readFile(join(out, 'projects.json'), 'utf8'))).toEqual([{ name: 'web', repos: ['~/code/web'], maxActiveJobs: 2 }]);
    expect(JSON.parse(await readFile(join(out, 'projects-policy', 'web.json'), 'utf8'))).toEqual({ sharedBranches: ['main'] });
    expect(JSON.parse(await readFile(join(out, 'harness.json'), 'utf8'))).toEqual({ budgets: { jobCostUsd: 15 } });
  });

  it('says there is nothing to export before setup has run', async () => {
    const h = await makeHarness();
    expect(await runExport({ home: h.home, dir: join(h.home, '..', 'bundle') }, h.deps)).toBe(1);
    expect(h.out.join('\n')).toContain('mind setup');
  });
});
