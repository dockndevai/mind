import { openBus } from '@openclaw-mind/agents';
import { PLAN_REVIEW_VERDICTS, PHASE_SPECS, PROGRESS_STATUSES, type Verdict } from '@openclaw-mind/contracts';
import { appendFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { z } from 'zod';
import { exactBashRule } from '@openclaw-mind/policy';
import { git, HARNESS_IDENTITY } from '../git.js';
import type { AgentRun, AgentRunner, RunHandle, RunResult } from '../runner.js';

const behaviorSchema = z.object({
  /** Exit with code 1 and write nothing. */
  fail: z.boolean().optional(),
  /** Never finish. The run ends when it is stopped or times out. */
  stall: z.boolean().optional(),
  /** Leave these sections out of the deliverable. `verdict` leaves the verdict line out of a review. */
  omit: z.array(z.string()).optional(),
  /** Ask the user this through the bus on the first attempt, then carry on. */
  ask: z.string().optional(),
  /** Shell commands this agent tries and the runner refuses, so the harness has denials to audit. */
  denied: z.array(z.string()).optional(),
  /**
   * A command the agent needs and policy asks the user about. Its first run stops at the refusal, like Claude Code
   * does: no deliverable, the command as a denial. Once the user approves it the rule is in the agent's scope and
   * the run goes through. A resumed run that was refused finishes without it.
   */
  needs: z.string().optional(),
  /** Files, path to content, the builder commits on its first attempt and removes on a later one, as when it is told to take a secret out. */
  files: z.record(z.string(), z.string()).optional(),
  /** Stop with the run's own spending cap reached, once. */
  hitBudget: z.boolean().optional(),
  /** Progress lines this agent posts to the harness while it works, as an agent on a team would. */
  progress: z.array(z.object({ status: z.enum(PROGRESS_STATUSES).default('working'), text: z.string().min(1) })).optional(),
});

/** `stub.json` in a job directory scripts the stub for that job. Every key is optional. */
export const stubConfigSchema = z.object({
  /** Keyed by role or agent id. */
  behavior: z.record(z.string(), behaviorSchema).default({}),
  /** Helpers the stub planner asks for in `Agents needed`. */
  helpers: z.array(z.object({ id: z.string(), skills: z.array(z.string()), feeds: z.literal('builder').optional(), scope: z.enum(['phase', 'job']).optional() })).default([]),
  /** What the stub planner lists under "Files likely touched", one path a line. Unset lists free text that names no file. */
  planFiles: z.array(z.string()).optional(),
  /** What the stub planner writes under "Estimate". Left out when unset, as an older plan leaves it out. */
  planEstimate: z.string().optional(),
  /** What the stub planner lists under "Test commands", one a line. The default runs in any checkout and passes. */
  testCommands: z.array(z.string()).default(['git status --short']),
  /** The plan reviewer's verdict for each round, then `pass`. */
  planReviewVerdicts: z.array(z.enum(PLAN_REVIEW_VERDICTS)).default([]),
  reviewVerdict: z.enum(PLAN_REVIEW_VERDICTS).default('pass'),
  /** How long each run takes, so something else can watch it come and go. */
  delayMs: z.number().int().nonnegative().default(0),
  /** What every run reports having spent. Unset reports nothing, as a runner with no usage line would. */
  usage: z.object({ costUsd: z.number().nonnegative(), inputTokens: z.number().int().nonnegative(), outputTokens: z.number().int().nonnegative() }).optional(),
});
export type StubConfig = z.infer<typeof stubConfigSchema>;

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

async function readConfig(jobDir: string): Promise<StubConfig> {
  try {
    return stubConfigSchema.parse(JSON.parse(await readFile(join(jobDir, 'stub.json'), 'utf8')));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return stubConfigSchema.parse({});
    throw e;
  }
}

const SECTION_TEXT: Record<string, string> = {
  Goal: 'Do what the job title says.',
  Acceptance: '- The change exists on the builder branch.',
  'Files likely touched': '- the files named in the job',
  'Test commands': '- npm test',
  'Out of scope': '- anything else',
  Smoke: '- run the main path once',
  Regression: '- existing tests still pass',
  Manual: '- look at the result',
  Automation: '- add a test',
  Summary: 'Done.',
  Actions: '- did the thing',
};

const document = (title: string, sections: readonly string[], omit: readonly string[], extra: Record<string, string> = {}): string =>
  [`# ${title}`, '', ...sections.filter((s) => !omit.includes(s)).flatMap((s) => [`## ${s}`, extra[s] ?? SECTION_TEXT[s] ?? 'ok', ''])].join('\n');

const agentsNeeded = (config: StubConfig): string =>
  config.helpers.length === 0
    ? '- none'
    : config.helpers.map((h) => `- ${h.id}: skills=${h.skills.join(',')}${h.feeds ? ` feeds=${h.feeds}` : ''}${h.scope ? ` scope=${h.scope}` : ''}`).join('\n');

/** Writes what this agent's phase calls for. Returns without writing for a behavior that says to fail. */
async function produce(run: AgentRun, config: StubConfig): Promise<void> {
  const omit = (config.behavior[run.agentId] ?? config.behavior[run.role])?.omit ?? [];
  const [primary] = run.deliverables;
  const write = async (text: string): Promise<void> => {
    if (primary === undefined) return;
    await mkdir(dirname(primary), { recursive: true });
    await writeFile(primary, text);
  };
  switch (run.role) {
    case 'planner':
      return write(
        document(`Plan: ${run.title}`, [...PHASE_SPECS.plan.sections, ...(config.planEstimate === undefined ? [] : ['Estimate'])], omit, {
          'Agents needed': agentsNeeded(config),
          Goal: run.title,
          'Test commands': config.testCommands.map((c) => `- ${c}`).join('\n'),
          ...(config.planEstimate === undefined ? {} : { Estimate: config.planEstimate }),
          ...(config.planFiles === undefined ? {} : { 'Files likely touched': config.planFiles.map((f) => `- ${f}`).join('\n') }),
        }),
      );
    case 'plan-reviewer': {
      const verdict: Verdict = config.planReviewVerdicts[run.round] ?? 'pass';
      if (omit.includes('verdict')) return write('The plan looks fine to me.\n');
      return write(`verdict: ${verdict}\n\n${verdict === 'pass' ? 'The plan is specific enough to build.' : `Round ${run.round + 1} critique: the acceptance criteria are not testable.`}\n`);
    }
    case 'builder': {
      const question = (config.behavior[run.agentId] ?? config.behavior[run.role])?.ask;
      if (question !== undefined && run.attempt === 1) {
        await openBus(dirname(dirname(dirname(run.jobDir))), basename(run.jobDir)).send({ type: 'NeedHuman', from: run.agentId, to: 'harness', payload: { question } });
      }
      await writeFile(join(run.cwd, `stub-${basename(run.jobDir)}-${run.attempt}.txt`), `built by the stub for ${run.title}\n`);
      for (const [file, content] of Object.entries((config.behavior[run.agentId] ?? config.behavior[run.role])?.files ?? {})) {
        if (run.attempt === 1) await writeFile(join(run.cwd, file), content);
        else await rm(join(run.cwd, file), { force: true });
      }
      await git(run.cwd, ['add', '-A']);
      await git(run.cwd, [...HARNESS_IDENTITY, 'commit', '-m', `stub: ${run.title}`]);
      return;
    }
    case 'test-author':
      return write(document(`QA: ${run.title}`, PHASE_SPECS.test.sections, omit));
    case 'reviewer':
      if (omit.includes('verdict')) return write('Ship it.\n');
      return write(`verdict: ${config.reviewVerdict}\n\n${config.reviewVerdict === 'pass' ? 'Reviewed the diff. It does what the plan says.' : 'The diff does not meet the acceptance criteria.'}\n`);
    case 'executor':
      return write(document(`Result: ${run.title}`, PHASE_SPECS.execute.sections, omit));
    default:
      return write(`# Notes from ${run.agentId}\n\nHelper output for ${run.title}.\n`);
  }
}

/**
 * Deterministic stand-in for an agent. It writes canned deliverables and can be scripted through `stub.json` in the job
 * directory to fail, stall, leave a section out, give the plan reviewer a series of verdicts, or take a while.
 */
export function createStubRunner(): AgentRunner {
  return {
    id: 'stub',
    async start(run: AgentRun): Promise<RunHandle> {
      const config = await readConfig(run.jobDir);
      const behavior = config.behavior[run.agentId] ?? config.behavior[run.role] ?? {};
      await mkdir(dirname(run.logFile), { recursive: true });
      await writeFile(run.pidFile, `${process.pid}\n`);
      await appendFile(run.logFile, `stub ${run.agentId} (${run.role}) attempt ${run.attempt} on ${run.model} (session ${run.session.id}${run.session.resume ? ', resumed' : ''})\n`);
      if (run.session.resume) await appendFile(run.logFile, `told: ${run.continuation ?? ''}\n`);
      let stopped = false;
      let timedOut = false;
      let wake: () => void = () => undefined;
      const interrupted = new Promise<void>((r) => (wake = r));
      const timer = setTimeout(() => {
        timedOut = true;
        wake();
      }, run.timeoutMs);
      const work = async (): Promise<RunResult> => {
        if (behavior.stall === true) {
          await interrupted;
          return { code: null, timedOut };
        }
        if (config.delayMs > 0) await Promise.race([sleep(config.delayMs), interrupted]);
        if (stopped || timedOut) return { code: null, timedOut };
        const usage = { costUsd: config.usage?.costUsd ?? 0, ...(config.usage === undefined ? {} : { inputTokens: config.usage.inputTokens, outputTokens: config.usage.outputTokens }) };
        if (behavior.needs !== undefined && !run.session.resume && !run.scope.allow.includes(exactBashRule(behavior.needs))) {
          await appendFile(run.logFile, `stub refused: ${behavior.needs}\n`);
          return { code: 0, timedOut: false, ...usage, turns: 1, denials: [behavior.needs, ...(behavior.denied ?? [])].map((target) => ({ tool: 'Bash', target })) };
        }
        if (behavior.hitBudget === true && run.attempt === 1) {
          await appendFile(run.logFile, 'stub reached its spending cap\n');
          return { code: 1, timedOut: false, ...usage, turns: 1, budget: 'agent_cost' };
        }
        if (behavior.fail === true) {
          await appendFile(run.logFile, 'stub told to fail\n');
          return { code: 1, timedOut: false };
        }
        // A planner works alone and has no bus to post to, so its lines go nowhere, as they would for a real agent.
        for (const line of behavior.progress ?? []) await openBus(dirname(dirname(dirname(run.jobDir))), basename(run.jobDir)).send({ type: 'Progress', from: run.agentId, to: 'harness', payload: line }).catch(() => undefined);
        await produce(run, config);
        await appendFile(run.logFile, 'stub done\n');
        return {
          code: 0,
          timedOut: false,
          ...usage,
          turns: 1,
          ...(behavior.denied === undefined ? {} : { denials: behavior.denied.map((target) => ({ tool: 'Bash', target })) }),
        };
      };
      const done = work().finally(() => clearTimeout(timer));
      return {
        pid: process.pid,
        done,
        stop: () => {
          stopped = true;
          wake();
        },
      };
    },
  };
}
