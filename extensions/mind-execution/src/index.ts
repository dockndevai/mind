import { graphSimilarJobs } from '@openclaw-mind/graph';
import { JOB_TYPES, MAX_BRIEF_CHARS } from '@openclaw-mind/contracts';
import { defaultRunners, MAX_STANDS_CHARS, openHarness, withWorkers } from '@openclaw-mind/harness';
import { defineToolPlugin } from 'openclaw/plugin-sdk/tool-plugin';
import { jsonResult } from 'openclaw/plugin-sdk/tool-results';
import { Type } from 'typebox';
import { beforeSpawn, handBack, helperEnded, work } from './helpers.js';
import { detachedRunner } from './runner.js';
import { approvalAnswer, jobAnswer, jobBrief, jobCancel, jobEstimate, jobNew, jobRecover, jobStatus, resumeAllTool, stopAllTool, type Execution } from './tools.js';

const open = (config: { mindHome: string; mindCli: string }): Execution => ({
  home: config.mindHome,
  harness: withWorkers(openHarness({ home: config.mindHome, runners: defaultRunners(), similarJobs: graphSimilarJobs(config.mindHome) }), { home: config.mindHome }),
  runner: detachedRunner({ mindCli: config.mindCli, home: config.mindHome }),
});

const newJobParameters = Type.Object({
  repo: Type.Optional(Type.String({ minLength: 1, maxLength: 1024, description: 'Absolute path of a local git repository. Omit it when you give project for a project that runs on a remote worker.' })),
  project: Type.Optional(Type.String({ minLength: 1, maxLength: 64, description: 'Name of a registered project (see mind_projects). Give it for a project that runs on a remote worker, whose repository is not on this machine.' })),
  title: Type.String({ minLength: 1, maxLength: 200, description: 'What the job should achieve, in one sentence.' }),
  type: Type.Optional(Type.Union(JOB_TYPES.map((t) => Type.Literal(t)), { description: 'feature (default), review or cleanup.' })),
  tags: Type.Optional(Type.Array(Type.String({ minLength: 1, maxLength: 32 }), { maxItems: 10, description: 'Tags such as ui or e2e, which add phases.' })),
  planFirst: Type.Optional(Type.Boolean({ description: 'Hold after the plan until the user approves it.' })),
  brief: Type.Optional(
    Type.String({
      minLength: 1,
      maxLength: MAX_BRIEF_CHARS,
      description:
        "The brief, in Markdown: the goal, constraints, what the user said (their words where they matter), links, decisions already made, related jobs by id, and what done looks like. Every agent on the job reads it. Write one for any job that comes out of a conversation.",
    }),
  ),
});

const NEW_JOB_DESCRIPTION =
  "Start a MIND job: agents plan, build, test and review a change in a local git repository, in the background. Use it when the user asks you to build or fix something in a repo. The repo must be the absolute path of an existing local git repository, or give project for a project that runs on a remote worker. Returns the job id at once, with an estimate of the time, cost and tokens from similar finished jobs (or a labelled default when there is no history): tell the user it straight away. The job is recorded as yours, so MIND tells you when it needs the user, stalls, is blocked, ends, and as it moves through its phases. With planFirst the job holds after planning for the user's approval. The title is one sentence, and the agents have nothing else to go on unless you give a brief: always write one from the conversation, covering the goal, the constraints, what the user said, any links, decisions already made, related jobs, and what done looks like. By default the agents work in the repository's own checkout, on the branch it has checked out, and commit there: the job waits for the user if the checkout has uncommitted changes or cannot pull, jobs on one checkout run one at a time, and when the work passes the user is asked whether to push. A project set to worktree mode gives each agent its own worktree instead, and there a job whose plan touches the same files as a job already building waits for the user.";

const WORK_DESCRIPTION =
  'Your notes on one project or topic, kept apart from everything else: where it stands, and what each finished job and helper on it did. With no work it lists the names. With work it reads those notes: call it before you answer about or resume that work. With stands it replaces "Where it stands": the state, decisions in force and what is open, in a few lines. MIND adds finished jobs and helpers itself, and gives the notes to every new job and helper on the same work.';
const workParameters = Type.Object({
  work: Type.Optional(Type.String({ minLength: 1, maxLength: 64, description: 'The project or topic, such as keycloak-spi or gmail. For a repository use its project name.' })),
  stands: Type.Optional(Type.String({ minLength: 1, maxLength: MAX_STANDS_CHARS, description: 'The new "Where it stands". It replaces the old text, so keep what still holds.' })),
});

const jobIdParam = (description: string) => Type.String({ minLength: 1, maxLength: 128, description });

/**
 * Thin adapter between OpenClaw's plugin interface and the harness service (ADR-0004).
 * The manifest `openclaw.plugin.json` is generated from this declaration by `openclaw plugins build`.
 * Jobs run in a detached `mind job run`, so they outlive the tool call (ADR-0006, ADR-0011).
 */
