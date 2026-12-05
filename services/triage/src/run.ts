import { type TriageNoticeItem, type UserEvent } from '@openclaw-mind/contracts';
import { readHarnessConfig, readTiers, type AgentRun, type AgentRunner } from '@openclaw-mind/harness';
import { editRule } from '@openclaw-mind/policy';
import { randomUUID } from 'node:crypto';
import { appendFile, mkdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { issueInput, keyOf, MAX_DRAFT_BYTES, oneLine, parseDraft, triagePrompt, type ClassifyBatch, type IssueInput } from './classify.js';
import type { GhIssue, GitHub } from './github.js';
import { triageRepos, type OriginOf, type TriageRepo } from './repos.js';
import type { Classification, QueueItem } from './schema.js';
import { changeQueue, changeSeen, readSeen, triagePaths } from './store.js';

/** The most open issues read per repository. Newer ones come first, and only those that changed are classified. */
const FETCH_LIMIT = 100;
const RUN_TIMEOUT_MS = 20 * 60_000;
/** A lock older than this is taken over: the process that held it is gone. */
const STALE_LOCK_MS = 45 * 60_000;
/** GitHub moves an issue's `updatedAt` a moment after our own write. Anything this close to it is ours. */
const SELF_WRITE_SLACK_MS = 60_000;
export const TRIAGER = 'triager';

export interface TriageDeps {
  github: GitHub;
  /** The runner that starts the one classification run. */
  runner: AgentRunner;
  /** Tells the user. Without it the queue is filled and nothing is sent. Rejects when the message did not go. */
  notify?: (event: UserEvent) => Promise<void>;
  now?: () => Date;
  /** The URL of a project checkout's `origin`. Tests give theirs so no git process runs. */
  origin?: OriginOf;
}

export interface TriageReport {
  /** False when another run holds the lock. */
  ran: boolean;
  outcome: 'ok' | 'idle' | 'failed';
  /** The repositories looked at. */
  repos: string[];
  /** Repositories that could not be read, and why. */
  problems: { repo: string; error: string }[];
  /** Issues new or updated since the last run, over every repository. */
  changed: number;
  /** Of those, how many were sent to the classifier. The rest wait for the next run. */
  classified: number;
  /** Entries the classifier gave that were not usable. */
  dropped: number;
  /** Items now in the queue from this run, new or re-triaged. */
  items: QueueItem[];
  /** Whether the user was told. */
  announced: boolean;
  costUsd: number;
  model: string;
  error?: string;
  message: string;
}

const newer = (issue: GhIssue, seen: { updatedAt: string; selfWriteAt?: string | undefined } | undefined): boolean => {
  if (seen === undefined) return true;
  const at = Date.parse(issue.updatedAt);
  if (at <= Date.parse(seen.updatedAt)) return false;
  return seen.selfWriteAt === undefined || at > Date.parse(seen.selfWriteAt) + SELF_WRITE_SLACK_MS;
};

async function tryLock(file: string, now: number): Promise<boolean> {
  await mkdir(join(file, '..'), { recursive: true });
  const take = async (): Promise<boolean> => {
    try {
      await writeFile(file, `${process.pid}\n`, { flag: 'wx' });
      return true;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'EEXIST') return false;
      throw e;
    }
  };
  if (await take()) return true;
  const age = await stat(file).then((s) => now - s.mtimeMs, () => 0);
  if (age <= STALE_LOCK_MS) return false;
  await rm(file, { force: true });
  return take();
}

export const noticeItem = (i: QueueItem): TriageNoticeItem => ({ id: i.id, type: i.classification.type, severity: i.classification.severity, repo: i.repo, number: i.number, summary: i.classification.summary });

/** Tells the user about every item they have not yet been told about. Marks them told only when the message went. */
async function announce(home: string, deps: TriageDeps, at: Date): Promise<boolean> {
  if (deps.notify === undefined) return false;
  const fresh = (await changeQueue(home, (q) => q.items.filter((i) => !i.announced && i.status === 'new'))).map(noticeItem);
  if (fresh.length === 0) return false;
  try {
    await deps.notify({ type: 'triage', at: at.toISOString(), items: fresh });
  } catch {
    // The items stay unannounced, and the next run says so again.
    return false;
  }
  const told = new Set(fresh.map((i) => i.id));
  await changeQueue(home, (q) => {
    for (const i of q.items) if (told.has(i.id)) i.announced = true;
  });
  return true;
}

interface Run {
  draft: ReturnType<typeof parseDraft>;
  costUsd: number;
  model: string;
}

