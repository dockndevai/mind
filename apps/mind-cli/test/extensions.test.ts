import { glob, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseSetupAnswers, type UserEvent } from '@openclaw-mind/contracts';
import { formatForUser } from '@openclaw-mind/notify';
import { runDoctor } from '../src/commands/doctor.js';
import { runSetup } from '../src/commands/setup.js';
import { runUninstall } from '../src/commands/uninstall.js';
import { MIND_EXTENSIONS, expectedVersion, type MindExtension } from '../src/extensions.js';
import { repoRoot, templatesDir } from '../src/paths.js';
import { answersFor, makeHarness, type Harness } from './harness.js';

const setup = (config: string) => ({ config, profile: undefined, yes: false });
const uninstall = (h: Harness) => runUninstall({ home: h.home, profile: undefined, purge: false }, h.deps);
const doctor = (h: Harness) => runDoctor({ home: h.home, profile: undefined }, h.deps);
const readConfig = async (h: Harness) => JSON.parse(await readFile(join(h.home, 'mind.config.json'), 'utf8'));

async function writeAnswers(home: string): Promise<string> {
  await mkdir(join(home, '..'), { recursive: true });
  const file = join(home, '..', 'answers.json');
  await writeFile(file, JSON.stringify(answersFor(home)));
  return file;
}

/** A second extension on disk, so the registry is exercised with more than one row. */
async function fixtureExtension(name: string, version: string): Promise<MindExtension> {
  const dir = await mkdtemp(join(tmpdir(), 'mind-ext-'));
  await writeFile(join(dir, 'package.json'), JSON.stringify({ name, version }));
  await writeFile(
    join(dir, 'openclaw.plugin.json'),
    JSON.stringify({ id: name, contracts: { tools: [`${name}_tool`] }, configSchema: { type: 'object', required: ['mindHome'] } }),
  );
  return { name, path: dir, configFor: (answers) => ({ mindHome: answers.mindHome }) };
}

const mindCore = MIND_EXTENSIONS[0]!;

const parsedAnswers = (home = '/h/mind-home') => {
  const answers = parseSetupAnswers({ persona: { name: 'Ada', role: 'tester' }, mindHome: home, channel: 'none' });
  if (!answers.ok) throw new Error(answers.errors.join());
  return answers.value;
};

describe('the extension registry', () => {
  it('lists every extension with the config its plugin needs', async () => {
    expect(MIND_EXTENSIONS.map((e) => e.name)).toEqual(['mind-core', 'mind-memory', 'mind-agents', 'mind-projects', 'mind-observability', 'mind-budget', 'mind-execution', 'mind-learning', 'mind-triage', 'mind-schedules', 'mind-ops', 'mind-graph']);
    const configs = Object.fromEntries(MIND_EXTENSIONS.map((e) => [e.name, e.configFor(parsedAnswers())]));
    expect(configs['mind-core']).toEqual({ mindHome: '/h/mind-home' });
    expect(configs['mind-memory']).toEqual({ mindHome: '/h/mind-home' });
    expect(configs['mind-agents']).toEqual({ mindHome: '/h/mind-home' });
    expect(configs['mind-projects']).toEqual({ mindHome: '/h/mind-home' });
    expect(configs['mind-observability']).toEqual({ mindHome: '/h/mind-home' });
    // The CLI the extensions spawn is the copy setup installs in MIND home, never the checkout.
    expect(configs['mind-execution']).toEqual({ mindHome: '/h/mind-home', mindCli: '/h/mind-home/runtime/main.js' });
    expect(configs['mind-learning']).toEqual({ mindHome: '/h/mind-home', mindCli: '/h/mind-home/runtime/main.js' });
    expect(configs['mind-triage']).toEqual({ mindHome: '/h/mind-home', mindCli: '/h/mind-home/runtime/main.js' });
    expect(configs['mind-schedules']).toEqual({ mindHome: '/h/mind-home', mindCli: '/h/mind-home/runtime/main.js' });
    expect(configs['mind-ops']).toEqual({ mindHome: '/h/mind-home', mindCli: '/h/mind-home/runtime/main.js' });
    expect(configs['mind-graph']).toEqual({ mindHome: '/h/mind-home' });
  });

  it.each(MIND_EXTENSIONS.map((e) => [e.name, e] as const))('%s points at a package whose manifest matches the registry', async (_name, ext) => {
    const manifest = JSON.parse(await readFile(join(ext.path, 'openclaw.plugin.json'), 'utf8')) as {
      id: string;
      version: string;
      configSchema: { required: string[]; properties: Record<string, unknown> };
    };
    expect(manifest.id).toBe(ext.name);
    expect(manifest.version).toBe(await expectedVersion(ext));
    const config = Object.keys(ext.configFor(parsedAnswers())).sort();
    expect(config).toEqual(Object.keys(manifest.configSchema.properties).sort());
    expect(manifest.configSchema.required.sort()).toEqual(config);
  });
});

