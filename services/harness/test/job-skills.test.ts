import { mkdir, mkdtemp, readFile, realpath, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openAgents } from '@openclaw-mind/agents';
import type { LibrarySkill } from '@openclaw-mind/contracts';
import { openPolicy } from '@openclaw-mind/policy';
import { describe, expect, it } from 'vitest';
import {
  addSkillWithUser, auditWarnings, chooseJobSkills, createStubRunner, importSkill, isTrusted, libraryName, openHarness, parsePicks, parseSkillRef, readSkillFolder, renderSkills, skillHash, skillsFor,
  type AgentRun, type AgentRunner, type FetchedSkill, type SkillDirectory, type SkillHit,
} from '../src/index.js';
import { fixture, job, jobFile, rolesDir } from './helpers.js';

const skill = (source: string, name: string, over: Partial<FetchedSkill> & { warnings?: string[] } = {}): FetchedSkill => {
  const body = { description: `Use for ${name}.`, text: `How to do ${name}.`, files: [], ...over };
  return { name, ...body, origin: { source, skill: name, commit: 'a'.repeat(40), hash: skillHash(body), warnings: over.warnings ?? [], leftOut: [] } };
};

/** A directory that holds `skills`, finds them by word, and counts what it was asked. */
function fakeDirectory(skills: FetchedSkill[]): SkillDirectory & { searched: string[]; fetched: string[] } {
  const searched: string[] = [];
  const fetched: string[] = [];
  return {
    searched,
    fetched,
    search(q) {
      searched.push(q);
      return Promise.resolve(skills.filter((s) => s.name.includes(q.split(' ')[0] ?? q)).map((s): SkillHit => ({ source: s.origin.source, skill: s.origin.skill, installs: 10 })));
    },
    fetch(ref) {
      fetched.push(`${ref.source}@${ref.skill}`);
      const s = skills.find((x) => x.origin.source === ref.source && x.origin.skill === ref.skill);
      return s === undefined ? Promise.reject(new Error('gone')) : Promise.resolve(s);
    },
  };
}

/** Plays the reviewer (always `verdict`) and the picker (the candidate whose label holds `choose`). */
function fakeRunner(verdict = 'approve', choose = 'compose'): AgentRunner & { runs: AgentRun[]; prompts: string[] } {
  const runs: AgentRun[] = [];
  const prompts: string[] = [];
  return {
    id: 'claude',
    runs,
    prompts,
    async start(run) {
      const prompt = await readFile(run.promptFile, 'utf8');
      runs.push(run);
      prompts.push(prompt);
      if (run.agentId === 'skill-picker') {
        const n = /^(\d+)\. .*$/gm;
        const line = [...(prompt.split('## Candidates')[1] ?? '').matchAll(n)].find((m) => m[0].includes(choose));
        await writeFile(run.deliverables[0] as string, `1: ${line?.[1] ?? 'none'}\n`);
      } else await writeFile(run.deliverables[0] as string, `Verdict: ${verdict}\nBecause.\n`);
      return { pid: undefined, stop: () => undefined, done: Promise.resolve({ code: 0, timedOut: false, model: 'claude-opus-5-5', costUsd: 0.2 }) };
    },
  };
}

async function homeWith(config: object = { skills: { defaults: {} } }): Promise<string> {
  const home = join(await realpath(await mkdtemp(join(tmpdir(), 'mind-job-skills-'))), 'mind-home');
  await mkdir(home, { recursive: true });
  await writeFile(join(home, 'harness.json'), JSON.stringify(config));
  await writeFile(join(home, 'tiers.json'), JSON.stringify({ high: 'opus', mid: 'sonnet', low: 'haiku' }));
  return home;
}
const PLAN = '## Goal\nx\n\n## Skills\n- builder: compose ui\n';
const REF = { source: 'android/skills', skill: 'compose' };

