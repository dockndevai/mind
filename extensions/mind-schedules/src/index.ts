import { graphSimilarJobs } from '@openclaw-mind/graph';
import { CADENCE_GRAMMAR, JOB_TYPES, MAX_BRIEF_CHARS, SCHEDULE_COMMAND_NAMES } from '@openclaw-mind/contracts';
import { defaultRunners, detachedScheduleLaunchers, openHarness, openSchedules, withWorkers } from '@openclaw-mind/harness';
import { defineToolPlugin } from 'openclaw/plugin-sdk/tool-plugin';
import { jsonResult } from 'openclaw/plugin-sdk/tool-results';
import { Type } from 'typebox';
import { scheduleAdd, scheduleRemove, scheduleRunNow, schedulesList, scheduleUpdate, type Scheduling } from './tools.js';

const open = (config: { mindHome: string; mindCli: string }): Scheduling => ({
  schedules: openSchedules({
    home: config.mindHome,
    harness: withWorkers(openHarness({ home: config.mindHome, runners: defaultRunners(), similarJobs: graphSimilarJobs(config.mindHome) }), { home: config.mindHome }),
    launch: detachedScheduleLaunchers({ home: config.mindHome, cli: config.mindCli }),
  }),
  mindCli: config.mindCli,
});

const cadenceParam = () => Type.String({ minLength: 1, maxLength: 40, description: `When it runs, in the machine's local time: ${CADENCE_GRAMMAR}.` });
const idParam = Type.String({ minLength: 1, maxLength: 48, description: 'The schedule id, from mind_schedules.' });
const costParam = Type.Number({ exclusiveMinimum: 0, maximum: 10_000, description: 'A job run whose estimated cost is above this many dollars is skipped.' });

const actionParam = Type.Union(
  [
    Type.Object(
      {
        kind: Type.Literal('job'),
        jobType: Type.Union(JOB_TYPES.map((t) => Type.Literal(t)), { description: 'feature, review or cleanup.' }),
        repo: Type.Optional(Type.String({ minLength: 1, maxLength: 1024, description: 'Absolute path of a local git repository. Give repo or project.' })),
        project: Type.Optional(Type.String({ minLength: 1, maxLength: 64, description: 'Name of a registered project (see mind_projects).' })),
        brief: Type.String({ minLength: 1, maxLength: MAX_BRIEF_CHARS, description: 'The brief every run of the job starts from, in Markdown: the goal, constraints and what done looks like. Write it so an agent with no memory of this conversation can act on it.' }),
      },
      { description: 'Software work: every run creates a MIND job through the usual path, with its estimate, budgets, git rules and approvals. A run is skipped while the previous job from this schedule has not ended.' },
    ),
    Type.Object(
      {
        kind: Type.Literal('agent'),
        agentId: Type.String({ minLength: 1, maxLength: 64, description: 'The OpenClaw agent that takes the turn: an orchestrator or a resident (see mind_residents).' }),
        prompt: Type.String({ minLength: 1, maxLength: 4000, description: 'What the agent should do each time. Its reply is sent to the schedule\'s owner as a notice, unless it says there is nothing to report.' }),
      },
      { description: 'A recurring check-in or report: one turn of an agent, whose reply reaches the user.' },
    ),
    Type.Object(
      {
        kind: Type.Literal('command'),
        name: Type.Union(SCHEDULE_COMMAND_NAMES.map((n) => Type.Literal(n)), { description: 'One of the fixed maintenance commands. There is no free-form shell.' }),
        repo: Type.Optional(Type.String({ minLength: 1, maxLength: 1024, description: 'Absolute path of a repository. Only triage takes it.' })),
      },
      { description: 'A fixed maintenance task: machine-scan, reflect, triage, ops-check or ops-report.' },
    ),
  ],
  { description: 'What each run does.' },
);

const addParameters = Type.Object({
  title: Type.String({ minLength: 1, maxLength: 200, description: 'What it is, in one line. A job run is titled with it.' }),
  cadence: cadenceParam(),
  action: actionParam,
  maxCostUsdPerRun: Type.Optional(costParam),
});