describe('the persona workspace template', () => {
  it('tells the persona about every tool the extensions register, and names no persona', async () => {
    const template = await readFile(join(templatesDir, 'AGENTS.md'), 'utf8');
    for (const ext of MIND_EXTENSIONS) {
      const manifest = JSON.parse(await readFile(join(ext.path, 'openclaw.plugin.json'), 'utf8')) as { contracts: { tools: string[] } };
      for (const tool of manifest.contracts.tools) expect(template, `${tool} is missing from templates/workspace/AGENTS.md`).toContain(`\`${tool}\``);
    }
    expect(template).not.toMatch(/banner/i);
  });

  it('maps every way a message from MIND tells the user to reply onto a tool call', async () => {
    const template = await readFile(join(templatesDir, 'AGENTS.md'), 'utf8');
    const job = 'j-1';
    const events: UserEvent[] = [
      { type: 'question', asker: 'builder', question: 'Which?', job, title: 'T', at: 'x' },
      { type: 'plan_hold', job, title: 'T', at: 'x' },
      ...(['missing_outputs', 'agent_failed', 'rounds_exhausted', 'review_blocked', 'review_question', 'parallel_overlap'] as const).map((kind): UserEvent => ({ type: 'parked', kind, from: 'build', reason: 'r', missing: [], job, title: 'T', at: 'x' })),
      { type: 'stalled', phase: 'build', minutes: 90, job, title: 'T', at: 'x' },
      { type: 'dead_agent', agent: 'builder', job, title: 'T', at: 'x' },
      { type: 'approval', id: 'ap_1a2b3c4d', role: 'builder', action: 'x', reason: 'x is not on the list.', at: 'x' },
    ];
    const replies = new Set(events.flatMap((e) => [...formatForUser(e).matchAll(/\b(approve|deny|answer|cancel) (j-1|ap_1a2b3c4d)\b/g)].map((m) => `${m[1]} ${m[2] === job ? '<job-id>' : '<approval-id>'}`)));
    expect([...replies].sort()).toEqual(['answer <job-id>', 'approve <approval-id>', 'approve <job-id>', 'cancel <job-id>', 'deny <approval-id>']);
    for (const form of replies) expect(template, `AGENTS.md does not say what to do with "${form}"`).toContain(`"${form}`);
    expect(template).toContain('`mind_approval_answer`');
    // The orchestrator acts on a notice: it is told in this session, in its own voice, and settles what it can.
    expect(template).toContain('[MIND notice');
    for (const tool of ['mind_job_new', 'mind_job_status', 'mind_job_answer', 'mind_job_cancel']) expect(template).toContain(`\`${tool}\``);
    for (const kind of ['plan held', 'policy approval', 'stall', 'agent that died', 'job that ended']) expect(template.toLowerCase(), kind).toContain(kind);
  });
});

/** OpenClaw's own plugins that the memory-plugins step turns on. */
const BUNDLED = /active-memory|memory-wiki/;

