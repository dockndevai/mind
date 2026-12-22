import type { Orchestrator } from '@openclaw-mind/contracts';
import type { NoticeAbout, Notifier } from '@openclaw-mind/notify';
import { execCapture, type ExecResult } from '../exec.js';
import { ownerTarget } from './openclaw.js';

/** An agent turn runs a model, so it gets longer than a plain send. */
const TURN_TIMEOUT_MS = 300_000;

/** The session the user chats in with an orchestrator today. The notice lands there, so the orchestrator has it when the user replies. */
export const mainSession = (orchestratorId: string): string => `agent:${orchestratorId}:main`;

/**
 * What the orchestrator is told. The notice is MIND's text, which already says what the user can reply; the
 * orchestrator puts it in its own voice and acts on it first where its instructions allow. Its reply is what the user receives.
 */
export function noticeMessage(text: string, about?: NoticeAbout): string {
  return [
    `[MIND notice${about?.job === undefined ? '' : `, job ${about.job}`}] This is an automatic message from MIND. The user did not write it.`,
    '',
    text,
    '',
    'Follow your instructions on job notices. Tell the user in your own voice, in a few short sentences fit for chat: what happened, and what you need from them, if anything.',
    'If you can settle it yourself within those instructions, do that first with your tools and report briefly what you did. If it is only information, say so and ask nothing.',
    'Your reply is sent to the user as it is, so write only the message.',
  ].join('\n');
}

/** The arguments of `openclaw agent` that run the orchestrator's turn in its main session and deliver the reply on its channel. Each is one argument, so nothing in the message reaches a shell. */
export function agentTurnArgs(o: { profile?: string | undefined; agent: string; channel: string; account?: string | undefined; target: string; message: string }): string[] {
  return [
    ...(o.profile === undefined ? [] : ['--profile', o.profile]),
    'agent',
    '--agent',
    o.agent,
    '--session-key',
    mainSession(o.agent),
    '--channel',
    o.channel,
    '--to',
    o.target,
    ...(o.account === undefined ? [] : ['--reply-account', o.account]),
    '--deliver',
    '--message',
    o.message,
    '--json',
  ];
}

/** Hides all but the last four characters of an address, for anything printed. */
export const masked = (target: string): string => (target.length <= 4 ? '****' : `${'*'.repeat(target.length - 4)}${target.slice(-4)}`);

/** Where one notice goes: the orchestrator that speaks it, and the channel account and address it is delivered to. */
export interface Route {
  orchestrator: Orchestrator;
  channel: string;
  account: string | undefined;
}

export interface OrchestratorNotifierOptions {
  profile: string | undefined;
  /** The orchestrators that have a chat channel. The first one speaks for notices no job asked for. */
  routes: readonly Route[];
  /** The orchestrator that started the job, if the job says. */
  jobOrchestrator: (job: string) => Promise<string | undefined>;
  /** The user's address on the route's channel. */
  address: (route: Route) => Promise<string | undefined>;
  /** The plain send on a route, used when the orchestrator's turn fails so the user is still told. */
  fallback: (route: Route) => Notifier;
  /** Print what would run and run nothing. */
  dryRun?: boolean;
  exec?: (file: string, args: string[], timeoutMs?: number) => Promise<ExecResult>;
}

/** The route a notice takes: the one of the orchestrator that started the job, else the first. */
export async function chooseRoute(routes: readonly Route[], jobOrchestrator: (job: string) => Promise<string | undefined>, about?: NoticeAbout): Promise<Route> {
  const wanted = about?.orchestrator ?? (about?.job === undefined ? undefined : await jobOrchestrator(about.job));
  const route = routes.find((r) => r.orchestrator.id === wanted) ?? routes[0];
  if (route === undefined) throw new Error('No orchestrator has a chat channel, so there is nowhere to send this.');
  return route;
}

export interface OrchestratorNotifier extends Notifier {
  /** What `openclaw agent` printed the last time, or for a dry run what would run. */
  lastOutput(): string | undefined;
}

/**
 * Delivers a notice by running the starting orchestrator's agent turn with delivery
 * (`openclaw agent --agent <id> --session-key agent:<id>:main --channel <channel> --to <address> --deliver`).
 * The orchestrator rewrites the notice in its voice, and the exchange is in the session the user chats in, so it
 * has the context when they reply. When the turn fails the plain notice is sent instead.
 */
export function createOrchestratorNotifier(opts: OrchestratorNotifierOptions): OrchestratorNotifier {
  const exec = opts.exec ?? execCapture;
  let last: string | undefined;
  return {
    id: 'orchestrator',
    lastOutput: () => last,
    async send(text, about) {
      const route = await chooseRoute(opts.routes, opts.jobOrchestrator, about);
      const owner = await opts.address(route);
      if (owner === undefined) throw new Error(`No address for you on ${route.channel}: OpenClaw's ${route.channel} allowlist has no entry for you, so MIND does not know where to send.`);
      const target = ownerTarget(route.channel, owner);
      const args = agentTurnArgs({ profile: opts.profile, agent: route.orchestrator.id, channel: route.channel, account: route.account, target, message: noticeMessage(text, about) });
      if (opts.dryRun === true) {
        last = `would run: openclaw ${args.map((a) => (a === target ? masked(target) : a.includes('\n') ? '<notice>' : a)).join(' ')}`;
        return;
      }
      const r = await exec('openclaw', args, TURN_TIMEOUT_MS);
      last = r.stdout.trim();
      const failure = failureOf(r);
      if (failure === undefined) return;
      try {
        await opts.fallback(route).send(text, about);
      } catch (e) {
        throw new Error(`${failure}; sending the notice directly failed too: ${e instanceof Error ? e.message : String(e)}`);
      }
    },
  };
}

function failureOf(r: ExecResult): string | undefined {
  if (r.status === 'missing') return 'The openclaw command is not on the PATH.';
  if (r.status !== 0) return `openclaw agent failed (${r.status}): ${(r.stderr || r.stdout).trim().split('\n').slice(-3).join(' ')}`;
  try {
    const out = JSON.parse(r.stdout.slice(Math.max(0, r.stdout.indexOf('{')))) as { ok?: unknown; status?: unknown; error?: { message?: unknown } | string };
    if (out.ok === false || out.status === 'error') return `openclaw agent reported a failure: ${typeof out.error === 'string' ? out.error : String(out.error?.message ?? 'unknown')}`;
  } catch {
    // not JSON: the exit status said it worked
  }
  return undefined;
}
