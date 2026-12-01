#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { OpenClawCli } from './openclaw/cli.js';
import { runDoctor } from './commands/doctor.js';
import { runSetup } from './commands/setup.js';
import { runUninstall } from './commands/uninstall.js';
import type { Deps } from './deps.js';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { MIND_EXTENSIONS } from './extensions.js';
import { allowlistFile, defaultMindHome, expandHome, mcpPolicyFile, templatesDir } from './paths.js';
import { probeClaudeCode } from './probe.js';
import { clackPrompts } from './prompts.js';

const USAGE = `Usage:
  mind setup [--config <file>] [--profile <name>] [--yes]
  mind doctor [--profile <name>] [--home <dir>]
  mind uninstall [--purge] [--profile <name>] [--home <dir>]

--home defaults to $MIND_HOME, then ~/mind-home. --profile selects an OpenClaw profile.`;

const deps: Deps = {
  env: process.env,
  nodeVersion: process.version,
  templatesDir,
  extensions: MIND_EXTENSIONS,
  allowlistFile,
  mcpPolicyFile,
  claudeConfigFile: join(homedir(), '.claude.json'),
  makeOpenClaw: (profile) => new OpenClawCli(profile),
  claudeCode: probeClaudeCode,
  print: (line) => console.log(line),
  prompts: clackPrompts,
};

async function main(argv: string[]): Promise<number> {
  const [command, ...rest] = argv;
  const { values } = parseArgs({
    args: rest,
    options: {
      config: { type: 'string' },
      profile: { type: 'string' },
      home: { type: 'string' },
      yes: { type: 'boolean', default: false },
      purge: { type: 'boolean', default: false },
      help: { type: 'boolean', default: false },
    },
  });
  if (values.help) {
    console.log(USAGE);
    return 0;
  }
  const home = expandHome(values.home ?? process.env['MIND_HOME'] ?? defaultMindHome());
  switch (command) {
    case 'setup':
      return runSetup({ config: values.config, profile: values.profile, yes: values.yes }, deps);
    case 'doctor':
      return runDoctor({ home, profile: values.profile }, deps);
    case 'uninstall':
      return runUninstall({ home, profile: values.profile, purge: values.purge }, deps);
    default:
      console.log(USAGE);
      return command === undefined || command === 'help' ? 0 : 2;
  }
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (e: unknown) => {
    console.error(e instanceof Error ? e.message : String(e));
    process.exit(1);
  },
);