/** The one restricted `claude` run: it writes one file in its own directory and has no shell, no network and no other file. */
async function classify(home: string, deps: TriageDeps, batch: ClassifyBatch, opts: { now: Date; model: string; maxBudgetUsd: number; timeoutMs: number; sandbox: boolean }): Promise<Run> {
  const p = triagePaths(home);
  const dir = join(p.runs, opts.now.toISOString().replace(/[:.]/g, '-'));
  await mkdir(dir, { recursive: true });
  const cwd = await realpath(dir);
  const draftFile = join(cwd, 'draft.json');
  const promptFile = join(cwd, 'prompt.md');
  await writeFile(promptFile, triagePrompt(batch, draftFile, opts.now.toISOString().slice(0, 10)));
  const agent: AgentRun = {
    jobId: `triage-${opts.now.toISOString().slice(0, 10)}`,
    agentId: TRIAGER,
    role: TRIAGER,
    phase: 'review',
    attempt: 1,
    round: 0,
    title: `Triage ${batch.issues.length} issue${batch.issues.length === 1 ? '' : 's'}`,
    cwd,
    jobDir: cwd,
    promptFile,
    logFile: join(cwd, 'triage.log'),
    pidFile: join(cwd, 'triage.pid'),
    model: opts.model,
    timeoutMs: opts.timeoutMs,
    maxBudgetUsd: opts.maxBudgetUsd,
    // The issues are in the prompt, so the run needs to read nothing. It may write its draft, and that is all.
    scope: { tools: ['Write'], allow: [editRule(draftFile)], deny: ['Bash', 'Read', 'Edit', 'WebFetch', 'WebSearch'] },
    session: { id: randomUUID(), resume: false },
    ...(opts.sandbox ? { sandbox: { allowWrite: [cwd], denyWrite: [], allowedDomains: [] } } : {}),
    deliverables: [draftFile],
  };
  let result;
  try {
    result = await (await deps.runner.start(agent)).done;
  } catch (e) {
    throw new Error(`the run did not start: ${e instanceof Error ? e.message : String(e)}`);
  }
  const spent = { costUsd: result.costUsd ?? 0, model: result.model ?? opts.model };
  const fail = (why: string): never => {
    throw Object.assign(new Error(why), spent);
  };
  if (result.timedOut) fail('the run timed out');
  if (result.code !== 0) fail(`the run failed with code ${result.code ?? 'signal'}`);
  const size = await stat(draftFile).then((s) => s.size, () => -1);
  if (size < 0) fail('the run wrote no draft');
  if (size > MAX_DRAFT_BYTES) fail(`the draft is over ${MAX_DRAFT_BYTES} bytes`);
  try {
    return { draft: parseDraft(await readFile(draftFile, 'utf8'), batch), ...spent };
  } catch (e) {
    return fail(e instanceof Error ? e.message : String(e));
  }
}

const empty = (over: Partial<TriageReport>): TriageReport => ({ ran: true, outcome: 'idle', repos: [], problems: [], changed: 0, classified: 0, dropped: 0, items: [], announced: false, costUsd: 0, model: '', message: '', ...over });

export interface RunOptions {
  /** Only this repository (`owner/name`). It must be one triage reads. */
  repo?: string | undefined;
}

/**
 * One triage run. For each repository it reads the open issues through `gh`, keeps those not seen before or updated since,
 * classifies up to `maxIssuesPerRun` of them in one restricted run, files the results in `state/triage/queue.json`, and
 * tells the user once. It never writes to GitHub. A run with nothing new starts no model and sends nothing, so running
 * it on a schedule costs nothing while the repositories are quiet.
 */