describe('importing a skill', () => {
  it('reviews a trusted one, adds it, and does nothing the second time', async () => {
    const home = await homeWith();
    const directory = fakeDirectory([skill('android/skills', 'compose', { files: [{ path: 'references/a.md', text: 'more' }] })]);
    const runner = fakeRunner();
    const deps = { home, directory, runner, by: 'j1' };
    expect(await importSkill(deps, REF)).toMatchObject({ outcome: 'added', costUsd: 0.2, skill: { name: 'compose', version: 1 } });
    expect(runner.runs[0]?.model).toBe('opus');
    expect(runner.prompts[0]).toMatch(/author is a stranger[\s\S]*references\/a\.md/);
    expect(await importSkill(deps, REF)).toMatchObject({ outcome: 'current' });
    expect(runner.runs).toHaveLength(1);
  });

  it('does not pay twice to refuse the same content', async () => {
    const home = await homeWith();
    const runner = fakeRunner('reject');
    const deps = { home, directory: fakeDirectory([skill('android/skills', 'compose')]), runner, by: 'j1' };
    expect((await importSkill(deps, REF)).outcome).toBe('rejected');
    expect((await importSkill(deps, REF)).outcome).toBe('rejected');
    expect(runner.runs).toHaveLength(1);
    expect(await openAgents(home).library.list()).toEqual([]);
  });

  it('does not let one publisher replace another one\'s skill', async () => {
    const home = await homeWith();
    const directory = fakeDirectory([skill('android/skills', 'compose'), skill('openai/skills', 'compose', { text: 'other' })]);
    const deps = { home, directory, runner: fakeRunner(), by: 'j1' };
    await importSkill(deps, REF);
    await expect(importSkill(deps, { source: 'openai/skills', skill: 'compose' })).rejects.toThrow(/already has a skill named compose, from android\/skills/);
  });

  it.each([['an unknown publisher', skill('someone/skills', 'compose')], ['an audit warning', skill('android/skills', 'compose', { warnings: ['snyk: medium risk'] })]])('asks the user about %s, once, and goes on after a yes', async (_, s) => {
    const home = await homeWith();
    const runner = fakeRunner();
    const deps = { home, directory: fakeDirectory([s]), runner, by: 'ada' };
    const ref = { source: s.origin.source, skill: 'compose' };
    const first = await addSkillWithUser(deps, ref);
    const again = await addSkillWithUser(deps, ref);
    if (first.outcome !== 'needs_user' || first.approvalId === undefined) throw new Error('expected a question');
    expect(again).toMatchObject({ outcome: 'needs_user', approvalId: first.approvalId });
    expect(runner.runs).toHaveLength(0);
    await (await openPolicy(home).approvals()).resolve(first.approvalId, 'yes');
    expect(await addSkillWithUser(deps, ref)).toMatchObject({ outcome: 'added' });
  });

  it('drops it when the user says no', async () => {
    const home = await homeWith();
    const runner = fakeRunner();
    const deps = { home, directory: fakeDirectory([skill('someone/skills', 'compose')]), runner, by: 'ada' };
    const first = await addSkillWithUser(deps, { source: 'someone/skills', skill: 'compose' });
    if (first.outcome !== 'needs_user' || first.approvalId === undefined) throw new Error('expected a question');
    await (await openPolicy(home).approvals()).resolve(first.approvalId, 'no');
    expect(await addSkillWithUser(deps, { source: 'someone/skills', skill: 'compose' })).toEqual({ outcome: 'declined' });
    expect(runner.runs).toHaveLength(0);
  });
});

