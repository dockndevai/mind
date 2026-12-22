#!/usr/bin/env node
import { graphSimilarJobs, rebuildIfDue } from '@openclaw-mind/graph';
import { rescanIfStale } from '@openclaw-mind/inventory';
import { parseArgs } from 'node:util';
import { OpenClawCli } from './openclaw/cli.js';
import { runDesk } from './commands/desk.js';
import { DEFAULT_OFFICE_PORT, runOffice } from './commands/office.js';
import { detachedJobRunner, detachedReflector } from './detach.js';
import { runBudget } from './commands/budget.js';
import { runDecide, runDecisions } from './commands/decide.js';
import { runDoctor } from './commands/doctor.js';
import { runEvalBanner, realEvalDeps } from './commands/eval.js';
import { runGraph } from './commands/graph.js';
import { runHire } from './commands/hire.js';
import { runJob } from './commands/job.js';
import { runMachine } from './commands/machine.js';
import { runNotify } from './commands/notify.js';
import { runOps, runOpsTick } from './commands/ops.js';
import { runOrchestrator } from './commands/orchestrator.js';
import { runProject, runProjects } from './commands/project.js';
import { runReflect } from './commands/reflect.js';
import { notifyVia, runTriageCommand, settleAndPrint } from './commands/triage.js';
import { runSchedule } from './commands/schedule.js';
import { installService } from './commands/service.js';
import { runResume, runStatus, runStop } from './commands/stop.js';
import { runWatch } from './commands/watch.js';
import { runWorkerCommand } from './commands/worker.js';
import { answersOf } from '@openclaw-mind/contracts';
import { defaultRunners, detachedScheduleLaunchers, ensureDesk, holdAwake, openHarness, triggerReflection, withWorkers } from '@openclaw-mind/harness';
import { createDispatcher } from '@openclaw-mind/notify';
import { ghCli, settleTriage } from '@openclaw-mind/triage';
import { runLearn, runLessons } from './commands/learn.js';
import { runLedger } from './commands/ledger.js';
import { runRoutes } from './commands/routes.js';
import { runApprovals, runAnswer, runAudit, runPolicy } from './commands/policy.js';
import { runMoveIn, runSeed, runMoveOut, runResidents } from './commands/residents.js';
import { runSetup } from './commands/setup.js';
import { runExport } from './commands/export.js';
import { runSkill, runSkills } from './commands/skills.js';
import { runUninstall } from './commands/uninstall.js';
import type { Deps } from './deps.js';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { MIND_EXTENSIONS } from './extensions.js';
import { defaultMindHome, expandHome, mcpPolicyFile, mindCliFile, openHandsDriver, presetsDir, rolesDir, templatesDir } from './paths.js';
import { readConfig } from './config-io.js';
import { openclawAgentTurn } from './openclaw/agent-turn.js';
import { resolveNotifier } from './notify/resolve.js';
import { probeClaudeCode } from './probe.js';
import { openHandsInstaller } from './openhands.js';
import { bundleRuntime, runtimeCliFile } from './runtime.js';
import { clackPrompts } from './prompts.js';
import { execCapture } from './exec.js';
import { followSystemZone, fullyAwake } from './mac-state.js';