describe('mind-extensions step', () => {
  it('installs each extension, sets its config for this MIND home, enables it and records that MIND installed it', async () => {
    const h = await makeHarness();
    expect(await runSetup(setup(await writeAnswers(h.home)), h.deps)).toBe(0);

    expect(h.fake.mutations.filter((m) => m.includes('Plugin') && !BUNDLED.test(m))).toEqual(
      MIND_EXTENSIONS.flatMap((e) => [`installPlugin ${e.name}`, `setPluginConfig ${e.name}`, `enablePlugin ${e.name}`]),
    );
    for (const ext of MIND_EXTENSIONS) {
      expect(await h.fake.plugin(ext.name)).toMatchObject({
        id: ext.name,
        version: await expectedVersion(ext),
        enabled: true,
        config: ext.configFor(parsedAnswers(h.home)),
      });
    }
    const config = await readConfig(h);
    expect(config.applied).toContain('mind-extensions');
    expect(JSON.parse(config.restore['mind-extensions'])).toEqual(MIND_EXTENSIONS.map((e) => e.name).sort());
  });

  it('applies nothing on a second run', async () => {
    const h = await makeHarness();
    const file = await writeAnswers(h.home);
    await runSetup(setup(file), h.deps);
    h.fake.mutations.length = 0;

    expect(await runSetup(setup(file), h.deps)).toBe(0);
    expect(h.fake.mutations).toEqual([]);
  });

  it('repairs only what is wrong: a disabled extension is enabled, not reinstalled', async () => {
    const h = await makeHarness();
    const file = await writeAnswers(h.home);
    await runSetup(setup(file), h.deps);
    h.fake.plugins.get('mind-core')!.enabled = false;
    h.fake.mutations.length = 0;

    expect(await runSetup(setup(file), h.deps)).toBe(0);
    expect(h.fake.mutations).toEqual(['enablePlugin mind-core']);
  });

  it('reinstalls an extension it installed when the repository ships a newer version', async () => {
    const h = await makeHarness();
    const file = await writeAnswers(h.home);
    await runSetup(setup(file), h.deps);
    h.fake.plugins.get('mind-core')!.version = '0.0.1';
    h.fake.mutations.length = 0;

    expect(await runSetup(setup(file), h.deps)).toBe(0);
    expect(h.fake.mutations).toEqual(['installPlugin mind-core']);
    expect((await h.fake.plugin('mind-core'))?.version).toBe(await expectedVersion(mindCore));
  });

  it('reinstalls an extension whose installed copy lacks a tool the repository declares, even at the same version', async () => {
    const h = await makeHarness();
    const file = await writeAnswers(h.home);
    await runSetup(setup(file), h.deps);
    const installed = h.fake.plugins.get('mind-execution')!;
    installed.health = { ...installed.health, declaredTools: installed.health.declaredTools.slice(1), registeredTools: installed.health.registeredTools.slice(1) };
    h.fake.mutations.length = 0;

    expect(await runSetup(setup(file), h.deps)).toBe(0);
    expect(h.fake.mutations).toEqual(['installPlugin mind-execution']);
  });

  it('refuses to replace a plugin of the same id that MIND did not install', async () => {
    const h = await makeHarness();
    h.fake.plugins.set('mind-core', {
      id: 'mind-core',
      version: '9.9.9',
      enabled: true,
      config: undefined,
      health: { loaded: true, declaredTools: [], registeredTools: [], errors: [] },
    });
    const code = await runSetup(setup(await writeAnswers(h.home)), h.deps);

    expect(code).toBe(1);
    expect(h.out.join('\n')).toContain('did not install');
    expect(h.out.join('\n')).toContain('openclaw plugins uninstall mind-core');
    expect(h.fake.mutations.filter((m) => m.includes('Plugin') && !BUNDLED.test(m))).toEqual([]);
    expect((await h.fake.plugin('mind-core'))?.version).toBe('9.9.9');
  });

  it('on uninstall removes only the extensions MIND installed', async () => {
    const mine = await fixtureExtension('mind-mine', '1.0.0');
    const users = await fixtureExtension('mind-users', '2.0.0');
    const h = await makeHarness({ extensions: [mindCore, mine, users] });
    // The user installed this one themselves, already in the state setup wants.
    h.fake.plugins.set('mind-users', { id: 'mind-users', version: '2.0.0', enabled: true, config: { mindHome: h.home }, health: { loaded: true, declaredTools: ['mind-users_tool'], registeredTools: ['mind-users_tool'], errors: [] } });
    h.fake.plugins.set('someone-elses', { id: 'someone-elses', version: '1.0.0', enabled: true, config: undefined, health: { loaded: true, declaredTools: [], registeredTools: [], errors: [] } });

    expect(await runSetup(setup(await writeAnswers(h.home)), h.deps)).toBe(0);
    expect(JSON.parse((await readConfig(h)).restore['mind-extensions'])).toEqual(['mind-core', 'mind-mine']);

    expect(await uninstall(h)).toBe(0);
    expect([...h.fake.plugins.keys()].filter((k) => !BUNDLED.test(k)).sort()).toEqual(['mind-users', 'someone-elses']);
    expect((await readConfig(h)).restore['mind-extensions']).toBeUndefined();
  });
});

