import { mkdtemp, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Deps, Prompts } from '../src/deps.js';
import { MIND_EXTENSIONS, type MindExtension } from '../src/extensions.js';
import { mcpPolicyFile, templatesDir } from '../src/paths.js';
import type { OpenHandsInstaller, OpenHandsState } from '../src/openhands.js';
import type { RuntimeFiles } from '../src/runtime.js';
import { FakeOpenClaw } from './fake-openclaw.js';

/** A runtime of three small files, so a setup test does not bundle the real CLI. */
export const fakeRuntime: RuntimeFiles = new Map([
  ['main.js', '#!/usr/bin/env node\nconsole.log("fake mind runtime");\n'],
  ['mind-runtime.json', '{"mindVersion":"test"}\n'],
  ['templates/roles/builder.md', 'builder\n'],
]);

/** Stands in for the 1 GB download: remembers which homes it installed OpenHands in. */
export function fakeOpenHands(state?: OpenHandsState): OpenHandsInstaller {
  const homes = new Set<string>();
  return {
    state: async (home) => (homes.has(home) ? { kind: 'installed' } : (state ?? { kind: 'missing', reason: 'OpenHands is not installed' })),
    install: async (home) => void homes.add(home),
    remove: async (home) => void homes.delete(home),
  };
}

export interface Harness {
  deps: Deps;
  fake: FakeOpenClaw;
  out: string[];
  home: string;
  promptCalls: string[];
}

const noPrompts = (calls: string[]): Prompts => ({
  askAnswers: async () => {
    calls.push('askAnswers');
    return null;
  },
  askOrchestrator: async () => {
    calls.push('askOrchestrator');
    return null;
  },
  askToken: async () => {
    calls.push('askToken');
    return null;
  },
  confirm: async () => {
    calls.push('confirm');
    return true;
  },
});

export async function makeHarness(
  opts: { fake?: FakeOpenClaw; env?: NodeJS.ProcessEnv; prompts?: Prompts; extensions?: readonly MindExtension[]; openHands?: OpenHandsInstaller } = {},
): Promise<Harness> {
  const fake = opts.fake ?? new FakeOpenClaw();
  const out: string[] = [];
  const promptCalls: string[] = [];
  const home = join(await realpath(await mkdtemp(join(tmpdir(), 'mind-test-'))), 'mind-home');
  const deps: Deps = {
    env: opts.env ?? {},
    nodeVersion: 'v24.23.0',
    templatesDir,
    extensions: opts.extensions ?? MIND_EXTENSIONS,
    mcpPolicyFile,
    buildRuntime: async () => fakeRuntime,
    openHands: opts.openHands ?? fakeOpenHands(),
    homeDir: '/Users/someone',
    platform: 'darwin',
    claudeConfigFile: join(home, '..', 'claude.json'),
    makeOpenClaw: () => fake,
    claudeCode: async () => ({ kind: 'logged-in' }),
    print: (l) => out.push(l),
    prompts: opts.prompts ?? noPrompts(promptCalls),
  };
  return { deps, fake, out, home, promptCalls };
}

export const answersFor = (home: string, extra: Record<string, unknown> = {}) => ({
  persona: { name: 'Jarvis', role: 'chief of staff for engineering' },
  mindHome: home,
  channel: 'none',
  ...extra,
});