const USAGE = `Usage:
  mind setup [--config <file>] [--profile <name>] [--yes]
  mind export <dir> [--home <dir>]   write this Mac's setup answers, budgets and projects, without secrets, for setting up another Mac (ONBOARDING.md)
  mind orchestrator add [--answers <file>] | list | remove <id>   [--profile <name>] [--home <dir>]
  mind doctor [--profile <name>] [--home <dir>]
  mind uninstall [--purge] [--profile <name>] [--home <dir>]
  mind office [--port 4600] [--demo] [--source openclaw|mind] [--no-openclaw] [--profile <name>] [--home <dir>]
  mind learn "<lesson>" [--home <dir>]
  mind lessons [--home <dir>]   what you taught it, and what each orchestrator learned from its own record
  mind reflect [--orchestrator <id>] [--home <dir>]   turn the routing record and ended jobs into lessons now (the watcher does it daily)
  mind decide "<title>" --decision "<text>" --why "<rationale>" [--project <p>] [--home <dir>]
  mind decisions [--project <p>] [--home <dir>]
  mind ledger [--role <r>] [--skills a,b] [--failing] [--home <dir>]
  mind graph build | find <type> [text] | show <id> [--depth n] | similar --repo <path> --type <t> [--text "..."]   one typed graph over everything MIND knows: jobs, repos, projects, agents, skills, lessons, decisions; mind graph for details
  mind routes [--kind <k>] [--orchestrator <id>] [--json] [--home <dir>]
  mind residents [--home <dir>]
  mind residents seed [--preset team] [--home <dir>]
  mind move-in <name> --role <r> --skills a,b [--tier high|mid|low] [--home <dir>]
  mind move-out <id> [--home <dir>]
  mind skills [--home <dir>]
  mind skill propose|review|approve|accept|equip ...   (mind skill for details)
  mind hire --plan <plan.md> [--job <id>] [--home <dir>]   dry run
  mind eval banner [--agent banner] [--case <id>]... [--category <c>] [--baseline <file>] [--tolerance <points>] [--dry-run] [--max-minutes <n>] [--max-cost <usd>] [--profile <name>] [--home <dir>]   score the orchestrator against evals/banner/cases.json with real agent turns
  mind budget [--json] | set <key> <value> [--home <dir>]   spend against the daily cap and each job's estimate; change a limit
  mind triage run [--repo owner/name] | list [--all] | act <id> <label|reply|fix|dismiss> [--home <dir>]   triage new GitHub issues; nothing is written to GitHub without your yes
  mind stop all [--reason "<text>"] [--home <dir>]   kill switch: halt every agent and hold all launches, recoveries and schedules; jobs keep their sessions
  mind resume [--home <dir>]   lift the kill switch: stopped jobs continue where they were
  mind status [--home <dir>]   whether MIND is stopped, and what is running
  mind job new|advance|run|status|estimate|answer|brief|cancel|prune ...   (mind job for details)
  mind desk [--no-open] [--home <dir>]   open the OpenHands desk, where you watch jobs work (this machine only, view-only)
  mind policy check "<command>" [--role r] [--project p] [--cwd dir] [--worktree dir] [--branch b] [--home <dir>]
  mind policy show [--project p] [--home <dir>]
  mind approvals [--home <dir>]   requests waiting for an answer
  mind approve|deny <id> [--home <dir>]
  mind audit [--job <id>] [--since 1d] [--actor a] [--effect allow|ask|deny] [--home <dir>]
  mind policy authorize "<command>" [--role r] [--project p] [--job id] [--actor a] [--cwd dir] [--worktree dir] [--branch b] [--home <dir>]
  mind project add <name> --repo <path> [--max-active <n>] [--policy <file>] [--worker <id>] [--home <dir>]
  mind projects [--home <dir>]
  mind notify test [--dry-run] [--channel whatsapp|telegram|msteams] [--account id] [--profile <name>] [--home <dir>]
  mind schedule list [--json] | add --cadence "daily 09:00" --title "..." <action> | pause|resume|remove|run <id>   recurring jobs, agent check-ins and maintenance (mind schedule for details)
  mind machine scan [--root <dir>]... [--home <dir>]   look at this Mac and tell the orchestrators what is on it and where every git repository lives
  mind machine live   print free disk, memory, CPU load, busiest programs and battery right now
  mind ops check [--json] | report [--send] | fix <fix-id>   check the system's health, print the morning report, or apply a safe fix   (mind ops for details)
  mind watch [--once] [--home <dir>]   sweep running jobs for stalls, dead agents and free queue slots, and message you
  mind watch --install-service [--home <dir>]   write the user service for the watcher, a launchd agent on macOS or a systemd unit on Linux (it does not start it)
  mind worker add|list|remove|serve|connect|status ...   run a project's jobs on another machine that connects out   (mind worker for details)

--home defaults to $MIND_HOME, then ~/mind-home. --profile selects an OpenClaw profile.`;

/** The CLI a user service runs: the copy in MIND home when setup made one, else this checkout's build. */
const serviceCli = (home: string): string => (existsSync(runtimeCliFile(home)) ? runtimeCliFile(home) : mindCliFile);