const entry = defineToolPlugin({
  id: 'mind-execution',
  name: 'MIND execution',
  description: 'Lets an orchestrator estimate, start, follow, brief, answer, recover and cancel MIND jobs, and answer the approval requests policy files for the user.',
  configSchema: Type.Object({
    mindHome: Type.String({ minLength: 1, description: 'Absolute path of the MIND home directory.' }),
    mindCli: Type.String({ minLength: 1, description: 'Absolute path of the mind CLI that runs jobs in the background: the self-contained copy setup installs in MIND home (<mindHome>/runtime/main.js).' }),
  }),
  tools: (tool) => [
    tool({
      name: 'mind_work',
      label: 'Work notes',
      description: WORK_DESCRIPTION,
      parameters: workParameters,
      workspaceAccess: false,
      factory: ({ config, toolContext }) => ({
        name: 'mind_work',
        label: 'Work notes',
        description: WORK_DESCRIPTION,
        parameters: workParameters,
        execute: async (_toolCallId, params) => jsonResult(await work(config.mindHome, params, toolContext.agentId)),
      }),
    }),
    tool({
      name: 'mind_job_new',
      label: 'Start a job',
      description: NEW_JOB_DESCRIPTION,
      parameters: newJobParameters,
      workspaceAccess: false,
      // A factory, not a plain execute, because only the tool context knows which agent is calling.
      factory: ({ config, toolContext }) => ({
        name: 'mind_job_new',
        label: 'Start a job',
        description: NEW_JOB_DESCRIPTION,
        parameters: newJobParameters,
        execute: async (_toolCallId, params) => jsonResult(await jobNew(open(config), params, toolContext.agentId)),
      }),
    }),
    tool({
      name: 'mind_job_estimate',
      label: 'Estimate a job',
      description:
        'Estimate how long a job will take and what it will cost, before starting it: the median and 80th-percentile working time, the median cost and tokens, and how many finished jobs of that type it rests on (the project\'s own when there are enough). With no history it gives a labelled default. Use it when the user asks what a piece of work will take or cost; mind_job_new returns the same estimate when it starts a job.',
      parameters: Type.Object({
        type: Type.Optional(Type.Union(JOB_TYPES.map((t) => Type.Literal(t)), { description: 'feature (default), review or cleanup.' })),
        repo: Type.Optional(Type.String({ minLength: 1, maxLength: 1024, description: 'Absolute path of the local git repository the job would work on.' })),
        project: Type.Optional(Type.String({ minLength: 1, maxLength: 64, description: 'Name of a registered project. Give repo or project.' })),
      }),
      workspaceAccess: false,
      execute: (params, config) => jobEstimate(open(config), params),
    }),
    tool({
      name: 'mind_job_status',
      label: 'Job status',
      description: 'Report on one job by id, or on the newest jobs when no id is given. Says which jobs are waiting for the user and why, and for one job the newest progress line each agent posted and, when its tests failed, what they printed. For a job that ended, `unpushed` lists the branches of its repository with commits on no remote right now. Use it when the user asks how a job is going.',
      parameters: Type.Object({ id: Type.Optional(jobIdParam('The job id. Omit to list jobs.')) }),
      workspaceAccess: false,
      execute: (params, config) => jobStatus(open(config), params),
    }),
    tool({
      name: 'mind_job_answer',
      label: 'Answer a job',
      description:
        'Answer a parked job: an approval word such as yes, go or lgtm, or feedback in plain words. A job that finished in the project\'s own checkout and waits to push takes push (MIND pushes its commits to the branch\'s upstream, never forced) or done (it ends without pushing); push only when the user said to. Answer for the user only when what they have already told you settles the question; otherwise ask them and relay their reply. Never invent a preference. The job then continues in the background.',
      parameters: Type.Object({
        id: jobIdParam('The id of the job that is waiting for the user.'),
        text: Type.String({ minLength: 1, maxLength: 5000, description: 'The user\'s answer.' }),
        budgetUsd: Type.Optional(Type.Number({ exclusiveMinimum: 0, maximum: 10_000, description: 'Only with a yes to a held plan, when the user approved part of it or named an amount: the most the whole job may spend, in dollars. It cannot be above what the plan\'s notice offers. Without it a yes allows the offered amount.' })),
      }),
      workspaceAccess: false,
      execute: (params, config) => jobAnswer(open(config), params),
    }),
    tool({
      name: 'mind_job_brief',
      label: 'Update a job\'s brief',
      description:
        'Add to the brief of a job that has not ended: something the user said after the job started, a decision, a change of scope, a link. It is appended as a dated update, shown to every agent that starts later, and posted to the running team\'s discussion. Use it whenever the user says something that bears on a job in progress, instead of answering or cancelling. It refuses a job that has ended: start a new job with a brief instead.',
      parameters: Type.Object({
        id: jobIdParam('The job id.'),
        text: Type.String({ minLength: 1, maxLength: MAX_BRIEF_CHARS, description: 'What is new, in Markdown. State it so an agent that has not seen the conversation can act on it.' }),
      }),
      workspaceAccess: false,
      execute: (params, config) => jobBrief(open(config), params),
    }),
    tool({
      name: 'mind_job_cancel',
      label: 'Cancel a job',
      description: 'Cancel a job and stop its agents. Use it only when the user asks. Its commits, branches and files stay: nothing is reset or discarded.',
      parameters: Type.Object({ id: jobIdParam('The job id.') }),
      workspaceAccess: false,
      execute: (params, config) => jobCancel(open(config), params),
    }),
    tool({
      name: 'mind_job_recover',
      label: 'Recover a job',
      description:
        'Resume a job whose agent died, for example because the Mac slept or restarted: it continues from its checkpoint in the same Claude session. MIND does this by itself and tells the user, so use it only when the user asks, or when a job shows as working but its agent is gone. It does nothing to a job that is parked, queued, ended or still running, and it says why.',
      parameters: Type.Object({ id: jobIdParam('The job id.') }),
      workspaceAccess: false,
      execute: (params, config) => jobRecover(open(config), params),
    }),
    tool({
      name: 'mind_stop_all',
      label: 'Stop everything',
      description:
        "The kill switch. Call it IMMEDIATELY, before anything else, when the user says stop, stop all, stop everything, kill switch or anything like it. It stops every running agent, holds new launches, automatic recovery and scheduled fires, and keeps each job's work and session so nothing is lost. Safe to call twice. Then tell the user what it says. Never call mind_resume_all unless the user explicitly says resume.",
      parameters: Type.Object({ reason: Type.Optional(Type.String({ minLength: 1, maxLength: 500, description: "Why, in the user's words, if they said." })) }),
      workspaceAccess: false,
      execute: (params, config) => stopAllTool(open(config), params),
    }),
    tool({
      name: 'mind_resume_all',
      label: 'Resume after a stop',
      description: 'Lift the kill switch: stopped jobs go back to work where they left off, in the same Claude sessions, and launches, recovery and schedules start again. Use it ONLY when the user explicitly says resume (or says to start everything again). Never to be helpful on your own.',
      parameters: Type.Object({}),
      workspaceAccess: false,
      execute: (params, config) => resumeAllTool(open(config), params),
    }),
    tool({
      name: 'mind_approval_answer',
      label: 'Answer an approval request',
      description:
        'Record a yes or no to a request that MIND\'s policy filed for the user: something an agent wanted to do that needs their approval. Use it when the user has just answered, in any words that mean yes or no; the request id is in the notice you got or in waitingApprovals of mind_job_status, never something to ask the user for, or when the user has already said in this conversation that exactly this kind of action is fine. It only works on a request that exists and is still waiting. Never approve on your own judgment anything that pushes, deletes, installs, spends money or reaches outside the job\'s repository, never approve one you or an agent you manage made unless the user said so, and never guess an id.',
      parameters: Type.Object({
        id: Type.String({ pattern: '^ap_[0-9a-f]{8}$', description: 'The request id from the notice header or mind_job_status, such as ap_1a2b3c4d.' }),
        answer: Type.Union([Type.Literal('approve'), Type.Literal('deny')], { description: 'What the user answered.' }),
      }),
      workspaceAccess: false,
      execute: (params, config) => approvalAnswer(open(config), params),
    }),
  ],
});

