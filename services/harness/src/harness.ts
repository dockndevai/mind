import { fillSeats, openAgents, parseAgentsNeeded, renderHireInstructions, buildManifest, renderTeamProtocol, withLock, AgentsNeededError } from '@openclaw-mind/agents';
import { claudeToolRules, decide, loadPolicy, openPolicy, READ_ONLY_ROLES } from '@openclaw-mind/policy';
import { hiringHistory, openMemory, priorExperience, renderHiringHistory, renderLessons, renderPriorExperience } from '@openclaw-mind/memory';
import {
  MAX_BRIEF_CHARS,
  PHASE_SPECS,
  isActive,
  isTerminal,
  jobCost,
  jobId as jobIdSchema,
  type AgentPhase,
  type AgentRecord,
  type Job,
  type JobType,
  type ParkApproval,
  type Phase,
  type Resident,
  type RunnerId,
  type LibrarySkill,
  type TemporaryHire,
  type WorkMode,
} from '@openclaw-mind/contracts';
import { randomBytes, randomUUID } from 'node:crypto';
import { appendFile, mkdir, readdir, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { helperSpec, helperSpecFromRecord, phaseSpec, type AgentSpec } from './agent-specs.js';
import { openAlerts } from './alerts.js';
import { bootedAt } from './awake.js';
import { jobBreach, planLimitUsd, runLimitUsd } from './budgets.js';
import { localDayStart, spendSince } from './spend.js';
import { check } from './checks.js';
import { estimateJob, SIMILAR_ASKED, type SimilarJobs } from './estimate.js';
import { openGates } from './gates.js';
import type { GitleaksPort } from './secrets.js';
import type { CommandRunner } from './verify.js';
import { transitionEvents, type EventSink } from './events.js';
import { readWorkNotes, recordJob, renderEarlierWork, workName } from './work-notes.js';
import { paths, readHarnessConfig, readProjectConfig, readTiers } from './files.js';
import { changedFiles, currentBranch, head, pullFastForward, pushBranch, pushTarget, upstreamOf } from './checkout.js';
import { changedLines, commitLeftovers, commitsAhead, git } from './git.js';
import { assemblePrompt, briefUpdatesSince, readRoleTemplate, renderBrief, renderBriefNews, renderHelperOutputs, renderJobContext, SAFETY_RULES } from './instructions.js';
import { ledgerEntries } from './ledger.js';
import { answerWord, approves, lastPhaseFinish, phasesOf } from './machine.js';
import { prepareJavap } from './javap.js';
import { mavenSecrets, prepareMaven } from './maven.js';
import { prepareNpm } from './npm.js';
import { chooseJobSkills, renderSkills, skillsFor } from './job-skills.js';
import type { SkillDirectory } from './skill-directory.js';
import { parsePlanEstimate } from './plan-estimate.js';
import { neighbours, planOverlap, renderOtherWork } from './parallel.js';
import { relevantLessons, relevantProblems, renderPast } from './problems.js';
import { openProjects } from './projects.js';
import { readLessons } from './reflect.js';
import { readInitModel } from './runners/claude.js';
import { isStopped, readStop } from './stop.js';
import { runnerFor, type AgentRun, type Denial, type RunHandle, type RunnerRegistry, type RunResult, type SandboxPlan } from './runner.js';
import { openJobs, TransitionError, type NewEvent } from './store.js';
import { ensureWorktree, removeWorktree, repoRoot, resolveCommit } from './worktrees.js';

export interface HarnessDeps {
  home: string;
  runners: RunnerRegistry;
  now?: () => Date;
  /**
   * Where the role templates are. Only running a phase reads them, so a caller that creates, reads, answers or cancels jobs may omit it.
   * There is no default: a module-relative path would break once the harness is bundled into an OpenClaw plugin.
   */
  rolesDir?: string;
  /**
   * Told when a job parks for the user or ends, the moment it happens. A sink that throws never breaks the job:
   * the failure goes in the job's notes, and the watcher's sweep announces the event again.
   */
  onEvent?: EventSink;
  /** Whether a process exists. Defaults to asking the system. */
  isAlive?: (pid: number) => boolean;
  /** Seconds the machine has been up. Defaults to the system's. A pid written before the boot is not alive, whatever process holds the number now. */
  uptimeSeconds?: () => number;
  /** Called with the pid of a process that runs a job, while `recovery.keepAwake` is on, so a caller can hold the Mac awake for it. */
  keepAwake?: (pid: number) => void;
  /** Signals an agent's process group, as the kill switch does. Defaults to `process.kill(-pid, signal)`. Tests say. */
  killGroup?: (pid: number, signal: NodeJS.Signals) => void;
  /** How long the kill switch waits after SIGTERM before it sends SIGKILL. Defaults to 5000. */
  stopGraceMs?: number;
  /** Runs gitleaks over commits for the secret scan. Defaults to the real tool when `secrets.gitleaks` is on, which does nothing when it is not installed. */
  gitleaks?: GitleaksPort;
  /** Runs a test command of the plan for the verify gate. Defaults to `/bin/sh -c`. */
  verifyRunner?: CommandRunner;
  /** The public skills directory a build may add skills from (ADR-0023). Without it, agents only get what the library has. */
  skillDirectory?: SkillDirectory;
  /** Finds past jobs like a new one, so its estimate rests on comparable history. Without it the estimate uses the project's or the type's. */
  similarJobs?: SimilarJobs;
}

/** What `recover` did. `idle`: nobody runs the job, and no agent died: starting a runner is all it needs. */
export type RecoverResult =
  | { outcome: 'resumed'; agentId: string; phase: AgentPhase; attempt: number; max: number; resumable: boolean }
  /** The job is out of automatic resumes. `note` is the reason to park it with. */
  | { outcome: 'exhausted'; attempts: number; max: number; note: string }
  | { outcome: 'idle' }
  | { outcome: 'declined'; why: string };

const RECOVERY_REASON = 'the Mac slept or restarted';

export interface NewJob {
  repo: string;
  title: string;
  type?: JobType;
  project?: string;
  tags?: string[];
  planFirst?: boolean;
  runner?: RunnerId;
  issue?: string;
  /** The orchestrator that started the job, so its notices go through that orchestrator. */
  orchestrator?: string;
  /** A branch, tag or commit in the repository. Defaults to HEAD. */
  baseRef?: string;
  /** The orchestrator's brief: what the user wants, in more words than the title. Kept as `brief.md` and read by every agent. */
  brief?: string;
  /** Overrides the project's and `harness.json`'s `workMode`. A remote worker passes `worktree`. */
  workMode?: WorkMode;
}

const briefTooLong = (n: number): Error => new Error(`A brief is at most ${MAX_BRIEF_CHARS} characters and this one has ${n}. Cut it down to what the agents need.`);

/** Longest `run` will loop before it gives up, as a guard against a job that never settles. */
const MAX_STEPS = 40;

const noRolesDir = (role: string): never => {
  throw new Error(`cannot run the ${role} phase: this harness was opened without rolesDir`);
};
const isAgentPhase = (p: Phase): p is AgentPhase => p in PHASE_SPECS;
const lineCount = (text: string): number => text.split('\n').filter((l) => l.trim() !== '').length;
const readText = (file: string): Promise<string | undefined> => readFile(file, 'utf8').catch(() => undefined);
const slugify = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24) || 'job';
const commitsText = (n: number): string => `${n} commit${n === 1 ? '' : 's'}`;

/**
 * A direct-mode job holds the project's checkout from the moment it is admitted until it ends, parked or not, so jobs on
 * one checkout run one after another. A job the queue has never admitted holds nothing.
 */
const holdsCheckout = (j: Job): boolean => j.checkout !== undefined && j.worker === undefined && !isTerminal(j.phase) && j.history.some((h) => h.event === 'slot' && h.to !== 'queued');
/** The unfinished job that works, or will work, in this repository's own checkout. */
const checkoutUser = (repo: string, all: readonly Job[]): Job | undefined => all.find((o) => o.repo === repo && o.checkout !== undefined && o.worker === undefined && !isTerminal(o.phase));
const checkoutTaken = (j: Job, all: readonly Job[]): boolean => j.checkout !== undefined && all.some((o) => o.id !== j.id && o.repo === j.repo && holdsCheckout(o));

/** The harness of one MIND home: it creates jobs, starts agents, checks what they produce and moves jobs on. */
/** Downloads and wrappers maven.ts, npm.ts and javap.ts keep in a job directory for its agents. They go when it ends; its records stay. */
const JOB_CACHES = ['maven', 'npm', 'java'] as const;

