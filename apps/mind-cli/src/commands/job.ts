import { JOB_TYPES, RUNNERS, estimateSentence, isActive, jobCost, type Job, type JobType, type RunnerId } from '@openclaw-mind/contracts';
import { graphSimilarJobs } from '@openclaw-mind/graph';
import { deskLinks, defaultRunners, estimateNew, exitCodeFor, latestProgress, openHarness, phaseSince, type Harness } from '@openclaw-mind/harness';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { rolesDir } from '../paths.js';

type Print = (line: string) => void;

export interface JobOptions {
  home: string;
  action: string | undefined;
  /** Positional arguments after the action: the job id, then the answer text. */
  args: string[];
  repo: string | undefined;
  title: string | undefined;
  type: string | undefined;
  project: string | undefined;
  tags: string | undefined;
  planFirst: boolean;
  runner: string | undefined;
  issue: string | undefined;
  /** The orchestrator that started the job, whose voice its notices come in. */
  orchestrator?: string | undefined;
  base: string | undefined;
  /** `mind job new`: a Markdown file with the brief. */
  briefFile?: string | undefined;
  /** `mind job brief`: the update, as text or as a file. */
  text?: string | undefined;
  file?: string | undefined;
  olderThan: string | undefined;
  apply: boolean;
}

const USAGE = `Usage:
  mind job new (--repo <path> | --project <p>) --title "..." [--type feature|review|cleanup] [--project p] [--tags a,b] [--plan-first] [--runner stub|claude|openhands] [--issue n] [--base <ref>] [--orchestrator <id>] [--brief-file <path>]
  mind job advance <id>        run the job's current phase once
  mind job run <id>            advance until the job ends, parks or waits in the queue
  mind job status [id]
  mind job estimate (--repo <path> | --project <p>) [--type feature|review|cleanup]   what a job like this has taken, from finished jobs
  mind job answer <id> "<text>"
  mind job brief <id> (--text "..." | --file <path>)   add an update to the job's brief; refused once the job has ended
  mind job cancel <id>
  mind job prune --older-than <days> [--apply]   (dry run unless --apply)

Exit codes of advance and run: 0 ended or queued, 2 a reviewer gave no verdict, 3 needs you, 4 timed out.`;

const oneOf = <T extends string>(value: string | undefined, allowed: readonly T[], flag: string): T | undefined => {
  if (value === undefined) return undefined;
  if ((allowed as readonly string[]).includes(value)) return value as T;
  throw new Error(`${flag} must be one of ${allowed.join(', ')}, got "${value}"`);
};

const ago = (iso: string, nowMs: number): string => {
  const m = Math.max(0, Math.floor((nowMs - Date.parse(iso)) / 60_000));
  return m < 60 ? `${m}m` : m < 1440 ? `${Math.floor(m / 60)}h` : `${Math.floor(m / 1440)}d`;
};

const kilo = (n: number): string => (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));
const tokensText = (input: number, output: number): string => (input === 0 && output === 0 ? '' : `${kilo(input)} in, ${kilo(output)} out`);

function describePark(job: Job, print: Print): void {
  const park = job.park;
  if (park === undefined) return;
  if (park.kind === 'stopped') {
    print(`  Stopped in ${park.from}: ${park.reason}. Its session is kept. Bring it back with: mind resume`);
    return;
  }
  print(`  Waiting for you (${park.kind}) in ${park.from}: ${park.reason}`);
  for (const m of park.missing) print(`    missing: ${m}`);
  if (park.kind === 'awaiting_approval') {
    for (const a of park.approvals ?? []) print(`    ${a.id}  ${a.status.padEnd(8)} ${a.command}${a.status === 'pending' ? `   mind approve ${a.id}  |  mind deny ${a.id}` : ''}`);
    print(`  Or cancel with: mind job cancel ${job.id}`);
    return;
  }
  if (park.kind === 'budget_exceeded') {
    print(`  Raise the budgets and carry on with: mind job answer ${job.id} approve   or cancel with: mind job cancel ${job.id}`);
    return;
  }
  if (park.kind === 'push_approval') {
    print(`  Push with: mind job answer ${job.id} push   or finish without pushing: mind job answer ${job.id} done`);
    return;
  }
  print(`  Reply with: mind job answer ${job.id} "<text>"   or cancel with: mind job cancel ${job.id}`);
}