export async function runTriage(home: string, deps: TriageDeps, opts: RunOptions = {}): Promise<TriageReport> {
  const now = deps.now?.() ?? new Date();
  const p = triagePaths(home);
  if (!(await tryLock(p.lock, now.getTime()))) return empty({ ran: false, message: 'Another triage run is in progress. Try again when it ends.' });
  try {
    const harness = await readHarnessConfig(home);
    const cfg = harness.triage;
    let repos: TriageRepo[] = await triageRepos(home, cfg, deps.origin);
    if (opts.repo !== undefined) {
      const wanted = opts.repo.toLowerCase();
      repos = repos.filter((r) => r.repo.toLowerCase() === wanted);
      if (repos.length === 0) throw new Error(`${opts.repo} is not a repository triage reads. Add it to "triage": { "repos": [...] } in harness.json, or register a project whose origin is on GitHub.`);
    }
    if (repos.length === 0) {
      const announced = await announce(home, deps, now);
      return empty({ announced, message: 'No repositories to triage. Add owner/name to "triage": { "repos": [...] } in harness.json, or register a project whose origin is on GitHub.' });
    }

    const problems: TriageReport['problems'] = [];
    const candidates: { repo: string; issue: GhIssue }[] = [];
    for (const { repo } of repos) {
      try {
        const issues = await deps.github.listIssues(repo, FETCH_LIMIT);
        const seen = new Map((await readSeen(home, repo)).issues.map((s) => [s.number, s]));
        for (const issue of issues) if (newer(issue, seen.get(issue.number))) candidates.push({ repo, issue });
      } catch (e) {
        problems.push({ repo, error: e instanceof Error ? e.message : String(e) });
      }
    }
    const names = repos.map((r) => r.repo);
    const problemText = problems.length === 0 ? '' : ` Could not read ${problems.map((x) => `${x.repo} (${x.error})`).join('; ')}.`;
    if (problems.length === repos.length) return empty({ outcome: 'failed', repos: names, problems, error: problems.map((x) => x.error).join('; '), message: `Could not read any repository.${problemText}` });

    // Newest first, so a backlog does not hide today's issue; the rest wait for the next run.
    candidates.sort((a, b) => b.issue.updatedAt.localeCompare(a.issue.updatedAt) || a.issue.number - b.issue.number);
    const chosen = candidates.slice(0, cfg.maxIssuesPerRun);
    if (chosen.length === 0) {
      const announced = await announce(home, deps, now);
      return empty({ repos: names, problems, announced, message: `Nothing new in ${names.length} repositor${names.length === 1 ? 'y' : 'ies'}.${problemText}` });
    }

    const labels: Record<string, string[]> = {};
    for (const repo of new Set(chosen.map((c) => c.repo))) labels[repo] = await deps.github.listLabels(repo).catch(() => []);
    const inputs: IssueInput[] = chosen.map((c) => issueInput(c.repo, c.issue));
    const batch: ClassifyBatch = { issues: inputs, labels };
    const model = (await readTiers(home))[cfg.tier];
    let run: Run;
    try {
      run = await classify(home, deps, batch, { now, model, maxBudgetUsd: Math.min(cfg.maxCostUsdPerRun, harness.maxBudgetUsdPerAgent), timeoutMs: Math.min(harness.phaseTimeoutMinutes * 60_000, RUN_TIMEOUT_MS), sandbox: harness.sandbox.enabled });
    } catch (e) {
      const spent = e as { costUsd?: number; model?: string };
      const error = e instanceof Error ? e.message : String(e);
      return empty({ outcome: 'failed', repos: names, problems, changed: candidates.length, error, costUsd: spent.costUsd ?? 0, model: spent.model ?? model, message: `Triage failed: ${error}. Nothing was marked as seen, so the next run tries these issues again.${problemText}` });
    }

    const at = now.toISOString();
    const items: QueueItem[] = [];
    await changeQueue(home, (queue) => {
      for (const input of inputs) {
        const c: Classification | undefined = run.draft.items.get(keyOf(input.repo, input.number));
        if (c === undefined) continue;
        const existing = queue.items.find((i) => i.repo === input.repo && i.number === input.number);
        const fields = { title: input.title, classification: c, excerpt: input.body, issueUpdatedAt: input.updatedAt, triagedAt: at };
        if (existing !== undefined) {
          // An issue that changed is looked at again. What the user was already doing with it stays.
          Object.assign(existing, fields, { announced: false, ...(existing.status === 'fixing' ? {} : { status: 'new' as const }) });
          items.push(existing);
        } else {
          const item: QueueItem = { id: `T${queue.next}`, repo: input.repo, number: input.number, url: `https://github.com/${input.repo}/issues/${input.number}`, status: 'new', announced: false, ...fields };
          queue.next += 1;
          queue.items.push(item);
          items.push(item);
        }
      }
    });
    // Every issue the run read is seen, including one it gave no usable answer for: an issue it cannot classify is not retried until someone edits it.
    for (const repo of new Set(inputs.map((i) => i.repo))) {
      await changeSeen(home, repo, (seen) => {
        for (const i of inputs.filter((x) => x.repo === repo)) {
          const prior = seen.issues.find((s) => s.number === i.number);
          const row = { number: i.number, updatedAt: i.updatedAt, triagedAt: at, ...(prior?.selfWriteAt === undefined ? {} : { selfWriteAt: prior.selfWriteAt }) };
          if (prior === undefined) seen.issues.push(row);
          else Object.assign(prior, row);
        }
      });
    }
    const announced = await announce(home, deps, now);
    await mkdir(p.dir, { recursive: true });
    await appendFile(p.runLog, `${JSON.stringify({ ts: at, repos: names, changed: candidates.length, classified: inputs.length, kept: items.length, dropped: run.draft.dropped, costUsd: run.costUsd, model: run.model })}\n`);
    const deferred = candidates.length - chosen.length;
    return empty({
      outcome: 'ok',
      repos: names,
      problems,
      changed: candidates.length,
      classified: inputs.length,
      dropped: inputs.length - items.length,
      items,
      announced,
      costUsd: run.costUsd,
      model: run.model,
      message: `Classified ${items.length} of ${inputs.length} issue${inputs.length === 1 ? '' : 's'}${inputs.length === items.length ? '' : ` (${inputs.length - items.length} had no usable answer)`}${deferred > 0 ? `; ${deferred} more wait for the next run` : ''}.${problemText}`,
    });
  } finally {
    await rm(p.lock, { force: true });
  }
}

/** One line of the queue for a person or for the model. The title and summary are issue text, shown as a single clean line. */
export const itemLine = (i: QueueItem): string => `${i.id} [${i.classification.type}/${i.classification.severity}] ${i.repo}#${i.number} ${oneLine(i.classification.summary, 120)} (${i.status}${i.pending === undefined ? '' : `, waiting for your yes to ${i.pending.kind}`}${i.jobId === undefined ? '' : `, job ${i.jobId}`})`;

