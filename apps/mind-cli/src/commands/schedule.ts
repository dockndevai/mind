import { CADENCE_GRAMMAR, SCHEDULE_COMMAND_NAMES, SCHEDULE_COMMANDS, answersOf, parseCadence, type RunRecord, type ScheduleAction, type ScheduleNews, type UserEvent } from '@openclaw-mind/contracts';
import { localDate, openSchedules, type ScheduleLaunchers, type ScheduleView, type Harness } from '@openclaw-mind/harness';
import { createDispatcher, formatForUser } from '@openclaw-mind/notify';
import type { Notifier } from '@openclaw-mind/notify';
import { readFile } from 'node:fs/promises';
import { readConfig } from '../config-io.js';
import type { AgentTurnPort } from '../openclaw/agent-turn.js';

type Print = (line: string) => void;

export interface ScheduleOptions {
  home: string;
  action: string | undefined;
  /** After the action: a schedule id. */
  args: string[];
  json?: boolean;
  cadence?: string | undefined;
  title?: string | undefined;
  owner?: string | undefined;
  /** Job action. */
  repo?: string | undefined;
  project?: string | undefined;
  type?: string | undefined;
  text?: string | undefined;
  briefFile?: string | undefined;
  /** Agent action. */
  agent?: string | undefined;
  prompt?: string | undefined;
  /** Command action. */
  command?: string | undefined;
  maxCost?: string | undefined;
  /** `exec`: the slot the turn is for. */
  slot?: string | undefined;
}

/** What the command needs from outside: the harness (to create jobs), how to start detached work, an agent turn, and who to tell. */
export interface SchedulePorts {
  harness: () => Pick<Harness, 'jobs' | 'create'>;
  launch: ScheduleLaunchers;
  turn: AgentTurnPort;
  notifier: () => Promise<Notifier | undefined>;
  now?: () => Date;
  /** Keeps the Mac from idle sleep while an agent's turn runs. */
  stayAwake?: () => void;
}

const USAGE = `Usage:
  mind schedule list [--json]
  mind schedule add --cadence "<cadence>" --title "..." <action> [--orchestrator <id>] [--max-cost <usd>]
      job:      (--repo <path> | --project <p>) [--type feature|review|cleanup] (--text "<brief>" | --brief-file <path>)
      agent:    --agent <id> --prompt "<what to do>"
      command:  --command ${SCHEDULE_COMMAND_NAMES.join('|')} [--repo <path>, triage only]
  mind schedule pause|resume|remove <id>
  mind schedule run <id>      run it now (the skip rules apply)

A cadence is ${CADENCE_GRAMMAR}.
The schedule's notices come from its orchestrator (--orchestrator, else the first one).`;