// `defineToolPlugin` declares tools only, so the hooks are added to the entry it returns.
const registerTools = entry.register;
entry.register = (api) => {
  registerTools(api);
  const home = (api.pluginConfig as { mindHome?: string } | undefined)?.mindHome;
  if (home === undefined) return;
  /** Helpers at work, by session. A Gateway restart ends them, so nothing is lost with this map. */
  const helpers = new Map<string, { label: string | undefined; requester: string | undefined; report?: Promise<string | undefined> }>();
  api.on('before_tool_call', (event, ctx) => beforeSpawn(home, ctx.sessionKey, event.params), { matcher: ['sessions_spawn'] });
  api.on('subagent_spawned', (event, ctx) => void helpers.set(event.childSessionKey, { label: event.label, requester: ctx.requesterSessionKey }));
  const keep = async (key: string, outcome: string): Promise<string | undefined> => {
    const h = helpers.get(key);
    if (h === undefined) return undefined;
    h.report ??= helperEnded(home, { childSessionKey: key, label: h.label, outcome, at: new Date() }, async () => (await api.runtime.subagent.getSessionMessages({ sessionKey: key, limit: 10 })).messages);
    return h.report;
  };
  // `subagent_ended` comes after the helper's session is archived, when its report can no longer be read. It still covers a
  // helper that was killed without a progress event. By then the turn that told the user has started, so what is queued here
  // is left for the chat's own next turn.
  api.on('subagent_progress', (event) => (event.phase === 'ended' ? keep(event.childSessionKey, event.outcome).then(() => undefined) : undefined));
  api.on('subagent_ended', async (event) => {
    const key = event.targetSessionKey;
    const outcome = event.outcome ?? 'unknown';
    const h = helpers.get(key);
    const report = await keep(key, outcome);
    helpers.delete(key);
    if (h?.requester === undefined || report === undefined) return;
    const text = await handBack(home, h.requester, { label: h.label, outcome, report });
    if (text !== undefined) await api.session.workflow.enqueueNextTurnInjection({ sessionKey: h.requester, text, idempotencyKey: `helper:${key}`, ttlMs: 7 * 24 * 60 * 60 * 1000 });
  });
};

export default entry;
