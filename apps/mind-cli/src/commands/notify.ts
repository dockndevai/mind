import { formatForUser } from '@openclaw-mind/notify';
import type { OpenClawNotifier } from '../notify/openclaw.js';
import { resolveNotifier, type NotifyDeps } from '../notify/resolve.js';

type Print = (line: string) => void;

export interface NotifyOptions {
  home: string;
  action: string | undefined;
  profile: string | undefined;
  channel: string | undefined;
  account: string | undefined;
  dryRun: boolean;
}

const USAGE = `Usage:
  mind notify test [--dry-run] [--channel whatsapp|telegram|msteams] [--account id] [--profile name] [--home dir]
test sends one test message through the same path job updates take, to you on your chat channel.
--dry-run makes OpenClaw print the exact payload and deliver nothing.`;

/** `mind notify test`: the way to see that MIND can reach you, and what a message looks like on the wire. */
export async function runNotify(opts: NotifyOptions, deps: NotifyDeps, print: Print, now: () => Date = () => new Date()): Promise<number> {
  if (opts.action !== 'test') {
    print(USAGE);
    return opts.action === undefined ? 0 : 2;
  }
  const notifier = await resolveNotifier(opts.home, deps, { channel: opts.channel, account: opts.account, profile: opts.profile, dryRun: opts.dryRun });
  if (notifier === undefined) {
    print('MIND is not set to message you: this MIND home has no chat channel, or notify is "none" in mind.config.json.');
    print('Set a channel with `mind setup`, or try one directly with --channel whatsapp|telegram|msteams.');
    return 1;
  }
  const text = formatForUser({ type: 'test', at: now().toISOString() });
  try {
    await notifier.send(text);
  } catch (e) {
    print(`Could not send: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
  const out = (notifier as Partial<OpenClawNotifier>).lastOutput?.();
  print(opts.dryRun ? 'Dry run: nothing was delivered. OpenClaw would send:' : `Sent through ${notifier.id}:`);
  for (const line of text.split('\n')) print(`  ${line}`);
  if (out !== undefined && out !== '') {
    print('OpenClaw printed:');
    for (const line of out.split('\n')) print(`  ${line}`);
  }
  return 0;
}