export function openHarness(deps: HarnessDeps) {
  const { home, runners } = deps;
  const now = deps.now ?? ((): Date => new Date());
  const { rolesDir } = deps;
  const p = paths(home);
  const jobs = openJobs(home, now);
  const memory = openMemory(home, now);
  const community = openAgents(home, now);
  const alerts = openAlerts(home, now);
  const policy = openPolicy(home, { now });
  const gates = openGates({ home, policy, now, ...(deps.gitleaks === undefined ? {} : { gitleaks: deps.gitleaks }), ...(deps.verifyRunner === undefined ? {} : { runner: deps.verifyRunner }) });

  /** Agents this process started and has not seen end, so the kill switch can stop a runner that has no process group of its own. */
  const liveHandles = new Map<string, RunHandle>();

  /** Applies an event, then does what follows from the new state. Returns undefined when the machine refused it, such as after a cancel. */
  async function commit(id: string, event: NewEvent): Promise<Job | undefined> {
    try {
      const { before, after } = await jobs.apply(id, event);
      await settle(before, after);
      return after;
    } catch (e) {
      if (e instanceof TransitionError) {
        await jobs.note(id, `refused ${event.type}: ${e.message}`);
        return undefined;
      }
      throw e;
    }
  }

  async function settle(before: Job, after: Job): Promise<void> {
    await community.endHires(before, after);
    if (isTerminal(after.phase)) await finish(after);
    else if (after.phase === 'need_human') await promote(after.project);
    else if (before.phase !== after.phase) await tell(after, { type: 'PhaseChange', payload: { phase: after.phase } }, (a) => a.status === 'standing');
    await announce(before, after);
  }

  /** Tells the sink what the move is news for. After `finish`, so the cost it reports is the job's final one. */
  async function announce(before: Job, after: Job): Promise<void> {
    if (deps.onEvent === undefined) return;
    try {
      for (const e of await transitionEvents(home, before, after)) await deps.onEvent(e);
    } catch (e) {
      await jobs.note(after.id, `could not tell the user: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  /** Messages to agents still on the team. A job with no team yet, or an agent not on it, is skipped. */
  async function tell(job: Job, message: { type: 'PhaseChange' | 'Teardown'; payload: { phase: string } | { reason: string } }, who: (a: AgentRecord) => boolean): Promise<void> {
    const bus = community.bus(job.id);
    for (const a of job.agents.filter(who)) {
      try {
        await bus.send({ ...message, from: 'harness', to: a.id } as never);
      } catch (e) {
        await jobs.note(job.id, `could not send ${message.type} to ${a.id}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
  }

  /** Notes that cannot be written never stop a job. */
  const noteWork = (job: Job): Promise<void> => recordJob(home, job).catch((e: unknown) => jobs.note(job.id, `could not write the work notes: ${e instanceof Error ? e.message : String(e)}`));

  async function finish(job: Job): Promise<void> {
    await tell(job, { type: 'Teardown', payload: { reason: `the job is ${job.phase}` } }, (a) => a.status === 'standing' || a.status === 'running');
    const { entries } = await memory.ledger.read();
    const filed = new Set(entries.filter((e) => e.job === job.id).map((e) => e.role));
    const at = now().toISOString();
    for (const e of ledgerEntries(job, at).filter((x) => !filed.has(x.role))) await memory.ledger.append(e);
    await jobs.note(job.id, `ledger: ${job.agents.length} entr${job.agents.length === 1 ? 'y' : 'ies'} written`);
    if (job.checkout !== undefined) {
      const n = await commitsAhead(job.repo, job.baseRef, `refs/heads/${job.checkout.branch}`);
      await jobs.note(job.id, `${commitsText(n)} on ${job.checkout.branch} in ${job.repo} stay where they are${job.checkout.push?.ok === true ? ', pushed' : ''}; nothing was reset or discarded`);
    }
    for (const cache of JOB_CACHES) await rm(join(p.jobDir(job.id), cache), { recursive: true, force: true });
    await noteWork(job);
    await alerts.clear(job.id);
    await promote(job.project);
  }

  /**
   * Gives free slots in a project to waiting jobs, oldest first. A new job is admitted or queued here too.
   * Runs under one lock for the machine, whose jobs share `maxRunningJobs`, so two commands cannot both take the last slot.
   */
  async function promote(project: string): Promise<string[]> {
    return withLock(p.lock('slots'), async () => {
      // While the kill switch is thrown nothing is admitted: new jobs wait in the queue.
      const stopped = await isStopped(home);
      const [{ maxActiveJobs }, { maxRunningJobs }] = await Promise.all([readProjectConfig(home, project), readHarnessConfig(home)]);
      let all = (await jobs.list()).jobs;
      const mine = all.filter((j) => j.project === project && j.worker === undefined);
      const running = (of: readonly Job[]): number => of.filter((j) => j.worker === undefined && isActive(j.phase) && j.phase !== 'intake').length;
      let free = Math.min(maxActiveJobs - running(mine), maxRunningJobs - running(all));
      const waiting = mine.filter((j) => j.phase === 'intake' || j.phase === 'queued').sort((a, b) => a.createdAt.localeCompare(b.createdAt));
      const started: string[] = [];
      for (const j of waiting) {
        const granted = !stopped && free > 0 && !checkoutTaken(j, all);
        if (granted) free--;
        if (!granted && j.phase === 'queued') continue;
        const { after } = await jobs.apply(j.id, { type: 'slot', granted });
        all = all.map((x) => (x.id === j.id ? after : x));
        if (granted) started.push(j.id);
      }
      return started;
    });
  }

  async function create(input: NewJob): Promise<Job> {
    const repo = await repoRoot(input.repo);
    const asked = await resolveCommit(repo, input.baseRef ?? 'HEAD');
    const project = input.project ?? (await openProjects(home).forRepo(repo)) ?? basename(repo);
    const parsedProject = jobIdSchema.safeParse(project);
    if (!parsedProject.success) throw new Error(`"${project}" cannot be a project name: use letters, digits and . _ -. Pass --project.`);
    const chosen = input.workMode ?? (await readProjectConfig(home, project)).workMode;
    const mode = chosen ?? (await readHarnessConfig(home)).workMode;
    if (input.title.trim() === '') throw new Error('A job needs a title.');
    const written = input.brief?.trim() ?? '';
    if (written.length > MAX_BRIEF_CHARS) throw briefTooLong(written.length);
    const at = now();
    const id = `${at.toISOString().slice(0, 10).replaceAll('-', '')}-${slugify(input.title)}-${randomBytes(2).toString('hex')}`;
    // One lock, so of two jobs created together only one takes the checkout.
    await withLock(p.lock('create'), async () => {
      const { jobs: others } = await jobs.list();
      // One checkout holds one job's work. Unless direct mode was asked for by name, a job that finds it in use works beside it
      // in worktrees, from the commit the other job started from, so it takes none of that job's unfinished work.
      const user = mode === 'direct' && chosen === undefined ? checkoutUser(repo, others) : undefined;
      const checkout = mode === 'direct' && user === undefined ? await directCheckout(repo, project, input.baseRef, asked) : undefined;
      const baseRef = input.baseRef === undefined && user !== undefined ? user.baseRef : asked;
      const type = input.type ?? 'feature';
      const similar = await deps.similarJobs?.({ repo, project, type, text: input.title }, SIMILAR_ASKED).catch(() => undefined);
      const estimate = estimateJob(others, { type, project, repo, similar });
      await jobs.create({
        id,
        type,
        project,
        title: input.title.trim(),
        ...(input.issue === undefined ? {} : { issue: input.issue }),
        ...(input.orchestrator === undefined ? {} : { orchestrator: input.orchestrator }),
        tags: input.tags ?? [],
        phase: 'intake',
        planRounds: 0,
        planRejections: 0,
        planFirst: input.planFirst ?? false,
        runner: input.runner ?? 'claude',
        repo,
        baseRef,
        ...(checkout === undefined ? {} : { checkout }),
        estimate: { costUsd: estimate.costUsd.median, minutes: estimate.minutes.median, tokens: estimate.tokens.median, basis: estimate.basis },
        createdAt: at.toISOString(),
        updatedAt: at.toISOString(),
        agents: [],
        history: [],
      });
    });
    if (written !== '') await writeFile(join(p.jobDir(id), 'brief.md'), `${written}\n`);
    await noteWork(await jobs.read(id));
    await promote(project);
    return jobs.read(id);
  }

  /** A direct-mode job works on the branch the checkout has now, from its HEAD. */
  async function directCheckout(repo: string, project: string, asked: string | undefined, base: string): Promise<{ branch: string }> {
    const branch = await currentBranch(repo);
    const instead = `or set "workMode": "worktree" in ${p.projectConfig(project)}`;
    if (branch === undefined) throw new Error(`${repo} has no branch checked out (a detached HEAD). A job works on the checked-out branch: check one out, ${instead}.`);
    if (asked !== undefined && base !== (await head(repo))) throw new Error(`A job works on what ${repo} has checked out (${branch}), so it cannot start from ${asked}. Check that out first, ${instead}.`);
    return { branch };
  }

  /**
   * Direct mode, before a build: the checkout must be on the job's branch, clean the first time unless the user said to
   * build on top of their changes, and up to date with its upstream through `git pull --ff-only`. Returns why it is not
   * ready, for the job to park on. Before the first build the job's base moves to the HEAD the build starts from, so
   * the job's commits are counted from there.
   */
  async function prepareCheckout(job: Job, checkout: NonNullable<Job['checkout']>): Promise<NewEvent | undefined> {
    const { repo } = job;
    const blocked = (kind: 'dirty_checkout' | 'checkout_blocked', reason: string): NewEvent => ({ type: 'checkout_blocked', kind, reason });
    const branch = await currentBranch(repo);
    if (branch !== checkout.branch) return blocked('checkout_blocked', `${repo} has ${branch ?? 'a detached HEAD'} checked out, but this job works on ${checkout.branch}. Check out ${checkout.branch} again`);
    const first = !job.agents.some((a) => a.phase === 'build');
    if (first && checkout.dirtyApproved !== true) {
      const changed = await changedFiles(repo);
      if (changed.length > 0) return blocked('dirty_checkout', `${repo} has uncommitted changes in ${changed.length} file${changed.length === 1 ? '' : 's'}`);
    }
    const upstream = await upstreamOf(repo, checkout.branch);
    if (upstream !== undefined) {
      try {
        const { from, to } = await pullFastForward(repo);
        await jobs.note(job.id, from === to ? `git pull --ff-only: ${checkout.branch} is up to date with ${upstream.name}` : `git pull --ff-only: ${checkout.branch} moved from ${from.slice(0, 10)} to ${to.slice(0, 10)}`);
      } catch (e) {
        return blocked('checkout_blocked', `git pull --ff-only from ${upstream.name} failed in ${repo}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    const now = await head(repo);
    if (first && now !== job.baseRef) await commit(job.id, { type: 'base_moved', baseRef: now });
    return undefined;
  }

  // ---- running a phase -------------------------------------------------------------------------------------------

  interface Context {
    residents: Resident[];
    cfg: Awaited<ReturnType<typeof readHarnessConfig>>;
  }

  /** Moves a deliverable that already exists aside as `<name>.round<N>`, so a new run cannot pass on the old file. */
  async function archive(dir: string, file: string): Promise<string | undefined> {
    const from = join(dir, file);
    if ((await readText(from)) === undefined) return undefined;
    const dot = file.lastIndexOf('.');
    const [stem, ext] = [file.slice(0, dot), file.slice(dot)];
    const n = (await readdir(dir)).filter((f) => f.startsWith(`${stem}.round`)).length + 1;
    const to = join(dir, `${stem}.round${n}${ext}`);
    await rename(from, to);
    return to;
  }

  async function helperOutputs(jobDir: string, except: string): Promise<{ id: string; text: string }[]> {
    const dir = join(jobDir, 'helpers');
    const files = (await readdir(dir).catch(() => [] as string[])).filter((f) => f.endsWith('.md') && f !== `${except}.md` && !/\.round\d+\.md$/.test(f)).sort();
    const out: { id: string; text: string }[] = [];
    for (const f of files) {
      const text = (await readText(join(dir, f))) ?? '';
      if (text.trim() !== '') out.push({ id: f.slice(0, -3), text });
    }
    return out;
  }

  /** What earlier jobs here ran into, for the two roles that can plan and work around it. A missing graph or lessons file only leaves its part out. */
  async function pastFor(job: Job, spec: AgentSpec): Promise<{ text: string | undefined; told: NonNullable<AgentRecord['told']> } | undefined> {
    if (spec.role !== 'planner' && spec.role !== 'builder') return undefined;
    const all = (await jobs.list()).jobs;
    const similar = await deps.similarJobs?.({ repo: job.repo, project: job.project, type: job.type, text: job.title }, SIMILAR_ASKED).catch(() => undefined);
    const policyNow = await loadPolicy(home, job.project);
    const asks = (command: string): boolean => {
      const d = decide(policyNow, { actor: spec.id, role: 'builder', cwd: spec.worktree, worktree: spec.worktree, branch: spec.branch, command });
      return !(d.effect === 'allow' && d.level <= 1);
    };
    const problems = relevantProblems(all, job, similar, asks);
    const learned = job.orchestrator === undefined ? [] : relevantLessons(await readLessons(home, job.orchestrator).then((r) => r.lessons, () => []), all, job);
    return { text: renderPast(problems, learned), told: { problems: problems.length, lessons: learned.length } };
  }

  /** The subjects of what the builder committed since a failed test or review sent the work back. */
  async function fixCommits(job: Job): Promise<string | undefined> {
    const sent = job.history.findLast((h) => h.event === 'verify_failed' || /^(verification_failed|review_blocked|review_question|secret_detected) answered/.test(h.note ?? ''));
    const builder = job.agents.find((a) => a.role === 'builder');
    if (sent === undefined || builder === undefined) return undefined;
    const log = await git(builder.worktree, ['log', '--format=%s', '-5', `--since=${sent.at}`, `${job.baseRef}..HEAD`]).catch(() => '');
    return log.trim() === '' ? undefined : `commits: ${log.trim().split('\n').join('; ')}`;
  }

  async function buildPrompt(job: Job, spec: AgentSpec, attempts: number, notes: string[], skills: readonly LibrarySkill[], past?: string): Promise<string> {
    const jobDir = p.jobDir(job.id);
    const bus = community.bus(job.id);
    const manifest = await bus.team().catch(() => undefined);
    const { entries } = await memory.ledger.read();
    const record: Pick<AgentRecord, 'id' | 'role' | 'kind' | 'phase' | 'attempts'> = { id: spec.id, role: spec.role, kind: spec.kind, phase: spec.phase, attempts };
    const hire: TemporaryHire = { id: spec.id, jobId: job.id, skills: spec.skills, tier: spec.tier, model: spec.model, scope: spec.scope, kind: 'hire' };
    const role =
      spec.kind === 'phase'
        ? await readRoleTemplate(rolesDir ?? noRolesDir(spec.role), spec.role)
        : spec.resident === undefined
          ? renderHireInstructions(hire)
          : `You are ${spec.resident.name}, a resident ${spec.resident.role}, helping on job ${job.id}. Your skills: ${spec.skills.join(', ')}.\n- Follow the lead's assignments.\n- Stay inside your skills.\n- Escalate design forks to the lead instead of choosing alone.`;
    const planText = spec.role === 'planner' ? undefined : await readText(join(jobDir, 'plan.md'));
    const builder = job.agents.find((a) => a.role === 'builder');
    const briefFile = join(jobDir, 'brief.md');
    const briefText = ((await readText(briefFile)) ?? '').trim();
    const others = ['planner', 'plan-reviewer', 'builder'].includes(spec.role) ? renderOtherWork(await neighbours(home, job, (await jobs.list()).jobs)) : undefined;
    const work = job.orchestrator === undefined || spec.kind !== 'phase' ? undefined : workName(job.project);
    // Notes that cannot be read cost the agent its background, never the job.
    const earlier = work === undefined ? undefined : renderEarlierWork(await readWorkNotes(home, job.orchestrator ?? '', work).catch(() => undefined), `job ${job.id}`);
    const skillsText = renderSkills(skills, community.library.fileOf, spec.role === 'planner' ? await community.library.list().catch(() => []) : undefined);
    const layers = {
      role,
      persona: spec.resident === undefined ? '' : ((await readText(spec.resident.persona)) ?? ''),
      job: renderJobContext({
        job,
        agent: record,
        jobDir,
        worktree: spec.worktree,
        branch: spec.branch,
        deliverables: spec.deliverables,
        ...(planText === undefined ? {} : { planText }),
        ...((spec.phase === 'test' || spec.phase === 'review') && builder !== undefined ? { builderBranch: builder.branch } : {}),
        notes: spec.role === 'reviewer' ? [...notes, ...(await gates.reviewerNotes(job))] : notes,
      }),
      ...(briefText === '' ? {} : { brief: renderBrief(briefText, briefFile) }),
      ...(earlier === undefined ? {} : { earlier }),
      ...(others === undefined ? {} : { others }),
      ...(skillsText === undefined ? {} : { skills: skillsText }),
      helpers: renderHelperOutputs(await helperOutputs(jobDir, spec.id)),
      team: manifest === undefined ? 'You work alone in this phase. There is no team to message and no inbox to read.' : renderTeamProtocol(manifest, spec.id),
      safety: SAFETY_RULES,
      lessons: renderLessons(await memory.lessons.top(5)),
      experience: renderPriorExperience(priorExperience(entries, spec.kind === 'helper' ? spec.id : spec.role, spec.skills, 5)),
      ...(past === undefined ? {} : { past }),
      ...(spec.role === 'planner' ? { hiring: renderHiringHistory(hiringHistory(entries)) } : {}),
    };
    return assemblePrompt(layers);
  }

  interface Live {
    spec: AgentSpec;
    handle: RunHandle;
  }

  /** Starts one agent: worktree, saved prompt, the run itself, then the record of it. */
  async function launch(job: Job, spec: AgentSpec, ctx: Context): Promise<Live | undefined> {
    if (await isStopped(home)) return undefined;
    const jobDir = p.jobDir(job.id);
    if (job.checkout === undefined) await ensureWorktree({ repo: job.repo, path: spec.worktree, branch: spec.branch, base: spec.baseFrom });
    const notes: string[] = [];
    const deliverable = spec.deliverables[0];
    // An agent picked up where it stopped keeps its files and its prompt: the session already holds both.
    const resuming = job.resume?.agentId === spec.id ? job.resume : undefined;
    // A job-scoped helper is invoked again in later phases, and its earlier notes stay as a round.
    if (resuming === undefined && deliverable !== undefined && (spec.kind === 'phase' || spec.scope === 'job')) {
      const moved = await archive(dirname(deliverable), basename(deliverable));
      if (moved !== undefined) notes.push(`An earlier attempt at ${basename(deliverable)} is kept at ${moved}. Write a new one at ${deliverable}.`);
    }
    if (spec.role === 'planner') {
      const critique = (await readdir(jobDir)).filter((f) => f.startsWith('plan-review.round')).sort().at(-1);
      if (critique !== undefined) notes.push(`The plan reviewer's full critique of the last plan is in ${join(jobDir, critique)}.`);
    }
    const attempts = (job.agents.find((a) => a.id === spec.id)?.attempts ?? 0) + 1;
    const promptFile = join(jobDir, 'agents', `${spec.id}.prompt.md`);
    await mkdir(join(jobDir, 'agents'), { recursive: true });
    // A library that cannot be read costs the agent its skills, never the job.
    const skills = await skillsFor(home, job, { id: spec.id, role: spec.role, equipped: spec.skillsUsed }).catch(() => []);
    let told: AgentRecord['told'];
    if (resuming === undefined || (await readText(promptFile)) === undefined) {
      if ((await readText(promptFile)) !== undefined) await rename(promptFile, join(jobDir, 'agents', `${spec.id}.prompt.${attempts - 1}.md`));
      const past = await pastFor(job, spec);
      told = past?.told;
      await writeFile(promptFile, await buildPrompt(job, spec, attempts, notes, skills, past?.text));
    }
    const policyFor = await loadPolicy(home, job.project);
    const session = resuming === undefined ? { id: randomUUID(), resume: false } : { id: resuming.sessionId, resume: true };
    const sandbox = await sandboxPlan(job, spec, ctx, policyFor.network?.allowedDomains ?? []);
    // An agent that only reads never builds, so it gets no Maven. It still looks inside libraries.
    const realJobDir = await realpath(jobDir);
    const path = process.env['PATH'] ?? '';
    const maven = sandbox === undefined || READ_ONLY_ROLES[spec.role] === 0 ? {} : await prepareMaven(realJobDir, homedir(), path);
    const npm = sandbox === undefined || READ_ONLY_ROLES[spec.role] === 0 ? {} : await prepareNpm(realJobDir);
    const env = { ...npm, ...maven, ...(await prepareJavap(realJobDir, maven['PATH'] ?? path, process.env['JAVA_HOME'])) };
    // A resumed session still holds the brief as it was, so what was added since has to be told.
    const lastStart = job.agents.find((a) => a.id === spec.id)?.startedAt;
    const news = resuming === undefined || lastStart === undefined ? '' : briefUpdatesSince((await readText(join(jobDir, 'brief.md'))) ?? '', lastStart);
    const scope = claudeToolRules(policyFor, spec.role, spec.worktree, {
      jobDir,
      deliverables: spec.deliverables,
      team: (await community.bus(job.id).team().catch(() => undefined)) !== undefined,
      grants: job.grants ?? [],
    });
    const run: AgentRun = {
      jobId: job.id,
      agentId: spec.id,
      role: spec.role,
      phase: spec.phase,
      attempt: attempts,
      round: job.planRounds,
      title: job.title,
      project: job.project,
      cwd: spec.worktree,
      jobDir,
      promptFile,
      logFile: join(jobDir, 'logs', `${spec.id}.log`),
      pidFile: join(jobDir, 'logs', `${spec.id}.pid`),
      model: spec.model,
      timeoutMs: ctx.cfg.phaseTimeoutMinutes * 60_000,
      maxBudgetUsd: runLimitUsd(job, spec.kind, ctx.cfg),
      // The sandbox confines the shell. The Read tool needs its own rule for the same files.
      scope: { ...scope, deny: [...scope.deny, ...(sandbox?.denyRead ?? []).map((f) => `Read(/${f})`)] },
      env,
      session,
      ...(resuming === undefined ? {} : { continuation: news === '' ? resuming.note : `${resuming.note}\n\n${renderBriefNews(news, join(jobDir, 'brief.md'))}` }),
      ...(sandbox === undefined ? {} : { sandbox }),
      deliverables: spec.deliverables,
    };
    const handle = await runnerFor(runners, job.runner).start(run);
    const handleKey = `${job.id}/${spec.id}`;
    liveHandles.set(handleKey, handle);
    void handle.done.finally(() => liveHandles.delete(handleKey)).catch(() => undefined);
    const record: AgentRecord = {
      id: spec.id,
      role: spec.role,
      kind: spec.kind,
      phase: spec.phase,
      tier: spec.tier,
      model: spec.model,
      ...(spec.modelNote === undefined ? {} : { modelNote: spec.modelNote }),
      scope: spec.scope,
      skills: spec.skills,
      skillsUsed: skills.map((s) => s.name),
      ...(spec.feeds === undefined ? {} : { feeds: spec.feeds }),
      resident: spec.resident !== undefined,
      status: 'running',
      sessionId: session.id,
      attempts,
      ...(told === undefined ? {} : { told }),
      ...(handle.pid === undefined ? {} : { pid: handle.pid }),
      branch: spec.branch,
      worktree: spec.worktree,
      startedAt: now().toISOString(),
    };
    if ((await commit(job.id, { type: 'agent_started', agent: record })) === undefined) {
      handle.stop();
      return undefined;
    }
    // The switch may have been thrown between the check above and the start. Halt what just began.
    if (await isStopped(home)) {
      await stopJob(job.id, (await readStop(home))?.reason);
      return undefined;
    }
    if (spec.modelNote !== undefined) await jobs.note(job.id, `${spec.id}: ${spec.modelNote}`);
    try {
      await community.bus(job.id).send({ type: 'Assign', from: 'harness', to: spec.id, payload: { phase: spec.phase, instructions: `Read ${promptFile}` } });
    } catch {
      // not on a team: phases before build have none
    }
    return { spec, handle };
  }

  /**
   * Every tool call the runner refused goes in the audit trail, so the user can see what an agent tried that
   * policy kept from it. What the runner allowed was decided up front from the policy and is not an event.
   */
  async function auditDenials(job: Job, spec: AgentSpec, denials: readonly Denial[]): Promise<void> {
    for (const d of denials) {
      const action = d.target === '' ? d.tool : `${d.tool}: ${d.target}`;
      await policy.audit.append({
        actor: spec.id,
        role: spec.role,
        jobId: job.id,
        project: job.project,
        action,
        level: 2,
        effect: 'deny',
        rule: 'runner:denied',
        reason: `The runner refused ${d.tool} because the policy for a ${spec.role} does not allow it, and a job agent cannot ask the user.`,
      });
    }
    if (denials.length > 0) await jobs.note(job.id, `${spec.id}: ${denials.length} tool call(s) were refused by policy (see "mind audit --job ${job.id}")`);
  }

  /** Files in a job's directory that only the harness writes. A sandboxed shell cannot change them either. */
  const HARNESS_FILES = ['job.json', 'notes.md', 'agents', 'logs'];

  /**
   * What confines an agent's shell (ADR-0006, without containers). Git needs to write outside the worktree to commit:
   * the shared object store, the worktree's own admin directory and the refs and reflogs of this job's branches.
   * Nothing else in the repository is writable, so a command cannot move another branch or edit the repository's config.
   * In direct mode the working directory is the project's checkout and the branch is its own. Its `.git` is inside the
   * working directory, which the sandbox lets the agent write, so the repository's config and hooks are denied by name:
   * the harness runs `git pull` and `git push` there itself, outside the sandbox.
   */
  async function sandboxPlan(job: Job, spec: AgentSpec, ctx: Context, allowedDomains: readonly string[]): Promise<SandboxPlan | undefined> {
    if (!ctx.cfg.sandbox.enabled || job.runner === 'stub') return undefined;
    const worktree = await realpath(spec.worktree);
    const gitDir = (await git(worktree, ['rev-parse', '--absolute-git-dir'])).trim();
    const common = resolve(worktree, (await git(worktree, ['rev-parse', '--git-common-dir'])).trim());
    const jobDir = p.jobDir(job.id);
    const refs = job.checkout === undefined ? ['mind', job.id] : [job.checkout.branch];
    const ref = join(common, 'refs', 'heads', ...refs);
    return {
      allowWrite: [join(common, 'objects'), gitDir, ref, ...(job.checkout === undefined ? [] : [`${ref}.lock`]), join(common, 'logs', 'refs', 'heads', ...refs), ...ctx.cfg.sandbox.extraWritePaths],
      denyWrite: [...HARNESS_FILES.map((f) => join(jobDir, f)), ...(job.checkout === undefined ? [] : [join(common, 'config'), join(common, 'hooks')])],
      denyRead: await mavenSecrets(homedir()),
      allowedDomains: [...allowedDomains],
    };
  }

  /**
   * The tool calls a runner refused that a person could approve: shell commands policy asks about at level 2 or
   * below. Each becomes a request waiting for the user. A command already answered for this agent is not asked
   * again, and anything policy denies outright stays denied.
   */
  async function askAboutDenials(job: Job, spec: AgentSpec, denials: readonly Denial[], sandboxed: boolean): Promise<ParkApproval[]> {
    const worktree = await realpath(spec.worktree).catch(() => spec.worktree);
    const asked: ParkApproval[] = [];
    for (const d of denials) {
      if (d.tool !== 'Bash' || d.target === '' || asked.some((a) => a.command === d.target)) continue;
      if (sandboxed && DOCKER.test(d.target)) {
        await jobs.note(job.id, `${spec.id} tried "${d.target}": the sandbox keeps agents from Docker, so a yes would not help and nobody was asked`);
        continue;
      }
      const e = await policy.escalate({ input: { actor: spec.id, role: spec.role, cwd: worktree, worktree, branch: spec.branch, command: d.target }, jobId: job.id, project: job.project });
      if (e.approval !== undefined) asked.push({ id: e.approval.id, command: d.target, grants: e.grants, status: 'pending' });
      else if (e.refused === 'answered') await jobs.note(job.id, `${spec.id} tried "${d.target}" again after the request for it was answered, so it was not asked about again`);
    }
    return asked;
  }

  /**
   * Whether an agent that only reads finished its work despite the calls it was refused: it ended well and wrote its
   * deliverable in this run. It has already worked around the refusal, so asking the user would stop a finished phase
   * and pay for it twice. A builder or a reviewer still asks: a refused install or test run can leave its work unproven.
   */
  async function finishedAnyway(job: Job, spec: AgentSpec, startedAt: number, result: RunResult): Promise<boolean> {
    const file = spec.deliverables[0];
    if (READ_ONLY_ROLES[spec.role] !== 0 || file === undefined || result.code !== 0 || result.budget !== undefined) return false;
    if (((await readText(file)) ?? '').trim() === '') return false;
    // A plan from an earlier round proves nothing, unless this run carried on the session that wrote it.
    return job.resume?.agentId === spec.id || (await stat(file)).mtimeMs >= startedAt;
  }

  /** A line that starts with Docker. */
  const DOCKER = /^\s*docker(-compose)?\s/;

  const CHANGES_CODE = new Set(['builder', 'test-author', 'executor', 'helper']);

  /**
   * Runs these agents side by side and records how each ended. `parked`: an agent's ending took the job out of its phase.
   * The job file cannot say so afterwards: telling the user can take as long as their answer, which puts the job back in the same phase.
   */
  async function execute(job: Job, specs: readonly AgentSpec[], ctx: Context): Promise<{ timedOut: boolean; cancelled: boolean; parked: boolean }> {
    const startedAt = Date.now();
    const live = (await Promise.all(specs.map((s) => launch(job, s, ctx)))).filter((l): l is Live => l !== undefined);
    let timedOut = false;
    let parked = false;
    let cancelled = live.length < specs.length;
    await Promise.all(
      live.map(async ({ spec, handle }) => {
        const result = await handle.done;
        if (result.timedOut) {
          timedOut = true;
          for (const other of live) other.handle.stop();
        }
        if (timedOut) return;
        if (CHANGES_CODE.has(spec.role) && (await commitLeftovers(spec.worktree, `mind: uncommitted work of ${spec.id}`).catch(() => false))) {
          await jobs.note(job.id, `${spec.id} left uncommitted changes; the harness committed them`);
        }
        const file = spec.deliverables[0];
        const text = file === undefined ? undefined : await readText(file);
        const outputLines = text !== undefined ? lineCount(text) : spec.role === 'builder' ? await changedLines(spec.worktree, job.baseRef) : 0;
        await auditDenials(job, spec, result.denials ?? []);
        const exit = {
          agentId: spec.id,
          code: result.code,
          outputLines,
          ...(result.costUsd === undefined ? {} : { costUsd: result.costUsd }),
          ...(result.inputTokens === undefined ? {} : { inputTokens: result.inputTokens, outputTokens: result.outputTokens ?? 0 }),
          ...(result.turns === undefined ? {} : { turns: result.turns }),
          ...(result.error === undefined ? {} : { error: result.error }),
        };
        const denials = result.denials ?? [];
        const asked = denials.length === 0 || (await finishedAnyway(job, spec, startedAt, result)) ? [] : await askAboutDenials(job, spec, denials, ctx.cfg.sandbox.enabled);
        const limit = runLimitUsd(job, spec.kind, ctx.cfg);
        const after = await commit(
          job.id,
          asked.length > 0
            ? { type: 'agent_blocked', ...exit, block: { kind: 'approval', approvals: asked } }
            : result.budget === undefined
              ? { type: 'agent_exited', ...exit }
              : { type: 'agent_blocked', ...exit, block: { kind: 'budget', budget: result.budget, limit, spent: result.costUsd ?? limit } },
        );
        if (after === undefined) cancelled = true;
        else if (after.phase !== job.phase) parked = true;
      }),
    );
    return { timedOut, cancelled, parked };
  }

  async function ensureTeam(job: Job, helpers: readonly AgentSpec[]): Promise<void> {
    const bus = community.bus(job.id);
    if ((await bus.team().catch(() => undefined)) !== undefined) return;
    const later = phasesOf(job).filter((x) => x === 'test' || x === 'review').map((x) => ({ id: PHASE_SPECS[x].role, role: PHASE_SPECS[x].role }));
    const members = [{ id: 'builder', role: 'builder' }, ...helpers.map((h) => ({ id: h.id, role: 'helper' })), ...later];
    await bus.createTeam(buildManifest(job.id, members, now(), 'builder'));
  }

  /**
   * A job-scoped helper has been on the team since build and is needed again in each phase after. Its notes are stale
   * once a phase has finished since it last ran. A helper that never ran has no record and is not stale, only unfinished.
   */
  function staleHelper(job: Job, id: string): boolean {
    const a = job.agents.find((x) => x.id === id);
    return a !== undefined && a.kind === 'helper' && a.scope === 'job' && a.status === 'standing' && (a.endedAt === undefined || Date.parse(a.endedAt) <= lastPhaseFinish(job));
  }

  /** A phase after build: its agent, preceded or joined by the job-scoped helpers whose notes have gone stale. */
  function laterStages(job: Job, ctx: Context, tiers: Awaited<ReturnType<typeof readTiers>>, phase: AgentPhase): AgentSpec[][] {
    const primary = phaseSpec({ home, job, phase, tiers, residents: ctx.residents });
    const helpers = job.agents.filter((a) => staleHelper(job, a.id)).map((a) => ({ ...helperSpecFromRecord(home, job, a, ctx.residents), phase }));
    const feeders = helpers.filter((h) => h.feeds === 'builder');
    const alongside = helpers.filter((h) => h.feeds !== 'builder');
    return feeders.length > 0 ? [feeders, [primary, ...alongside]] : [[primary, ...alongside]];
  }

  /** The agents of a build phase, in the order they must start. A helper that feeds the builder goes first. */
  async function buildStages(job: Job, ctx: Context, tiers: Awaited<ReturnType<typeof readTiers>>): Promise<AgentSpec[][] | { missing: string[] }> {
    const builder = phaseSpec({ home, job, phase: 'build', tiers, residents: ctx.residents });
    let helpers: AgentSpec[];
    const hired = job.agents.filter((a) => a.kind === 'helper');
    if (hired.length > 0) helpers = hired.map((r) => helperSpecFromRecord(home, job, r, ctx.residents));
    else {
      try {
        const seats = parseAgentsNeeded((await readText(join(p.jobDir(job.id), 'plan.md'))) ?? '');
        const { entries } = await memory.ledger.read();
        const decisions = fillSeats(job.id, seats, ctx.residents, entries);
        helpers = decisions.map((decision) => helperSpec({ home, job, decision, tiers }));
        await jobs.note(job.id, decisions.length === 0 ? 'hiring: the plan needs no helpers' : `hiring: ${decisions.map((d) => `${d.seat.id} -> ${d.agent.id} (${d.reason})`).join('; ')}`);
      } catch (e) {
        if (e instanceof AgentsNeededError) return { missing: e.problems.map((x) => `plan.md: Agents needed: ${x}`) };
        throw e;
      }
    }
    await ensureTeam(job, helpers);
    if (!(await isStopped(home))) {
      const planText = (await readText(join(p.jobDir(job.id), 'plan.md'))) ?? '';
      const seats = helpers.map((h) => ({ id: h.id, skills: h.skills, ...(h.id.startsWith('hire-') ? { seat: h.id.slice('hire-'.length) } : {}) }));
      const chosen = await chooseJobSkills({ home, runner: runnerFor(runners, job.runner), now, ...(deps.skillDirectory === undefined || job.runner === 'stub' ? {} : { directory: deps.skillDirectory }) }, job, planText, seats).catch((e: unknown) => [`skills: none were chosen: ${e instanceof Error ? e.message : String(e)}`]);
      for (const line of chosen) await jobs.note(job.id, line);
    }
    const todo = (s: AgentSpec): Promise<boolean> =>
      s.kind === 'helper' ? (staleHelper(job, s.id) ? Promise.resolve(true) : readText(s.deliverables[0] ?? '').then((t) => (t ?? '').trim() === '')) : Promise.resolve(true);
    const pending = (await Promise.all(helpers.map(async (h) => ((await todo(h)) ? h : undefined)))).filter((h): h is AgentSpec => h !== undefined);
    const feeders = pending.filter((h) => h.feeds === 'builder');
    const alongside = pending.filter((h) => h.feeds !== 'builder');
    return feeders.length > 0 ? [feeders, [builder, ...alongside]] : [[builder, ...alongside]];
  }

  /** Runs one phase of a job from start to the next state: agents, then the deliverable check, then the transition. */
  async function advance(id: string): Promise<Job> {
    const job = await jobs.read(id);
    if (job.phase === 'intake' || job.phase === 'queued') {
      await promote(job.project);
      return jobs.read(id);
    }
    if (!isAgentPhase(job.phase)) return job;
    // Stopped: no phase starts. The job stays where it is until `mind resume`.
    if (await isStopped(home)) return job;
    const phase = job.phase;
    const ctx: Context = { residents: await community.roster.list(), cfg: await readHarnessConfig(home) };
    const tiers = await readTiers(home);
    const jobDir = p.jobDir(id);

    const breach = jobBreach(job, ctx.cfg.budgets, spendSince((await jobs.list()).jobs, localDayStart(now()).getTime()));
    if (breach !== undefined) return (await commit(id, { type: 'budget_exceeded', ...breach })) ?? (await jobs.read(id));

    // The harness's own gates run before an agent that reads the work starts. A resumed agent was already past them.
    if (job.resume === undefined) {
      for (const event of await gates.before(job, phase, ctx.cfg)) {
        const moved = await commit(id, event);
        if (moved === undefined || moved.phase !== phase) return moved ?? (await jobs.read(id));
      }
    }

    if (phase === 'build' && job.checkout !== undefined) {
      const blocked = await prepareCheckout(job, job.checkout);
      if (blocked !== undefined) return (await commit(id, blocked)) ?? (await jobs.read(id));
    }

    const planned: AgentSpec[][] | { missing: string[] } = phase === 'build' ? await buildStages(job, ctx, tiers) : laterStages(job, ctx, tiers, phase);
    if (!Array.isArray(planned)) return (await commit(id, { type: 'outputs_missing', missing: planned.missing })) ?? (await jobs.read(id));
    // Agents that share one checkout cannot work in it at once: in direct mode each runs alone, in the stages' order.
    const stages = job.checkout === undefined ? planned : planned.flatMap((stage) => stage.map((s) => [s]));

    for (const [i, stage] of stages.entries()) {
      const { timedOut, cancelled, parked } = await execute(await jobs.read(id), stage, ctx);
      if (cancelled || parked) return jobs.read(id);
      if (timedOut) return (await commit(id, { type: 'timeout' })) ?? (await jobs.read(id));
      const current = await jobs.read(id);
      if (current.phase !== phase) return current;
      if (i < stages.length - 1) {
        const missing: string[] = [];
        for (const s of stage) if (s.kind === 'helper' && ((await readText(s.deliverables[0] ?? '')) ?? '').trim() === '') missing.push(`helpers/${s.id}.md`);
        if (missing.length > 0) return (await commit(id, { type: 'outputs_missing', missing, blame: stage.map((s) => s.id) })) ?? (await jobs.read(id));
      }
    }

    const asked = await pendingQuestion(await jobs.read(id));
    if (asked !== undefined) return (await commit(id, { type: 'question', ...asked })) ?? (await jobs.read(id));

    const result = await check(jobDir, phase);
    const clash = phase === 'plan_review' && result.verdict === 'pass' ? await planClash(job) : undefined;
    const planEstimate = phase === 'plan_review' ? parsePlanEstimate((await readText(join(jobDir, 'plan.md'))) ?? '') : undefined;
    const push = phase === 'review' && result.verdict === 'pass' && job.checkout !== undefined ? await pushTarget(job.repo, job.checkout.branch) : undefined;
    const fix = phase === 'build' ? await fixCommits(await jobs.read(id)) : undefined;
    const event: NewEvent = clash !== undefined
      ? { type: 'plan_overlap', other: clash.job.id, otherTitle: clash.job.title, files: clash.files }
      : !result.ok
      ? { type: 'outputs_missing', missing: result.missing, ...(result.noVerdict === true ? { noVerdict: true } : {}), ...(result.blame === undefined ? {} : { blame: result.blame }) }
      : result.verdict !== undefined
        ? { type: 'verdict', verdict: result.verdict, ...(result.critique === undefined ? {} : { critique: result.critique }), ...(push === undefined ? {} : { push }), ...(planEstimate === undefined ? {} : { planned: planEstimate }) }
        : { type: 'outputs_ok', ...(fix === undefined ? {} : { fix }) };
    const after = await commit(id, event);
    if (after !== undefined && phase === 'plan_review' && after.phase === 'plan') {
      const moved = await archive(jobDir, 'plan-review.md');
      if (moved !== undefined) await jobs.note(id, `plan-review.md archived to ${basename(moved)}`);
    }
    return after ?? jobs.read(id);
  }

  /** Whether the plan that just passed review shares files with a job on the same repository that is already past planning. */
  async function planClash(job: Job): Promise<{ job: Job; files: string[] } | undefined> {
    const plan = await readText(join(p.jobDir(job.id), 'plan.md'));
    return plan === undefined ? undefined : planOverlap(plan, job, await neighbours(home, job, (await jobs.list()).jobs));
  }

  async function pendingQuestion(job: Job): Promise<{ asker: string; question: string; messageId: string } | undefined> {
    try {
      const { messages } = await community.bus(job.id).read('harness', job.inboxCursor === undefined ? {} : { since: job.inboxCursor });
      const m = messages.find((x) => x.type === 'NeedHuman');
      return m?.type === 'NeedHuman' ? { asker: m.from, question: m.payload.question, messageId: m.id } : undefined;
    } catch {
      return undefined;
    }
  }

  const leaseFile = (id: string): string => join(p.jobDir(id), 'run.lock');
  const alive = deps.isAlive ?? ((pid: number): boolean => {
    try {
      process.kill(pid, 0);
      return true;
    } catch (e) {
      return (e as NodeJS.ErrnoException).code === 'EPERM';
    }
  });

  /** The process running this job, when there is one: the one that holds its lease and is still alive. */
  async function runnerOf(id: string): Promise<number | undefined> {
    const pid = Number((await readText(leaseFile(id)))?.trim());
    if (!Number.isInteger(pid) || pid <= 0 || !alive(pid)) return undefined;
    const written = await stat(leaseFile(id)).then((s) => s.mtimeMs, () => 0);
    return written >= bootedAt(now().getTime(), deps.uptimeSeconds?.()) ? pid : undefined;
  }

  /** One process runs a job at a time. A lease left by a process that died is taken over. */
  async function lease(id: string): Promise<() => Promise<void>> {
    // Check and write under one lock, so two runners started at once cannot both take the lease.
    await withLock(leaseFile(id), async () => {
      const holder = await runnerOf(id);
      if (holder !== undefined && holder !== process.pid) throw new Error(`job ${id} is already being run by process ${holder}`);
      await writeFile(leaseFile(id), `${process.pid}\n`);
    });
    return () => rm(leaseFile(id), { force: true });
  }

  /** Advances the job until it ends, parks, or waits in the queue. Returns the job as it then stands. */
  async function run(id: string, onStep?: (job: Job) => void): Promise<Job> {
    const release = await lease(id);
    try {
      // Only real agents are worth keeping the Mac awake for: the stub runner finishes at once.
      if (deps.keepAwake !== undefined && (await jobs.read(id)).runner !== 'stub' && (await readHarnessConfig(home)).recovery.keepAwake) deps.keepAwake(process.pid);
      return await runLoop(id, onStep);
    } finally {
      await release();
    }
  }

  async function runLoop(id: string, onStep?: (job: Job) => void): Promise<Job> {
    let job = await jobs.read(id);
    for (let step = 0; step < MAX_STEPS; step++) {
      // The user may have answered while they were being told, and this process still holds the job's lease.
      if (job.phase === 'need_human') job = await jobs.read(id);
      if (isTerminal(job.phase) || job.phase === 'need_human') return job;
      const before = `${job.phase}:${job.updatedAt}`;
      job = await advance(id);
      onStep?.(job);
      if (job.phase === 'queued' || job.phase === 'intake') return job;
      if (`${job.phase}:${job.updatedAt}` === before) return job;
    }
    throw new Error(`job ${id} did not settle after ${MAX_STEPS} steps`);
  }

  /**
   * Moves jobs parked on approval requests along when those requests have been answered or have expired, whoever
   * answered them: `mind approve`, the persona, or time. Idempotent, so every place that answers calls it and the
   * watcher calls it again. Returns the jobs that are working again.
   */
  async function resumeApproved(): Promise<string[]> {
    const resumed: string[] = [];
    // Answers wait while stopped: they are applied by the first call after `mind resume`.
    if (await isStopped(home)) return resumed;
    for (const job of (await jobs.list()).jobs.filter((j) => j.worker === undefined && j.phase === 'need_human' && j.park?.kind === 'awaiting_approval')) {
      const approvals = await policy.approvals(job.project);
      for (const waiting of (job.park?.approvals ?? []).filter((a) => a.status === 'pending')) {
        const found = await approvals.get(waiting.id);
        if (found?.status === 'pending') continue;
        const status = found?.status === 'approved' ? 'approved' : found?.status === 'expired' ? 'expired' : 'denied';
        await commit(job.id, { type: 'approval_answered', approvalId: waiting.id, status, ...(found?.answer === undefined ? {} : { answer: found.answer }) });
      }
      const now = await jobs.read(job.id);
      if (now.phase === 'queued') await promote(now.project);
      const after = await jobs.read(job.id);
      if (isActive(after.phase) && after.phase !== 'intake') resumed.push(job.id);
    }
    return resumed;
  }

  /**
   * Picks a job up after its agents died, as when the Mac slept or restarted: marks them lost and, when the lead agent
   * had a Claude session, queues that session to continue where it stopped. It starts nothing: whoever called starts
   * the job's runner (`mind job run`), which holds the lease, so a second call finds a runner or no running agent and does nothing.
   * `agentIds` are the agents to treat as dead. Without them, every running agent whose process is gone.
   * `manual` is a person's request: it ignores `autoResume` and the limit, and still counts as a recovery.
   */
  async function recover(id: string, opts: { agentIds?: readonly string[]; manual?: boolean } = {}): Promise<RecoverResult> {
    const job = await jobs.read(id);
    if (job.worker !== undefined) return { outcome: 'declined', why: `it runs on worker ${job.worker}, which recovers its own jobs` };
    if (!isActive(job.phase) || job.phase === 'intake') return { outcome: 'declined', why: `it is ${job.phase === 'need_human' ? 'waiting for you' : job.phase}, not working` };
    if (await isStopped(home)) return { outcome: 'declined', why: 'MIND is stopped on purpose. Run "mind resume" first' };
    const config = (await readHarnessConfig(home)).recovery;
    if (opts.manual !== true && !config.autoResume) return { outcome: 'declined', why: 'automatic resume is off' };
    const runner = await runnerOf(id);
    if (runner !== undefined) return { outcome: 'declined', why: `process ${runner} is still running it` };
    const running = job.agents.filter((a) => a.status === 'running');
    const gone = running.filter((a) => (opts.agentIds === undefined ? a.pid !== undefined && !alive(a.pid) : opts.agentIds.includes(a.id)));
    if (gone.length === 0) return running.length === 0 ? { outcome: 'idle' } : { outcome: 'declined', why: `${running.map((a) => a.id).join(', ')} still runs` };
    const attempts = job.recoveries?.length ?? 0;
    if (opts.manual !== true && attempts >= config.maxAutoResumes) {
      const lead = gone.find((a) => a.kind === 'phase' && a.phase === job.phase) ?? gone[0];
      const note = `the ${lead?.role ?? 'agent'}'s process disappeared (${RECOVERY_REASON}) and MIND has already resumed this job ${attempts} time${attempts === 1 ? '' : 's'}. Reply with anything to resume it again, or cancel it`;
      return { outcome: 'exhausted', attempts, max: config.maxAutoResumes, note };
    }
    const lead = gone.find((a) => a.kind === 'phase' && a.phase === job.phase) ?? (gone[0] as AgentRecord);
    const log = await readText(join(p.jobDir(id), 'logs', `${lead.id}.log`));
    // A session exists once Claude Code has logged its init line. A run that died before that starts over.
    const resumable = lead.sessionId !== undefined && log !== undefined && readInitModel(log) !== undefined;
    const after = await commit(id, { type: 'agent_recovered', agentIds: gone.map((a) => a.id), reason: RECOVERY_REASON, resumable });
    if (after === undefined) return { outcome: 'declined', why: 'another process recovered it first' };
    return { outcome: 'resumed', agentId: lead.id, phase: job.phase as AgentPhase, attempt: after.recoveries?.length ?? attempts + 1, max: config.maxAutoResumes, resumable };
  }

  /** Answers every request a job waits on with the same words, as `mind job answer` does for an approval park. */
  async function answerApprovals(job: Job, text: string): Promise<void> {
    const approvals = await policy.approvals(job.project);
    for (const a of (job.park?.approvals ?? []).filter((x) => x.status === 'pending')) await approvals.resolve(a.id, text, 'user');
    await resumeApproved();
  }

  /** Direct mode: pushes the job's branch to its upstream, as the user asked, and records what happened. */
  async function push(job: Job): Promise<Job> {
    if (job.checkout === undefined) throw new Error(`job ${job.id} has no checkout of its own to push`);
    const found = await gates.scanPush(job, await readHarnessConfig(home));
    if (found.length > 0) {
      await jobs.note(job.id, `git push of ${job.checkout.branch} refused: the secret scan found ${found.length} possible secret${found.length === 1 ? '' : 's'} in the commits`);
      await commit(job.id, { type: 'secrets_found', findings: found, atPush: true });
      return jobs.read(job.id);
    }
    const result = await pushBranch(job.repo, job.checkout.branch);
    const where = `${result.remote} ${result.target}`;
    await jobs.note(job.id, result.ok ? `git push: ${commitsText(result.commits)} of ${job.checkout.branch} pushed to ${where}` : `git push of ${job.checkout.branch} to ${where} failed: ${result.detail}`);
    await commit(job.id, { type: 'push_result', push: result });
    return jobs.read(job.id);
  }

  /** What a yes to a held plan lets the job spend: the plan's own limit, or the smaller amount the user named. */
  async function approvedBudget(job: Job, text: string, asked: number | undefined): Promise<number | undefined> {
    const limit = job.park?.kind === 'plan_hold' && approves(text) ? planLimitUsd(job, (await readHarnessConfig(home)).budgets) : undefined;
    if (asked === undefined) return limit;
    if (limit === undefined) throw new Error('a budget goes only with a yes to a held plan that gives its own estimate');
    if (asked > limit) throw new Error(`the plan's estimate allows at most $${limit}. Approve that or less`);
    const spent = jobCost(job).costUsd;
    if (asked <= spent) throw new Error(`the job has already spent $${spent.toFixed(2)}, so the budget must be more than that`);
    return asked;
  }

  async function answer(id: string, text: string, opts: { budgetUsd?: number } = {}): Promise<Job> {
    const before = await jobs.read(id);
    const park = before.park;
    const budgetUsd = await approvedBudget(before, text, opts.budgetUsd);
    if (park?.kind === 'awaiting_approval') {
      await answerApprovals(before, text);
      return jobs.read(id);
    }
    if (park?.kind === 'push_approval' && answerWord(text) === 'push') return push(before);
    const allowing = park?.kind === 'secret_detected' && answerWord(text) === 'allow';
    const { after } = await jobs.apply(id, { type: 'human_answer', answer: text, ...(budgetUsd === undefined ? {} : { budgetUsd }) }).catch((e: unknown) => {
      throw e instanceof TransitionError ? new Error(e.message) : e;
    });
    if (allowing) await gates.auditAllowed(before, park.findings ?? []);
    if (park?.kind === 'agent_question' && park.asker !== undefined) {
      await community.bus(id).send({ type: 'HumanAnswer', from: 'harness', to: park.asker, payload: { answer: text } }).catch(() => undefined);
    }
    await settle(before, after);
    await promote(after.project);
    // Findings at the push that the user allowed: the user's reply also meant to push, so the harness pushes now.
    if (allowing && park.atPush === true) return push(await jobs.read(id));
    return jobs.read(id);
  }

  /**
   * The kill switch for one job: parks it `stopped` with its session kept, then ends its agents. The event comes first, so
   * the runner that reports each exit finds the job already parked and recovery never sees a crash. Returns the job as it was
   * before, or undefined when it had no running agent to stop. Worktrees and branches are not touched.
   */
  async function stopJob(id: string, reason?: string): Promise<Job | undefined> {
    const before = await jobs.read(id);
    const running = before.agents.filter((a) => a.status === 'running');
    const lead = running.find((a) => a.kind === 'phase' && a.phase === before.phase) ?? running[0];
    if (lead === undefined || before.worker !== undefined) return undefined;
    // A session exists once Claude Code has logged its init line. A run that never got that far starts over on resume.
    const log = await readText(join(p.jobDir(id), 'logs', `${lead.id}.log`));
    const resumable = lead.sessionId !== undefined && (deps.runners[before.runner]?.id === 'stub' || (log !== undefined && readInitModel(log) !== undefined));
    const after = await commit(id, { type: 'stop', ...(reason === undefined ? {} : { reason }), ...(resumable && lead.sessionId !== undefined ? { session: { agentId: lead.id, sessionId: lead.sessionId } } : {}) });
    if (after === undefined) return undefined;
    for (const a of running) liveHandles.get(`${id}/${a.id}`)?.stop();
    await killGroups(running.flatMap((a) => (a.pid === undefined || a.pid === process.pid ? [] : [a.pid])));
    return before;
  }

  /** SIGTERM to each process group, then SIGKILL to what is still there after the grace period. */
  async function killGroups(pids: readonly number[]): Promise<void> {
    const kill = deps.killGroup ?? ((pid: number, signal: NodeJS.Signals): void => void process.kill(-pid, signal));
    const send = (pid: number, signal: NodeJS.Signals): void => {
      try {
        kill(pid, signal);
      } catch {
        // already gone
      }
    };
    for (const pid of pids) send(pid, 'SIGTERM');
    const deadline = Date.now() + (deps.stopGraceMs ?? 5000);
    while (pids.some((pid) => alive(pid)) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
    for (const pid of pids.filter((pid) => alive(pid))) send(pid, 'SIGKILL');
  }

  /** Stops a job. Agents with a process of their own are signalled; a stub runs in the caller's process and is left alone. */
  async function cancel(id: string): Promise<Job> {
    const before = await jobs.read(id);
    const { after } = await jobs.apply(id, { type: 'cancel' }).catch((e: unknown) => {
      throw e instanceof TransitionError ? new Error(e.message) : e;
    });
    if (before.runner !== 'stub') {
      for (const a of before.agents.filter((x) => x.status === 'running' && x.pid !== undefined)) {
        try {
          process.kill(-(a.pid as number), 'SIGTERM');
        } catch {
          // already gone
        }
      }
    }
    await settle(before, after);
    return after;
  }

  /**
   * Adds the orchestrator's newer word to a job's brief as a dated "Update" section, and tells the team through the
   * discussion channel when the job has one. Agents that start later read the section in their instructions.
   * An ended job takes none: nobody would read it.
   */
  async function brief(id: string, text: string): Promise<{ job: Job; posted: boolean }> {
    const job = await jobs.read(id);
    if (job.worker !== undefined) throw new Error(`job ${id} runs on worker ${job.worker}, which is the only place that can change it. Give the brief when the job is created.`);
    if (isTerminal(job.phase)) throw new Error(`job ${id} has ended (${job.phase}), so no agent would read an update. Start a new job with the brief instead.`);
    const update = text.trim();
    if (update === '') throw new Error('A brief update needs text.');
    if (update.length > MAX_BRIEF_CHARS) throw briefTooLong(update.length);
    const file = join(p.jobDir(id), 'brief.md');
    const at = now().toISOString();
    await appendFile(file, `${(await readText(file)) === undefined ? '' : '\n'}## Update ${at}\n\n${update}\n`);
    let posted = false;
    try {
      await community.bus(id).discuss('harness', `The orchestrator updated the brief (${file}). Read the new "Update ${at}" section at the end.\n\n${update}`);
      posted = true;
    } catch {
      // no team before build: agents that start from now on read the update in their instructions
    }
    await jobs.note(id, `brief updated (${update.length} characters${posted ? ', posted to the team discussion' : ''})`);
    return { job, posted };
  }

  /**
   * Removes the worktrees of jobs that ended more than `olderThanDays` ago. Branches and job directories stay.
   * Without `apply` it only lists what it would remove.
   */
  async function prune(opts: { olderThanDays: number; apply: boolean }): Promise<{ job: string; worktrees: string[] }[]> {
    const cutoff = now().getTime() - opts.olderThanDays * 86_400_000;
    const found: { job: string; worktrees: string[] }[] = [];
    for (const job of (await jobs.list()).jobs) {
      // A copy of a remote job has no worktrees here: they are on its worker, which prunes its own. A direct-mode job
      // has none at all: its agents worked in the project's own checkout, which is never removed.
      if (job.worker !== undefined || job.checkout !== undefined || !isTerminal(job.phase) || Date.parse(job.updatedAt) > cutoff) continue;
      const present = (
        await Promise.all(job.agents.map(async (a) => ((await readdir(a.worktree).then(() => true, () => false)) ? a.worktree : undefined)))
      ).filter((w): w is string => w !== undefined);
      if (present.length === 0) continue;
      found.push({ job: job.id, worktrees: present });
      if (opts.apply) {
        for (const w of present) await removeWorktree(job.repo, w);
        await jobs.note(job.id, `pruned ${present.length} worktree(s); branches kept`);
      }
    }
    return found;
  }

  return { jobs, alerts, create, promote, advance, run, runnerOf, answer, resumeApproved, recover, cancel, stopJob, brief, prune, commit };
}
export type Harness = ReturnType<typeof openHarness>;

/** What `mind job run` reports through its exit code. */
export function exitCodeFor(job: Job): number {
  if (job.phase !== 'need_human') return 0;
  const kind = job.park?.kind;
  return kind === 'no_verdict' ? 2 : kind === 'timeout' ? 4 : 3;
}