function printDetail(job: Job, home: string, links: Record<string, string>, print: Print): void {
  print(`${job.id}  ${job.phase.toUpperCase()}  ${job.title}`);
  print(`  ${job.type} job, project ${job.project}, runner ${job.runner}${job.worker === undefined ? '' : `, on worker ${job.worker}`}${job.orchestrator === undefined ? '' : `, started by ${job.orchestrator}`}${job.planFirst ? ', plan-first' : ''}${job.tags.length > 0 ? `, tags ${job.tags.join(',')}` : ''}`);
  print(`  repo ${job.repo} @ ${job.baseRef.slice(0, 10)}${job.checkout === undefined ? ', agents in worktrees' : `, agents in the checkout on ${job.checkout.branch}`}, plan reviews ${job.planRounds}`);
  describePark(job, print);
  if (job.phase === 'queued') print(`  Queued behind another ${job.project} job.${job.resumeAt === undefined ? '' : ` Resumes in ${job.resumeAt}.`}`);
  for (const a of job.agents) {
    const cost = a.costUsd === undefined || a.costUsd === 0 ? '' : `  $${a.costUsd.toFixed(2)}`;
    const tokens = tokensText(a.inputTokens ?? 0, a.outputTokens ?? 0);
    print(`  agent ${a.id.padEnd(14)} ${a.status.padEnd(8)} ${a.model}${a.modelNote === undefined ? '' : ' (not the tier default)'}  attempt ${a.attempts}  ${a.branch}${cost}${tokens === '' ? '' : ` (${tokens})`}`);
    const link = links[a.id];
    if (link !== undefined) print(`    watch: ${link}`);
  }
  const total = jobCost(job);
  const totalTokens = tokensText(total.inputTokens, total.outputTokens);
  if (total.costUsd > 0 || totalTokens !== '') print(`  cost $${total.costUsd.toFixed(2)} so far${totalTokens === '' ? '' : ` (${totalTokens})`}`);
  print('  timeline:');
  for (const h of job.history.slice(-8)) print(`    ${h.at.slice(11, 19)} ${h.from} -> ${h.to} (${h.event})${h.note === undefined ? '' : `: ${h.note}`}`);
  print(`  files: ${join(home, 'state', 'jobs', job.id)}${job.worker === undefined ? '' : ` (a read-only copy; the job, its worktrees and its logs are on ${job.worker})`}`);
}

