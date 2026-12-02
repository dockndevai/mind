import { mkdtemp, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Deps, Prompts } from '../src/deps.js';
import { MIND_EXTENSIONS, type MindExtension } from '../src/extensions.js';
import { allowlistFile, mcpPolicyFile, templatesDir } from '../src/paths.js';
import { FakeOpenClaw } from './fake-openclaw.js';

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
  opts: { fake?: FakeOpenClaw; env?: NodeJS.ProcessEnv; prompts?: Prompts; extensions?: readonly MindExtension[] } = {},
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
    allowlistFile,
    mcpPolicyFile,
    repoRoot: '/work/mind',
    homeDir: '/Users/someone',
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