const deps: Deps = {
  env: process.env,
  nodeVersion: process.version,
  templatesDir,
  extensions: MIND_EXTENSIONS,
  mcpPolicyFile,
  buildRuntime: bundleRuntime,
  openHands: openHandsInstaller(),
  homeDir: homedir(),
  claudeConfigFile: join(homedir(), '.claude.json'),
  makeOpenClaw: (profile) => new OpenClawCli(profile),
  claudeCode: probeClaudeCode,
  print: (line) => console.log(line),
  prompts: clackPrompts,
};

async function main(argv: string[]): Promise<number> {
  process.env['MIND_OPENHANDS_DRIVER'] ??= openHandsDriver;
  const [command, ...rest] = argv;
  const { values, positionals } = parseArgs({
    args: rest,
    allowPositionals: true,
    options: {
      config: { type: 'string' },
      answers: { type: 'string' },
      orchestrator: { type: 'string' },
      profile: { type: 'string' },
      home: { type: 'string' },
      yes: { type: 'boolean', default: false },
      purge: { type: 'boolean', default: false },
      'no-open': { type: 'boolean', default: false },
      port: { type: 'string' },
      demo: { type: 'boolean', default: false },
      decision: { type: 'string' },
      why: { type: 'string' },
      project: { type: 'string' },
      root: { type: 'string', multiple: true },
      role: { type: 'string' },
      skills: { type: 'string' },
      failing: { type: 'boolean', default: false },
      kind: { type: 'string' },
      json: { type: 'boolean', default: false },
      tier: { type: 'string' },
      text: { type: 'string' },
      depth: { type: 'string' },
      file: { type: 'string' },
      by: { type: 'string' },
      evidence: { type: 'string' },
      'needs-tools': { type: 'string' },
      verdict: { type: 'string' },
      notes: { type: 'string' },
      preset: { type: 'string' },
      model: { type: 'string' },
      auto: { type: 'boolean', default: false },
      plan: { type: 'string' },
      job: { type: 'string' },
      repo: { type: 'string' },
      title: { type: 'string' },
      type: { type: 'string' },
      tags: { type: 'string' },
      'plan-first': { type: 'boolean', default: false },
      'brief-file': { type: 'string' },
      runner: { type: 'string' },
      issue: { type: 'string' },
      base: { type: 'string' },
      'older-than': { type: 'string' },
      apply: { type: 'boolean', default: false },
      once: { type: 'boolean', default: false },
      all: { type: 'boolean', default: false },
      reason: { type: 'string' },
      send: { type: 'boolean', default: false },
      source: { type: 'string' },
      cwd: { type: 'string' },
      worktree: { type: 'string' },
      branch: { type: 'string' },
      actor: { type: 'string' },
      since: { type: 'string' },
      effect: { type: 'string' },
      'no-openclaw': { type: 'boolean', default: false },
      'dry-run': { type: 'boolean', default: false },
      agent: { type: 'string' },
      case: { type: 'string', multiple: true },
      category: { type: 'string' },
      baseline: { type: 'string' },
      tolerance: { type: 'string' },
      'max-minutes': { type: 'string' },
      'max-cost': { type: 'string' },
      'install-service': { type: 'boolean', default: false },
      'launch-agents-dir': { type: 'string' },
      'systemd-user-dir': { type: 'string' },
      'token-file': { type: 'string' },
      url: { type: 'string' },
      bind: { type: 'string' },
      'tls-cert': { type: 'string' },
      'tls-key': { type: 'string' },
      'any-interface': { type: 'boolean', default: false },
      worker: { type: 'string' },
      cadence: { type: 'string' },
      prompt: { type: 'string' },
      command: { type: 'string' },
      slot: { type: 'string' },
      'max-active': { type: 'string' },
      policy: { type: 'string' },
      channel: { type: 'string' },
      account: { type: 'string' },
      help: { type: 'boolean', default: false },
    },
  });
  if (values.help) {
    console.log(USAGE);
    return 0;
  }
  const home = expandHome(values.home ?? process.env['MIND_HOME'] ?? defaultMindHome());
  const serviceDirs = { ...(values['launch-agents-dir'] === undefined ? {} : { launchAgentsDir: values['launch-agents-dir'] }), ...(values['systemd-user-dir'] === undefined ? {} : { systemdUserDir: values['systemd-user-dir'] }) };
  switch (command) {
    case 'setup':
      return runSetup({ config: values.config, profile: values.profile, yes: values.yes }, deps);
    case 'export': {
      const [dir] = positionals;
      if (dir === undefined) {
        console.error('Usage: mind export <dir> [--home <dir>]');
        return 2;
      }
      return runExport({ home, dir: expandHome(dir) }, deps);
    }
    case 'orchestrator': {
      const [action, ...args] = positionals;
      return runOrchestrator({ home, action, args, answers: values.answers, profile: values.profile }, deps);
    }
    case 'doctor':
      return runDoctor({ home, profile: values.profile }, deps);
    case 'uninstall':
      return runUninstall({ home, profile: values.profile, purge: values.purge }, deps);
    case 'learn':
      return runLearn({ home, text: positionals.join(' ') }, deps.print);
    case 'lessons':
      return runLessons({ home }, deps.print);
    case 'reflect':
      return runReflect({ home, orchestrator: values.orchestrator }, deps.print);
    case 'decide':
      return runDecide({ home, title: positionals.join(' '), decision: values.decision, why: values.why, project: values.project }, deps.print);
    case 'decisions':
      return runDecisions({ home, project: values.project }, deps.print);
    case 'ledger':
      return runLedger({ home, role: values.role, skills: values.skills, failing: values.failing }, deps.print);
    case 'routes':
      return runRoutes({ home, kind: values.kind, orchestrator: values.orchestrator, json: values.json }, deps.print);
    case 'residents':
      return positionals[0] === 'seed' ? runSeed({ home, presetsDir, preset: values.preset }, deps.print) : runResidents({ home }, deps.print);
    case 'move-in':
      return runMoveIn({ home, name: positionals.join(' '), role: values.role, skills: values.skills, tier: values.tier }, deps.print);
    case 'move-out':
      return runMoveOut({ home, id: positionals.join(' ') }, deps.print);
    case 'skills':
      return runSkills({ home }, deps.print);
    case 'skill': {
      const [action, ...args] = positionals;
      return runSkill(
        { home, action, args, text: values.text, file: values.file, by: values.by, evidence: values.evidence, needsTools: values['needs-tools'], verdict: values.verdict, notes: values.notes, model: values.model, auto: values.auto },
        deps.print,
      );
    }
    case 'hire':
      return runHire({ home, plan: values.plan, job: values.job }, deps.print);
    case 'job': {
      const [action, ...args] = positionals;
      // A job tells the user the moment it needs them or ends, from whichever process moved it.
      const notifier = await resolveNotifier(home, deps);
      const dispatcher = notifier === undefined ? undefined : createDispatcher({ home, notifier });
      const makeHarness = (h: string) =>
        withWorkers(openHarness({
          home: h,
          runners: defaultRunners(),
          rolesDir,
          similarJobs: graphSimilarJobs(h),
          // `mind job run` keeps the Mac from idle sleep while it runs agents.
          keepAwake: (pid) => void holdAwake(pid),
          ...(dispatcher === undefined
            ? {}
            : {
                onEvent: async (event) => {
                  const r = await dispatcher.notify(event);
                  if (r.delivery === 'failed') throw new Error(`the message to you failed: ${r.error ?? 'unknown error'}`);
                },
              }),
        }), { home: h });
      return runJob(
        { home, action, args, repo: values.repo, title: values.title, type: values.type, project: values.project, tags: values.tags, planFirst: values['plan-first'], runner: values.runner, issue: values.issue, orchestrator: values.orchestrator, base: values.base, briefFile: values['brief-file'], text: values.text, file: values.file, olderThan: values['older-than'], apply: values.apply },
        deps.print,
        makeHarness,
      );
    }
    case 'triage': {
      const [action, ...args] = positionals;
      const notifier = action === 'run' ? await resolveNotifier(home, deps) : undefined;
      return runTriageCommand(
        { home, action, args, repo: values.repo, all: values.all },
        deps.print,
        { launch: detachedJobRunner(home), ...(notifier === undefined ? {} : { notify: notifyVia(createDispatcher({ home, notifier })) }) },
      );
    }
    case 'schedule': {
      const [action, ...args] = positionals;
      const read = await readConfig(home);
      const profile = values.profile ?? (read.kind === 'ok' ? answersOf(read.config).profile : undefined);
      const cli = serviceCli(home);
      return runSchedule(
        { home, action, args, json: values.json, cadence: values.cadence, title: values.title, owner: values.orchestrator, repo: values.repo, project: values.project, type: values.type, text: values.text, briefFile: values['brief-file'], agent: values.agent, prompt: values.prompt, command: values.command, maxCost: values['max-cost'], slot: values.slot },
        deps.print,
        {
          harness: () => withWorkers(openHarness({ home, runners: defaultRunners(), rolesDir, similarJobs: graphSimilarJobs(home) }), { home }),
          launch: detachedScheduleLaunchers({ home, cli }),
          turn: openclawAgentTurn({ profile }),
          notifier: () => resolveNotifier(home, deps),
          stayAwake: () => void holdAwake(process.pid),
        },
      );
    }
    case 'stop':
    case 'resume':
    case 'status': {
      const notifier = command === 'status' ? undefined : await resolveNotifier(home, deps);
      const dispatcher = notifier === undefined ? undefined : createDispatcher({ home, notifier });
      const onEvent = dispatcher === undefined ? undefined : async (event: Parameters<typeof dispatcher.notify>[0]): Promise<void> => void (await dispatcher.notify(event));
      const harness = openHarness({ home, runners: defaultRunners(), rolesDir });
      if (command === 'stop') return runStop({ home, target: positionals[0], reason: values.reason, harness, onEvent }, deps.print);
      if (command === 'resume') return runResume({ home, harness, launch: detachedJobRunner(home), onEvent }, deps.print);
      return runStatus({ home, harness }, deps.print);
    }
    case 'eval': {
      if (positionals[0] !== 'banner') {
        console.error('Usage: mind eval banner [--agent banner] [--case <id>]... [--category <c>] [--baseline <file>] [--tolerance <points>] [--dry-run]');
        return 2;
      }
      const num = (name: string, raw: string | undefined): number | undefined | 'bad' => {
        if (raw === undefined) return undefined;
        const n = Number(raw);
        if (raw.trim() === '' || !Number.isFinite(n) || n < 0) {
          console.error(`--${name} must be a number of zero or more, got "${raw}"`);
          return 'bad';
        }
        return n;
      };
      const tolerance = num('tolerance', values.tolerance);
      const maxMinutes = num('max-minutes', values['max-minutes']);
      const maxCostUsd = num('max-cost', values['max-cost']);
      if (tolerance === 'bad' || maxMinutes === 'bad' || maxCostUsd === 'bad') return 2;
      return runEvalBanner(
        { home, agent: values.agent, ids: values.case, category: values.category, baseline: values.baseline, tolerance, dryRun: values['dry-run'], maxMinutes, maxCostUsd },
        realEvalDeps(values.profile, deps.makeOpenClaw(values.profile)),
        deps.print,
      );
    }
    case 'budget': {
      const [action, ...args] = positionals;
      return runBudget({ home, action, args, json: values.json }, deps.print);
    }
    case 'project':
    case 'projects': {
      const [action, ...args] = positionals;
      if (command === 'projects') return runProjects({ home }, deps.print);
      return runProject({ home, action, args, repo: values.repo, maxActive: values['max-active'], policy: values.policy, worker: values.worker }, deps.print);
    }
    case 'graph': {
      const [action, ...args] = positionals;
      return runGraph({ home, action, args, depth: values.depth, since: values.since, repo: values.repo, project: values.project, type: values.type, text: values.text, skills: values.skills }, deps.print);
    }
    case 'machine':
      return runMachine({ home, action: positionals[0], roots: values.root ?? [] }, deps.print);
    case 'notify': {
      const [action] = positionals;
      return runNotify({ home, action, profile: values.profile, channel: values.channel, account: values.account, dryRun: values['dry-run'] }, deps, deps.print);
    }
    case 'policy': {
      const [action, ...args] = positionals;
      const notifier = action === 'authorize' ? await resolveNotifier(home, deps) : undefined;
      return runPolicy({ home, action, args, role: values.role, project: values.project, cwd: values.cwd, worktree: values.worktree, branch: values.branch, actor: values.actor, job: values.job }, deps.print, notifier);
    }
    case 'approvals':
      return runApprovals({ home }, deps.print);
    case 'approve':
    case 'deny': {
      const code = await runAnswer({ home, id: positionals[0], answer: command }, deps.print, { harness: openHarness({ home, runners: defaultRunners(), rolesDir }), launch: detachedJobRunner(home) });
      // An answer to a GitHub write that triage asked about is carried out now, not at the watcher's next sweep.
      await settleAndPrint(home, {}, deps.print).catch(() => undefined);
      return code;
    }
    case 'audit':
      return runAudit({ home, job: values.job, since: values.since, actor: values.actor, effect: values.effect }, deps.print);
    case 'ops': {
      const [action, ...args] = positionals;
      return runOps({ home, action, args, json: values.json, send: values.send, profile: values.profile }, deps, deps.print);
    }
    case 'watch': {
      if (values['install-service']) {
        await installService({ home, mindCli: serviceCli(home), ...serviceDirs }, deps.print);
        return 0;
      }
      const stop = new AbortController();
      process.once('SIGINT', () => stop.abort());
      process.once('SIGTERM', () => stop.abort());
      return runWatch({ home, desk: (h) => ensureDesk(h, openHandsDriver), once: values.once, awake: () => fullyAwake(execCapture), syncZone: followSystemZone(), signal: stop.signal, notifier: await resolveNotifier(home, deps), launch: detachedJobRunner(home), schedules: detachedScheduleLaunchers({ home, cli: serviceCli(home), job: false }), rescan: (h) => rescanIfStale({ home: h }), graph: (h, now) => rebuildIfDue(h, now), reflect: (h, now) => triggerReflection(h, detachedReflector(h, serviceCli(h)), now), settleTriage: (h) => settleTriage(h, { github: ghCli() }), ops: (h, now, send) => runOpsTick(h, deps, now, send) }, deps.print);
    }
    case 'worker': {
      const [action, ...args] = positionals;
      if (values['install-service'] && (action === 'serve' || action === 'connect')) {
        const extra = action === 'serve' ? [...(values.bind === undefined ? [] : ['--bind', values.bind]), ...(values.port === undefined ? [] : ['--port', values.port]), ...(values['tls-cert'] === undefined ? [] : ['--tls-cert', values['tls-cert']]), ...(values['tls-key'] === undefined ? [] : ['--tls-key', values['tls-key']])] : [];
        await installService({ home, mindCli: serviceCli(home), name: action === 'serve' ? 'hub' : 'worker', extra, ...serviceDirs }, deps.print);
        return 0;
      }
      const stop = new AbortController();
      process.once('SIGINT', () => stop.abort());
      process.once('SIGTERM', () => stop.abort());
      return runWorkerCommand(
        { home, action, args, tokenFile: values['token-file'], url: values.url, bind: values.bind, port: values.port, tlsCert: values['tls-cert'], tlsKey: values['tls-key'], anyInterface: values['any-interface'], signal: stop.signal },
        deps,
        deps.print,
        { harness: () => openHarness({ home, runners: defaultRunners(), rolesDir }), launch: detachedJobRunner(home), notifier: () => resolveNotifier(home, deps) },
      );
    }
    case 'desk':
      return runDesk({ home, driver: openHandsDriver, ...(values['no-open'] ? {} : { open: (url: string) => execCapture(process.platform === 'darwin' ? 'open' : 'xdg-open', [url]) }) }, deps.print);
    case 'office': {
      const port = values.port === undefined ? DEFAULT_OFFICE_PORT : Number(values.port);
      if (!Number.isInteger(port) || port < 0 || port > 65535) {
        console.error(`--port must be a number from 0 to 65535, got "${values.port}"`);
        return 2;
      }
      const source = values.source;
      if (source !== undefined && source !== 'openclaw' && source !== 'mind') {
        console.error(`--source must be openclaw or mind, got "${source}"`);
        return 2;
      }
      const server = await runOffice({ port, demo: values.demo, profile: values.profile, home, noOpenclaw: values['no-openclaw'], ...(source === undefined ? {} : { source }) }, deps);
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
