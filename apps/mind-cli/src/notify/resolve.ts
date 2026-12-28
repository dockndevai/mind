import { answersOf, NOTIFY_CHANNELS, notifyMode, type Orchestrator } from '@openclaw-mind/contracts';
import { openJobs, readLink } from '@openclaw-mind/harness';
import { createFakeNotifier, type NoticeAbout, type Notifier } from '@openclaw-mind/notify';
import { openPolicy } from '@openclaw-mind/policy';
import { readConfig } from '../config-io.js';
import type { ExecResult } from '../exec.js';
import type { OpenClaw } from '../openclaw/port.js';
import { linkedAccount } from '../steps/linked-channel.js';
import { chatSession } from './chat-session.js';
import { createOpenClawNotifier, type OpenClawNotifier } from './openclaw.js';
import { chooseRoute, createOrchestratorNotifier, type Route } from './orchestrator.js';

/** Where a notifier gets its facts from. `makeOpenClaw` is how tests keep OpenClaw out of it. */
export interface NotifyDeps {
  env: NodeJS.ProcessEnv;
  makeOpenClaw(profile: string | undefined): OpenClaw;
  /** Runs `openclaw`. Tests give their own so no real message can go out. */
  exec?: (file: string, args: string[], timeoutMs?: number) => Promise<ExecResult>;
}

/**
 * Records the messages in a file and sends none, whatever the home is set to. The dry run and tests use it.
 * It only ever redirects messages to a file, so it cannot reach anyone.
 */
export const NOTIFY_FILE_ENV = 'MIND_NOTIFY_FILE';
/** `1` makes every OpenClaw send a `--dry-run`: the payload is printed and nothing is delivered. */
export const NOTIFY_DRY_RUN_ENV = 'MIND_NOTIFY_DRY_RUN';

/** The channel account an orchestrator's notices go out on: the linked WhatsApp or Teams account, or the Telegram account setup named after it. */
export const noticeAccount = (o: Pick<Orchestrator, 'id' | 'channel' | 'account'>): string | undefined =>
  o.channel === 'whatsapp' || o.channel === 'msteams' ? linkedAccount(o) : o.channel === 'telegram' ? o.id : undefined;

export interface NotifyOverride {
  /** Send on this channel whatever the home's config says. For trying a channel before setup. */
  channel?: string | undefined;
  account?: string | undefined;
  profile?: string | undefined;
  dryRun?: boolean | undefined;
}

/** The position in the allowlist that a `notifyTarget` of `allowlist:<n>` names, or undefined for an address. */
export function allowlistPosition(target: string): number | undefined {
  const n = /^allowlist:([1-9]\d*)$/.exec(target)?.[1];
  return n === undefined ? undefined : Number(n);
}

const hasChat = (o: Orchestrator): boolean => (NOTIFY_CHANNELS as readonly string[]).includes(o.channel);

/**
 * The notifier this MIND home is set up for, or undefined when it is not to message the user: no config yet, `notify`
 * is `none`, or no orchestrator has a chat channel. `override` replaces the config for `mind notify test`.
 * In `orchestrator` mode a notice goes out through the orchestrator that started the job, and falls back to a plain
 * send if its turn fails. `direct` sends the plain text.
 */
export async function resolveNotifier(home: string, deps: NotifyDeps, override: NotifyOverride = {}): Promise<Notifier | undefined> {
  // A worker's coordinator speaks for its jobs (ADR-0019). Telling the user from here too would be a second message.
  if (override.channel === undefined && (await readLink(home)) !== null) return undefined;
  const file = deps.env[NOTIFY_FILE_ENV];
  if (file !== undefined && file !== '') return createFakeNotifier({ file });
  const dryRun = override.dryRun === true || deps.env[NOTIFY_DRY_RUN_ENV] === '1';
  const exec = deps.exec === undefined ? {} : { exec: deps.exec };
  if (override.channel !== undefined) {
    const { channel } = override;
    const account = override.account ?? (channel === 'whatsapp' || channel === 'msteams' ? 'default' : undefined);
    const openclaw = deps.makeOpenClaw(override.profile);
    return createOpenClawNotifier({ profile: override.profile, channel, account, owner: () => openclaw.chatOwner(channel, account ?? 'default'), dryRun, ...exec });
  }
  const read = await readConfig(home);
  if (read.kind !== 'ok') return undefined;
  const answers = answersOf(read.config);
  const mode = notifyMode(answers);
  const chat = answers.orchestrators.filter(hasChat);
  if (mode === 'none' || chat.length === 0) return undefined;
  const profile = override.profile ?? answers.profile;
  const openclaw = deps.makeOpenClaw(profile);
  const routes: Route[] = chat.map((o) => ({ orchestrator: o, channel: o.channel, account: noticeAccount(o) }));
  const position = answers.notifyTarget === undefined ? 1 : allowlistPosition(answers.notifyTarget);
  const address = async (r: Route): Promise<string | undefined> => (position === undefined ? answers.notifyTarget : openclaw.chatOwner(r.channel, r.account ?? 'default', position));
  const jobs = openJobs(home);
  const jobOrchestrator = async (job: string): Promise<string | undefined> => (await jobs.read(job).catch(() => undefined))?.orchestrator;
  const settled = async (about: NoticeAbout): Promise<boolean> => {
    const asked = about.approvals?.map((a) => a.approval) ?? (about.approval === undefined ? [] : [about.approval]);
    if (asked.length > 0) {
      const approvals = await openPolicy(home).approvals();
      return (await Promise.all(asked.map((id) => approvals.get(id)))).every((a) => a !== undefined && a.status !== 'pending');
    }
    return about.job !== undefined && (await jobs.read(about.job)).phase !== 'need_human';
  };
  const direct = (r: Route): OpenClawNotifier => createOpenClawNotifier({ profile, channel: r.channel, account: r.account, owner: () => address(r), dryRun, ...exec });
  if (mode === 'direct') {
    let last: OpenClawNotifier | undefined;
    const routed: OpenClawNotifier = {
      id: 'openclaw',
      lastOutput: () => last?.lastOutput(),
      async send(text, about) {
        last = direct(await chooseRoute(routes, jobOrchestrator, about));
        await last.send(text, about);
      },
    };
    return routed;
  }
  return createOrchestratorNotifier({ profile, routes, jobOrchestrator, address, session: (r, owner) => chatSession(openclaw, { agent: r.orchestrator.id, channel: r.channel, owner }), settled, dryRun, fallback: direct, ...exec });
}