describe('doctor and extension health', () => {
  it('reports the extensions as healthy after setup', async () => {
    const h = await makeHarness();
    await runSetup(setup(await writeAnswers(h.home)), h.deps);
    h.fake.running = true;
    h.out.length = 0;

    expect(await doctor(h)).toBe(0);
    expect(h.out).toContain('ok    MIND extensions in OpenClaw');
  });

  it('fails with the error and the fix when an extension does not load', async () => {
    const h = await makeHarness();
    await runSetup(setup(await writeAnswers(h.home)), h.deps);
    h.fake.running = true;
    h.fake.plugins.get('mind-core')!.health = { loaded: false, declaredTools: ['mind_status'], registeredTools: [], errors: ['load: Error: Cannot find module zod'] };
    h.out.length = 0;

    expect(await doctor(h)).toBe(1);
    const text = h.out.join('\n');
    expect(text).toContain('FAIL  MIND extensions in OpenClaw');
    expect(text).toContain('mind-core did not load');
    expect(text).toContain('Cannot find module zod');
    expect(text).toContain('did not register its tool mind_status');
    expect(text).toContain('Fix: run `mind setup` to reinstall it');
    expect(text).toContain('openclaw plugins inspect mind-core --runtime');
  });

  it('reinstalls an extension that fails to load when setup runs again', async () => {
    const h = await makeHarness();
    const file = await writeAnswers(h.home);
    await runSetup(setup(file), h.deps);
    h.fake.plugins.get('mind-core')!.health = { loaded: false, declaredTools: ['mind_status'], registeredTools: [], errors: ['broken install'] };
    h.fake.mutations.length = 0;

    // The fake's install writes a healthy plugin, as a fresh install of good code does.
    expect(await runSetup(setup(file), h.deps)).toBe(0);
    expect(h.fake.mutations).toEqual(['installPlugin mind-core']);
  });

  it('fails when the extension is not installed at all', async () => {
    const h = await makeHarness();
    await runSetup(setup(await writeAnswers(h.home)), h.deps);
    h.fake.running = true;
    h.fake.plugins.delete('mind-core');
    h.out.length = 0;

    expect(await doctor(h)).toBe(1);
    expect(h.out.join('\n')).toContain('mind-core is not installed');
  });
});

describe('tool names across extensions', () => {
  it('gives every tool exactly one owner, so no extension shadows another', async () => {
    const owners = new Map<string, string[]>();
    for (const ext of MIND_EXTENSIONS) {
      const manifest = JSON.parse(await readFile(join(ext.path, 'openclaw.plugin.json'), 'utf8')) as { contracts?: { tools?: string[] } };
      for (const tool of manifest.contracts?.tools ?? []) owners.set(tool, [...(owners.get(tool) ?? []), ext.name]);
    }
    expect([...owners].filter(([, by]) => by.length > 1)).toEqual([]);
  });
});

describe('code that goes into a plugin', () => {
  it('never looks for files beside itself, which OpenClaw refuses to package', async () => {
    const found: string[] = [];
    for await (const file of glob('{services,packages,extensions}/*/src/**/*.ts', { cwd: repoRoot })) {
      if (/import\.meta|require\.resolve|__dirname/.test(await readFile(join(repoRoot, file), 'utf8'))) found.push(file);
    }
    expect(found).toEqual([]);
  });
});