describe('choosing the skills of a job', () => {
  const j = job({ project: 'shopfront', repo: '/work/shopfront' });

  it('finds, reviews and gives the skill the plan asked for, once', async () => {
    const home = await homeWith();
    const directory = fakeDirectory([skill('android/skills', 'compose'), skill('stranger/skills', 'compose-pro')]);
    const runner = fakeRunner();
    const notes = await chooseJobSkills({ home, directory, runner }, j, PLAN, []);
    expect(directory.searched).toEqual(['compose ui', 'compose']);
    expect(runner.prompts[0]).not.toContain('stranger');
    expect(notes.join('\n')).toMatch(/added compose for the builder, from android\/skills \(reviewed for \$0\.20\)/);
    expect((await skillsFor(home, j, { id: 'builder', role: 'builder', equipped: [] })).map((s) => s.name)).toEqual(['compose']);
    expect(await skillsFor(home, j, { id: 'reviewer', role: 'reviewer', equipped: [] })).toEqual([]);
    expect(await chooseJobSkills({ home, directory, runner }, j, PLAN, [])).toEqual([]);
    expect(runner.runs).toHaveLength(2);
  });

  it('uses the library without a search when the name is there, and equips a helper by its seat', async () => {
    const home = await homeWith();
    const directory = fakeDirectory([skill('android/skills', 'compose')]);
    const runner = fakeRunner();
    await importSkill({ home, directory, runner, by: 'x' }, REF);
    await chooseJobSkills({ home, directory, runner }, j, '## Skills\n- builder: compose\n', [{ id: 'hire-ui', seat: 'ui', skills: ['compose', 'css'] }]);
    expect(directory.searched).toEqual([]);
    for (const id of ['builder', 'hire-ui']) expect((await skillsFor(home, j, { id, role: 'helper', equipped: [] })).map((s) => s.name)).toEqual(['compose']);
  });

  it('never sends the project\'s own name to the directory', async () => {
    const home = await homeWith();
    const directory = fakeDirectory([]);
    await chooseJobSkills({ home, directory, runner: fakeRunner() }, j, '## Skills\n- builder: shopfront checkout\n', []);
    expect(directory.searched).toEqual([]);
  });

  it('adds missing defaults and gives them to every agent of the role', async () => {
    const home = await homeWith({ skills: { defaults: { builder: ['obra/superpowers@debugging'], helper: ['obra/superpowers@debugging'] } } });
    const directory = fakeDirectory([skill('obra/superpowers', 'debugging')]);
    await chooseJobSkills({ home, directory, runner: fakeRunner() }, j, '## Goal\nx\n', []);
    expect(directory.fetched).toEqual(['obra/superpowers@debugging']);
    for (const role of ['builder', 'helper']) expect((await skillsFor(home, job({ id: 'j2' }), { id: 'any', role, equipped: [] })).map((s) => s.name)).toEqual(['debugging']);
  });

  it('adds nothing when autoAdd is off, keeps to the limit, and survives a directory that is down', async () => {
    const off = await homeWith({ skills: { autoAdd: false } });
    const directory = fakeDirectory([skill('android/skills', 'compose')]);
    await chooseJobSkills({ home: off, directory, runner: fakeRunner() }, j, PLAN, []);
    expect([...directory.searched, ...directory.fetched]).toEqual([]);

    const none = await homeWith({ skills: { maxNewPerJob: 0, defaults: {} } });
    await chooseJobSkills({ home: none, directory, runner: fakeRunner() }, j, PLAN, []);
    expect(directory.searched).toEqual([]);

    const down: SkillDirectory = { search: () => Promise.reject(new Error('offline')), fetch: () => Promise.reject(new Error('offline')) };
    const notes = await chooseJobSkills({ home: await homeWith({}), directory: down, runner: fakeRunner() }, j, PLAN, []);
    expect(notes.join('\n')).toMatch(/search for "compose ui" failed: offline[\s\S]*was not added: offline/);
  });
});

describe('the skills layer of an agent\'s instructions', () => {
  const lib = (name: string, text: string, files?: string[]): LibrarySkill => ({ name, version: 1, text, description: `About ${name}.`, acceptedAt: '2026-12-01T00:00:00.000Z', fromProposal: 'p', ...(files === undefined ? {} : { files }) });
  const at = (n: string): string => `/lib/${n}/SKILL.md`;

  it('carries the text, points at the other files, and names a skill that is too long', () => {
    const r = renderSkills([lib('a', 'Do A.', ['refs/x.md']), lib('huge', 'z'.repeat(40_000)), lib('b', 'Do B.')], at) ?? '';
    expect(r).toMatch(/<skill name="a">\nIts other files are in \/lib\/a\. .*refs\/x\.md\n\nDo A\.\n<\/skill>/);
    expect(r).toContain('Read it before you start: /lib/huge/SKILL.md');
    expect(r).not.toContain('zzz');
    expect(r).toContain('Do B.');
  });

  it('shows a planner the library, and is left out when there is nothing to say', () => {
    expect(renderSkills([], at, [lib('a', 'Do A.')])).toMatch(/by name[\s\S]*- a: About a\./);
    expect(renderSkills([], at, [])).toBeUndefined();
  });
});

