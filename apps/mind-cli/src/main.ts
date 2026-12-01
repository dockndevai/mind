#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { OpenClawCli } from './openclaw/cli.js';
import { DEFAULT_OFFICE_PORT, runOffice } from './commands/office.js';
import { runDecide, runDecisions } from './commands/decide.js';
import { runDoctor } from './commands/doctor.js';
import { runHire } from './commands/hire.js';
import { runLearn, runLessons } from './commands/learn.js';
import { runLedger } from './commands/ledger.js';
import { runMoveIn, runMoveOut, runResidents } from './commands/residents.js';
import { runSetup } from './commands/setup.js';
import { runSkill, runSkills } from './commands/skills.js';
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
  mind office [--port 4600] [--demo] [--profile <name>] [--home <dir>]
  mind learn "<lesson>" [--home <dir>]
  mind lessons [--home <dir>]
  mind decide "<title>" --decision "<text>" --why "<rationale>" [--project <p>] [--home <dir>]
  mind decisions [--project <p>] [--home <dir>]
  mind ledger [--role <r>] [--skills a,b] [--failing] [--home <dir>]
  mind residents [--home <dir>]
  mind move-in <name> --role <r> --skills a,b [--tier high|mid|low] [--home <dir>]
  mind move-out <id> [--home <dir>]
  mind skills [--home <dir>]
  mind skill propose|review|approve|accept|equip ...   (mind skill for details)
  mind hire --plan <plan.md> [--job <id>] [--home <dir>]   dry run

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
  const { values, positionals } = parseArgs({
    args: rest,
    allowPositionals: true,
    options: {
      config: { type: 'string' },
      profile: { type: 'string' },
      home: { type: 'string' },
      yes: { type: 'boolean', default: false },
      purge: { type: 'boolean', default: false },
      port: { type: 'string' },
      demo: { type: 'boolean', default: false },
      decision: { type: 'string' },
      why: { type: 'string' },
      project: { type: 'string' },
      role: { type: 'string' },
      skills: { type: 'string' },
      failing: { type: 'boolean', default: false },
      tier: { type: 'string' },
      text: { type: 'string' },
      file: { type: 'string' },
      by: { type: 'string' },
      evidence: { type: 'string' },
      'needs-tools': { type: 'string' },
      verdict: { type: 'string' },
      notes: { type: 'string' },
      plan: { type: 'string' },
      job: { type: 'string' },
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
    case 'learn':
      return runLearn({ home, text: positionals.join(' ') }, deps.print);
    case 'lessons':
      return runLessons({ home }, deps.print);
    case 'decide':
      return runDecide({ home, title: positionals.join(' '), decision: values.decision, why: values.why, project: values.project }, deps.print);
    case 'decisions':
      return runDecisions({ home, project: values.project }, deps.print);
    case 'ledger':
      return runLedger({ home, role: values.role, skills: values.skills, failing: values.failing }, deps.print);
    case 'residents':
      return runResidents({ home }, deps.print);
    case 'move-in':
      return runMoveIn({ home, name: positionals.join(' '), role: values.role, skills: values.skills, tier: values.tier }, deps.print);
    case 'move-out':
      return runMoveOut({ home, id: positionals.join(' ') }, deps.print);
    case 'skills':
      return runSkills({ home }, deps.print);
    case 'skill': {
      const [action, ...args] = positionals;
      return runSkill(
        { home, action, args, text: values.text, file: values.file, by: values.by, evidence: values.evidence, needsTools: values['needs-tools'], verdict: values.verdict, notes: values.notes },
        deps.print,
      );
    }
    case 'hire':
      return runHire({ home, plan: values.plan, job: values.job }, deps.print);
    case 'office': {
      const port = values.port === undefined ? DEFAULT_OFFICE_PORT : Number(values.port);
      if (!Number.isInteger(port) || port < 0 || port > 65535) {
        console.error(`--port must be a number from 0 to 65535, got "${values.port}"`);
        return 2;
      }
      const server = await runOffice({ port, demo: values.demo, profile: values.profile }, deps);
      const stop = (): void => void server.close().then(() => process.exit(0));
      process.once('SIGINT', stop);
      process.once('SIGTERM', stop);
      return new Promise<number>(() => undefined);
    }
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