const local = (iso: string): string => {
  const d = new Date(iso);
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

export function describeAction(a: ScheduleAction): string {
  switch (a.kind) {
    case 'job':
      return `${a.jobType} job in ${a.repo ?? `project ${a.project}`}`;
    case 'agent': {
      const prompt = a.prompt.replace(/\s+/g, ' ');
      return `${a.agentId} runs: ${prompt.length > 70 ? `${prompt.slice(0, 69)}…` : prompt}`;
    }
    case 'command':
      return `mind ${SCHEDULE_COMMANDS[a.name].args.join(' ')}${a.repo === undefined ? '' : ` --repo ${a.repo}`}`;
  }
}

function printSchedule(s: ScheduleView, print: Print): void {
  print(`${s.id}  ${s.enabled ? 'on    ' : 'paused'}  ${s.cadence.padEnd(18)} ${s.enabled && s.nextRunAt !== undefined ? `next ${local(s.nextRunAt)}` : 'not scheduled'}  ${s.title}`);
  print(`    ${describeAction(s.action)}; notices to ${s.owner}${s.maxCostUsdPerRun === undefined ? '' : `; at most $${s.maxCostUsdPerRun.toFixed(2)} a run`}`);
  if (s.lastOutcome !== undefined) print(`    last${s.lastRunAt === undefined ? '' : ` (${local(s.lastRunAt)})`}: ${s.lastOutcome}`);
}

const printRun = (r: RunRecord, print: Print): void => print(`${r.scheduleId}: ${r.outcome}, ${r.detail}${r.jobId === undefined ? '' : ` (follow it with: mind job status ${r.jobId})`}`);

/** The action the flags of `mind schedule add` describe, unchecked: `add` validates it. A flag of another kind is an error, so a mix-up is not silently dropped. */
export async function actionFromFlags(o: ScheduleOptions): Promise<unknown> {
  const kinds = [o.agent !== undefined || o.prompt !== undefined ? 'agent' : undefined, o.command !== undefined ? 'command' : undefined, o.repo !== undefined || o.project !== undefined || o.type !== undefined || o.briefFile !== undefined ? 'job' : undefined].filter((k) => k !== undefined);
  if (o.command !== undefined) {
    if (kinds.some((k) => k !== 'command')) throw new Error('--command cannot be combined with job or agent flags. A schedule has one action.');
    return { kind: 'command', name: o.command, ...(o.repo === undefined ? {} : { repo: o.repo }) };
  }
  if (o.agent !== undefined || o.prompt !== undefined) {
    if (kinds.some((k) => k !== 'agent')) throw new Error('--agent cannot be combined with job flags. A schedule has one action.');
    return { kind: 'agent', agentId: o.agent ?? '', prompt: o.prompt ?? '' };
  }
  const brief = o.briefFile === undefined ? o.text : await readFile(o.briefFile, 'utf8').catch(() => {
    throw new Error(`cannot read the brief at ${o.briefFile}. Give --brief-file the path of a Markdown file.`);
  });
  return { kind: 'job', jobType: o.type ?? 'feature', ...(o.repo === undefined ? {} : { repo: o.repo }), ...(o.project === undefined ? {} : { project: o.project }), brief: brief ?? '' };
}

async function ownerFor(o: ScheduleOptions): Promise<string> {
  if (o.owner !== undefined) return o.owner;
  const read = await readConfig(o.home);
  const first = read.kind === 'ok' ? answersOf(read.config).orchestrators[0]?.id : undefined;
  if (first === undefined) throw new Error('This MIND home has no orchestrator to send notices through. Pass --orchestrator <id>.');
  return first;
}

/** How a scheduled agent turn says it has no news. */
export const NOTHING = 'NOTHING_TO_REPORT';

/** Whether a reply has no news. Its last line decides: what the agent wrote while it worked can come before its verdict. */
export const saysNothing = (reply: string): boolean => reply.trim() === '' || reply.trimEnd().split('\n').at(-1)?.trim() === NOTHING;

/** The message a scheduled agent turn gets. */
export const scheduledMessage = (title: string, prompt: string): string =>
  [
    `[MIND scheduled run: ${title}] This is an automatic scheduled turn. The user did not write it.`,
    '',
    prompt,
    '',
    `Your reply is passed to the user's orchestrator, who tells the user, so write only what the user should read, in at most 40 words unless the task asks for more. If there is nothing new to report, reply with exactly ${NOTHING}.`,
  ].join('\n');

/**
 * `mind schedule exec <id> --slot <iso>`: the detached half of an `agent` schedule. It runs one turn of the agent,
 * then tells the schedule's owner the reply through the notify path, and records how it went on the schedule.
 */
async function execAgent(o: ScheduleOptions, ports: SchedulePorts, print: Print): Promise<number> {
  const id = o.args[0];
  if (id === undefined || o.slot === undefined) throw new Error('mind schedule exec needs a schedule id and --slot.');
  const now = ports.now ?? ((): Date => new Date());
  const schedules = openSchedules({ home: o.home, harness: ports.harness(), launch: ports.launch, now });
  const s = await schedules.get(id);
  if (s.action.kind !== 'agent') throw new Error(`Schedule ${id} does not run an agent.`);
  const { agentId, prompt } = s.action;
  ports.stayAwake?.();
  const turn = await ports.turn({ agentId, sessionKey: `agent:${agentId}:schedule-${s.id}`, message: scheduledMessage(s.title, prompt) });
  const failed = !turn.ok;
  const said = turn.ok ? turn.text : '';
  const quiet = turn.ok && saysNothing(said);
  if (quiet) {
    await schedules.finish(id, `ok: ${said.trim() === '' ? 'no reply' : 'nothing to report'}`);
    print(`${id}: nothing to report.`);
    return 0;
  }
  const news: ScheduleNews = turn.ok ? { news: 'reply', text: said } : { news: 'failed', detail: `the check-in with ${agentId} failed: ${turn.error}` };
  // One that runs all day tries again soon, so its failures are told once a day, not at every slot.
  const cadence = parseCadence(s.cadence);
  const often = cadence.ok && (cadence.cadence.kind === 'every' || cadence.cadence.kind === 'window');
  const key = failed && often ? `run-failed:${s.id}:${localDate(now())}` : `run:${s.id}:${o.slot}`;
  const notifier = await ports.notifier();
  const event: UserEvent = { type: 'schedule_notice', schedule: s.id, owner: s.owner, title: s.title, key, ...news, at: o.slot };
  if (notifier === undefined) {
    print(formatForUser(event));
    await schedules.finish(id, failed ? `failed: ${turn.ok ? '' : turn.error}` : 'ok: replied, but no channel to tell the owner on');
    return failed ? 1 : 0;
  }
  const sent = await createDispatcher({ home: o.home, notifier, now }).notify(event);
  const told = sent.delivery === 'sent' || sent.delivery === 'duplicate';
  await schedules.finish(id, failed ? `failed: ${turn.ok ? '' : turn.error}` : told ? 'ok: replied and told the owner' : `ok: replied, but telling the owner failed: ${sent.error ?? sent.delivery}`);
  print(`${id}: ${failed ? 'the turn failed' : 'replied'}; ${told ? 'told the owner' : `could not tell the owner (${sent.error ?? sent.delivery})`}.`);
  return failed || !told ? 1 : 0;
}

/** `mind schedule ...`. */
export async function runSchedule(o: ScheduleOptions, print: Print, ports: SchedulePorts): Promise<number> {
  if (o.action === 'exec') return execAgent(o, ports, print);
  const schedules = openSchedules({ home: o.home, harness: ports.harness(), launch: ports.launch, ...(ports.now === undefined ? {} : { now: ports.now }) });
  const needId = (): string => {
    const id = o.args[0];
    if (id === undefined) throw new Error(`mind schedule ${o.action} needs a schedule id. Run "mind schedule list" to see them.`);
    return id;
  };
  switch (o.action) {
    case 'list':
    case undefined: {
      const list = await schedules.list();
      if (o.json === true) print(JSON.stringify(list, null, 2));
      else if (list.length === 0) print('No schedules. Add one with: mind schedule add --cadence "daily 09:00" --title "..." ...');
      else list.forEach((s) => printSchedule(s, print));
      return 0;
    }
    case 'add': {
      if (o.cadence === undefined || o.title === undefined) {
        print(USAGE);
        return 2;
      }
      const maxCost = o.maxCost === undefined ? undefined : Number(o.maxCost);
      if (maxCost !== undefined && !(maxCost > 0)) throw new Error(`--max-cost must be a number of dollars above 0, got "${o.maxCost}"`);
      const s = await schedules.add({ title: o.title, cadence: o.cadence, action: await actionFromFlags(o), ...(maxCost === undefined ? {} : { maxCostUsdPerRun: maxCost }) }, { owner: await ownerFor(o), createdBy: 'cli' });
      print(`Added schedule ${s.id}.`);
      printSchedule(await schedules.get(s.id), print);
      print(`Pause it with: mind schedule pause ${s.id}. The watcher runs it, so it must be running (mind watch).`);
      return 0;
    }
    case 'pause':
    case 'resume': {
      const s = await schedules.update(needId(), { enabled: o.action === 'resume' });
      print(`${s.id} is ${s.enabled ? 'on' : 'paused'}.`);
      return 0;
    }
    case 'remove': {
      const s = await schedules.remove(needId());
      print(`Removed schedule ${s.id} (${s.title}).`);
      return 0;
    }
    case 'run': {
      const r = await schedules.runNow(needId());
      printRun(r, print);
      return r.outcome === 'failed' ? 1 : 0;
    }
    default:
      print(USAGE);
      return 2;
  }
}