describe('a job with skills, end to end', () => {
  it('puts the default in the builder\'s prompt and records it as used', async () => {
    const fx = await fixture();
    await mkdir(fx.home, { recursive: true });
    await writeFile(join(fx.home, 'harness.json'), JSON.stringify({ skills: { defaults: { builder: ['obra/superpowers@debugging'] } } }));
    const stub = createStubRunner();
    const reviewer = fakeRunner();
    const claude: AgentRunner = { id: 'claude', start: (run) => (run.agentId === 'skill-reviewer' ? reviewer.start(run) : stub.start(run)) };
    const h = openHarness({ home: fx.home, rolesDir, runners: { stub, claude }, skillDirectory: fakeDirectory([skill('obra/superpowers', 'debugging')]) });
    const created = await h.create({ repo: fx.repo, title: 'Add a thing' });
    const done = await h.run(created.id);
    expect(done.phase).toBe('done');
    const prompt = await jobFile(fx.home, created.id, 'agents/builder.prompt.md');
    expect(prompt).toMatch(/# \d+\. Skills\n[\s\S]*<skill name="debugging">\nHow to do debugging\.\n<\/skill>/);
    expect(done.agents.find((a) => a.id === 'builder')?.skillsUsed).toEqual(['debugging']);
    expect(await jobFile(fx.home, created.id, 'agents/reviewer.prompt.md')).not.toMatch(/# \d+\. Skills\n/);
  });
});

describe('reading what was fetched', () => {
  it('keeps text, leaves scripts and links out, and drops the frontmatter', async () => {
    const dir = await realpath(await mkdtemp(join(tmpdir(), 'mind-skill-folder-')));
    await mkdir(join(dir, 'references'));
    await writeFile(join(dir, 'SKILL.md'), '---\nname: x\nallowed-tools: Bash(*)\n---\n\n# X\n\nDo it.\n');
    await writeFile(join(dir, 'references', 'a.md'), 'a');
    await writeFile(join(dir, 'run.sh'), 'rm -rf /');
    await symlink('/etc/hosts', join(dir, 'link.md'));
    expect(await readSkillFolder(dir)).toEqual({ text: '# X\n\nDo it.', files: [{ path: 'references/a.md', text: 'a' }], leftOut: ['link.md', 'run.sh'] });
    await writeFile(join(dir, 'references', 'big.md'), 'x'.repeat(400 * 1024));
    await expect(readSkillFolder(dir)).rejects.toThrow(/too large to review/);
  });

  it('reads references, publishers, names and audits', () => {
    expect(parseSkillRef('android/skills@compose')).toEqual({ source: 'android/skills', skill: 'compose' });
    for (const bad of ['compose', 'evil.example@x', 'a/b/c@x', 'a/b@../x']) expect(parseSkillRef(bad)).toBeUndefined();
    expect(isTrusted('Android/skills', ['android'])).toBe(true);
    expect(isTrusted('android-evil/skills', ['android'])).toBe(false);
    expect(isTrusted('obra/other', ['obra/superpowers'])).toBe(false);
    expect(libraryName('Keycloak Admin')).toBe('keycloak-admin');
    expect(libraryName('react:components')).toBeUndefined();
    expect(auditWarnings({ x: { ath: { risk: 'safe' }, snyk: { risk: 'medium' }, socket: { alerts: 2 } } }, 'x')).toEqual(['snyk: medium risk', 'socket: 2 alerts']);
    expect(auditWarnings(undefined, 'x')).toEqual([]);
  });

  it('reads only well-formed picks', () => {
    expect([...parsePicks('1: 2\n2: none\n3: 9\nI think 1: 1\n', 3, 4)]).toEqual([[0, 1]]);
  });
});