/** `mind job ...`. `makeHarness` lets a test swap in its own runners. */
export async function runJob(opts: JobOptions, print: Print, makeHarness: (home: string) => Harness = (home) => openHarness({ home, runners: defaultRunners(), rolesDir, similarJobs: graphSimilarJobs(home) })): Promise<number> {
  const h = makeHarness(opts.home);
  const [id, ...rest] = opts.args;
  const needId = (): string => {
    if (id === undefined) throw new Error(`mind job ${opts.action} needs a job id. Run "mind job status" to list jobs.`);
    return id;
  };
  switch (opts.action) {
    case 'new': {
      if ((opts.repo === undefined && opts.project === undefined) || opts.title === undefined) {
        print(USAGE);
        return 2;
      }
      const brief = opts.briefFile === undefined ? undefined : await readFile(opts.briefFile, 'utf8').catch(() => {
        throw new Error(`cannot read the brief at ${opts.briefFile}. Give --brief-file the path of a Markdown file.`);
      });
      const job = await h.create({
        repo: opts.repo ?? '',
        title: opts.title,
        ...(opts.type === undefined ? {} : { type: oneOf<JobType>(opts.type, JOB_TYPES, '--type') as JobType }),
        ...(opts.project === undefined ? {} : { project: opts.project }),
        tags: (opts.tags ?? '').split(',').map((t) => t.trim()).filter(Boolean),
        planFirst: opts.planFirst,
        ...(opts.runner === undefined ? {} : { runner: oneOf<RunnerId>(opts.runner, RUNNERS, '--runner') as RunnerId }),
        ...(opts.issue === undefined ? {} : { issue: opts.issue }),
        ...(opts.orchestrator === undefined ? {} : { orchestrator: opts.orchestrator }),
        ...(opts.base === undefined ? {} : { baseRef: opts.base }),
        ...(brief === undefined ? {} : { brief }),
      });
      print(`Created job ${job.id} (${job.type}, project ${job.project}, runner ${job.runner}${brief === undefined ? '' : ', with a brief'}).`);
      if (job.worker !== undefined) {
        print(`It runs on worker ${job.worker}, which started it. Follow it with: mind job status ${job.id}`);
        return 0;
      }
      print(job.phase === 'queued' ? `Queued behind another ${job.project} job. It starts when that one ${job.checkout === undefined ? 'ends or parks' : `ends: jobs that work in ${job.repo} run one at a time`}.` : `Starting in ${job.phase}. Run it with: mind job run ${job.id}`);
      return 0;
    }
    case 'advance': {
      const job = await h.advance(needId());
      print(`${job.id}: ${job.phase}`);
      describePark(job, print);
      return exitCodeFor(job);
    }
    case 'run': {
      const jobId = needId();
      let last = (await h.jobs.read(jobId)).phase;
      const job = await h.run(jobId, (j) => {
        if (j.phase !== last) print(`${j.id}: ${last} -> ${j.phase}`);
        last = j.phase;
      });
      print(`${job.id}: ${job.phase}${job.phase === 'queued' ? ' (waiting for a free slot)' : ''}`);
      describePark(job, print);
      return exitCodeFor(job);
    }
    case 'status': {
      if (id !== undefined) {
        printDetail(await h.jobs.read(id), opts.home, await deskLinks(h.jobs.dir(id)), print);
        for (const l of await latestProgress(opts.home, id)) print(`  ${l.agent} says${l.status === 'blocked' ? ' (blocked)' : ''}: ${l.text}`);
        return 0;
      }
      const { jobs, unreadable } = await h.jobs.list();
      if (jobs.length === 0) print('No jobs yet. Create one with: mind job new (--repo <path> | --project <p>) --title "..."');
      const nowMs = Date.now();
      for (const j of jobs) {
        const spent = jobCost(j).costUsd;
        print(`${j.id}  ${j.phase.padEnd(11)} ${(j.worker === undefined ? j.project : `${j.project}@${j.worker}`).padEnd(12)} ${j.type.padEnd(8)} ${j.title}  (${ago(isActive(j.phase) ? new Date(phaseSince(j)).toISOString() : j.updatedAt, nowMs)})${spent > 0 ? `  $${spent.toFixed(2)}` : ''}`);
        if (j.park !== undefined) print(`    needs you: ${j.park.reason}`);
      }
      if (unreadable.length > 0) print(`(could not read job.json in: ${unreadable.join(', ')})`);
      return 0;
    }
    case 'estimate': {
      if (opts.repo === undefined && opts.project === undefined) {
        print(USAGE);
        return 2;
      }
      const type = oneOf<JobType>(opts.type, JOB_TYPES, '--type');
      const estimate = await estimateNew(opts.home, (await h.jobs.list()).jobs, { type, repo: opts.repo, project: opts.project }, graphSimilarJobs(opts.home));
      print(estimateSentence(estimate));
      return 0;
    }
    case 'answer': {
      const text = rest.join(' ').trim();
      if (text === '') {
        print('Usage: mind job answer <id> "<text>"');
        return 2;
      }
      const job = await h.answer(needId(), text);
      print(`${job.id}: ${job.phase}${job.resumeAt === undefined ? '' : ` (resumes in ${job.resumeAt})`}`);
      if (job.phase !== 'done') print(`Continue with: mind job run ${job.id}`);
      return 0;
    }
    case 'brief': {
      if ((opts.text === undefined) === (opts.file === undefined)) {
        print('Usage: mind job brief <id> (--text "..." | --file <path>)');
        return 2;
      }
      const update = opts.text ?? (await readFile(opts.file as string, 'utf8').catch(() => {
        throw new Error(`cannot read the update at ${opts.file}. Give --file the path of a Markdown file.`);
      }));
      const { job, posted } = await h.brief(needId(), update);
      print(`${job.id}: brief updated${posted ? ', and posted to the team discussion' : '. Agents that start from now on read it'}.`);
      return 0;
    }
    case 'cancel': {
      const job = await h.cancel(needId());
      print(`${job.id}: ${job.phase}`);
      return 0;
    }
    case 'prune': {
      const days = Number(opts.olderThan);
      if (opts.olderThan === undefined || !Number.isFinite(days) || days < 0) {
        print('mind job prune needs --older-than <days>.');
        return 2;
      }
      const found = await h.prune({ olderThanDays: days, apply: opts.apply });
      if (found.length === 0) print(`No finished job older than ${days} day(s) has worktrees to remove.`);
      for (const f of found) print(`${opts.apply ? 'Removed' : 'Would remove'} ${f.worktrees.length} worktree(s) of ${f.job}. Branches stay.`);
      if (!opts.apply && found.length > 0) print('Dry run. Add --apply to remove them.');
      return 0;
    }
    default:
      print(USAGE);
      return opts.action === undefined || opts.action === 'help' ? 0 : 2;
  }
}