const ADD_DESCRIPTION =
  'Add a recurring schedule. Only when the user asks for recurring work, and only after you have told them the cadence, what each run does and a rough cost per run (use mind_job_estimate for a job) and they agreed. kind job is software work, a MIND job per run; kind agent is a recurring check-in or report by an orchestrator or resident, whose reply reaches the user; kind command is one of the fixed maintenance tasks. The schedule is yours: its notices come back through you. The watcher runs it, so it only fires while the watcher runs. A run is skipped while the previous job from the schedule is still going, and job and agent runs are skipped once the day\'s spend has reached the daily cap. Tell the user how to pause it.';

/**
 * Thin adapter between OpenClaw's plugin interface and the harness's schedules (ADR-0004).
 * The manifest `openclaw.plugin.json` is generated from this declaration by `openclaw plugins build`.
 * The plugin only edits the schedule list and runs one on request; the watcher fires them when due.
 */
export default defineToolPlugin({
  id: 'mind-schedules',
  name: 'MIND schedules',
  description: 'Lets an orchestrator list, add, pause, resume, change, remove and run now the recurring jobs, agent check-ins and maintenance commands MIND runs on a cadence.',
  configSchema: Type.Object({
    mindHome: Type.String({ minLength: 1, description: 'Absolute path of the MIND home directory.' }),
    mindCli: Type.String({ minLength: 1, description: 'Absolute path of the mind CLI that runs a schedule\'s work in the background: the self-contained copy setup installs in MIND home (<mindHome>/runtime/main.js).' }),
  }),
  tools: (tool) => [
    tool({
      name: 'mind_schedules',
      label: 'List schedules',
      description: 'List the recurring schedules: each one\'s cadence, what it does, whether it is paused, when it runs next and how its last run went. Use it when the user asks what runs on its own, or before adding or changing one.',
      parameters: Type.Object({}),
      workspaceAccess: false,
      execute: (_params, config) => schedulesList(open(config)),
    }),
    tool({
      name: 'mind_schedule_add',
      label: 'Add a schedule',
      description: ADD_DESCRIPTION,
      parameters: addParameters,
      workspaceAccess: false,
      // A factory, not a plain execute, because only the tool context knows which agent is calling.
      factory: ({ config, toolContext }) => ({
        name: 'mind_schedule_add',
        label: 'Add a schedule',
        description: ADD_DESCRIPTION,
        parameters: addParameters,
        execute: async (_toolCallId, params) => jsonResult(await scheduleAdd(open(config), params, toolContext.agentId)),
      }),
    }),
    tool({
      name: 'mind_schedule_update',
      label: 'Change a schedule',
      description: 'Pause or resume a schedule, or change its cadence, title or per-run cost limit. Use it when the user asks. Resuming does not run the slots that passed while it was paused.',
      parameters: Type.Object({
        id: idParam,
        enabled: Type.Optional(Type.Boolean({ description: 'false pauses it, true resumes it.' })),
        cadence: Type.Optional(cadenceParam()),
        title: Type.Optional(Type.String({ minLength: 1, maxLength: 200 })),
        maxCostUsdPerRun: Type.Optional(Type.Union([costParam, Type.Null()], { description: 'A new limit, or null to remove it.' })),
      }),
      workspaceAccess: false,
      execute: (params, config) => scheduleUpdate(open(config), params),
    }),
    tool({
      name: 'mind_schedule_remove',
      label: 'Remove a schedule',
      description: 'Remove a schedule for good. Use it only when the user asks; pausing is the way to stop it for a while. Jobs it already started carry on.',
      parameters: Type.Object({ id: idParam }),
      workspaceAccess: false,
      execute: (params, config) => scheduleRemove(open(config), params),
    }),
    tool({
      name: 'mind_schedule_run_now',
      label: 'Run a schedule now',
      description: 'Run a schedule once, now, in the background, without changing when it next runs. Use it when the user asks to try it or to run it early. The skip rules apply: a job run is skipped while the previous one is still going, and job and agent runs while the daily cap is reached.',
      parameters: Type.Object({ id: idParam }),
      workspaceAccess: false,
      execute: (params, config) => scheduleRunNow(open(config), params),
    }),
  ],
});
