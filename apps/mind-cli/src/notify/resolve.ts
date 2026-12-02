import { notifyMode } from '@openclaw-mind/contracts';
import { createFakeNotifier, type Notifier } from '@openclaw-mind/notify';
import { readConfig } from '../config-io.js';
import type { OpenClaw } from '../openclaw/port.js';
import type { ExecResult } from '../exec.js';
import { createOpenClawNotifier } from './openclaw.js';

/** Where a notifier gets its facts from. `makeOpenClaw` is how tests keep OpenClaw out of it. */
export interface NotifyDeps {
  env: NodeJS.ProcessEnv;
  makeOpenClaw(profile: string | undefined): OpenClaw;
  /** Runs `openclaw`. Tests give their own so no real message can go out. */
  exec?: (file: string, args: string[]) => Promise<ExecResult>;
}

/**
 * Records the messages in a file and sends none, whatever the home is set to. The dry run and tests use it.
 * It only ever redirects messages to a file, so it cannot reach anyone.
 */
export const NOTIFY_FILE_ENV = 'MIND_NOTIFY_FILE';
/** `1` makes every OpenClaw send a `--dry-run`: the payload is printed and nothing is delivered. */
export const NOTIFY_DRY_RUN_ENV = 'MIND_NOTIFY_DRY_RUN';

/** The account MIND sends from: the linked WhatsApp account, or the Telegram account setup named after the persona. */
export const accountFor = (channel: string, personaId: string): string | undefined => (channel === 'whatsapp' ? 'default' : channel === 'telegram' ? personaId : undefined);

export interface NotifyOverride {
  /** Send on this channel whatever the home's config says. For trying a channel before setup. */
  channel?: string | undefined;
  account?: string | undefined;
  profile?: string | undefined;
  dryRun?: boolean | undefined;
}

/**
 * The notifier this MIND home is set up for, or undefined when it is not to message the user: no config yet,
 * `notify` is `none`, or the channel is `none`. `override` replaces the config for `mind notify test`.
 */
export async function resolveNotifier(home: string, deps: NotifyDeps, override: NotifyOverride = {}): Promise<Notifier | undefined> {
  const file = deps.env[NOTIFY_FILE_ENV];
  if (file !== undefined && file !== '') return createFakeNotifier({ file });
  const dryRun = override.dryRun === true || deps.env[NOTIFY_DRY_RUN_ENV] === '1';
  let channel = override.channel;
  let account = override.account;
  let profile = override.profile;
  if (channel === undefined) {
    const read = await readConfig(home);
    if (read.kind !== 'ok') return undefined;
    const { answers } = read.config;
    if (notifyMode(answers) === 'none' || answers.channel === 'none') return undefined;
    channel = answers.channel;
    account ??= accountFor(answers.channel, answers.persona.id);
    profile ??= answers.profile;
  } else account ??= channel === 'whatsapp' ? 'default' : undefined;
  const chosen = channel;
  const openclaw = deps.makeOpenClaw(profile);
  return createOpenClawNotifier({ profile, channel: chosen, account, owner: () => openclaw.chatOwner(chosen, account ?? 'default'), dryRun, ...(deps.exec === undefined ? {} : { exec: deps.exec }) });
}
