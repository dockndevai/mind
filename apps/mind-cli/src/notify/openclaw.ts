import type { Notifier } from '@openclaw-mind/notify';
import { execCapture, type ExecResult } from '../exec.js';

export interface OpenClawNotifierOptions {
  /** The OpenClaw profile, or undefined for the default one. */
  profile?: string | undefined;
  channel: string;
  /** The channel account to send from. */
  account?: string | undefined;
  /** Who the user is on the channel. Resolved when the first message is sent, so setup order does not matter. */
  owner: () => Promise<string | undefined>;
  /** Ask OpenClaw to print the payload and send nothing. */
  dryRun?: boolean;
  exec?: (file: string, args: string[], timeoutMs?: number) => Promise<ExecResult>;
}

/** WhatsApp wants E.164. The allowlist may hold the number with or without the plus, or as a `whatsapp:` address. Teams wants `user:<object id>`. */
export function ownerTarget(channel: string, owner: string): string {
  const raw = owner.trim();
  if (channel === 'whatsapp') {
    const digits = raw.replace(/^whatsapp:/i, '').replace(/@s\.whatsapp\.net$/i, '').replace(/[^\d]/g, '');
    return `+${digits}`;
  }
  if (channel === 'telegram') return raw.replace(/^(telegram|tg):/i, '');
  // The allowlist holds the bare Entra object id; without `user:` OpenClaw reads a target as a group chat.
  if (channel === 'msteams') return /^(user|conversation):/i.test(raw) ? raw : `user:${raw.replace(/^msteams:/i, '')}`;
  return raw;
}

/** The arguments of `openclaw message send`. The message is one argument, so nothing in it reaches a shell. */
export function sendArgs(o: { profile?: string | undefined; channel: string; account?: string | undefined; target: string; text: string; dryRun?: boolean | undefined }): string[] {
  return [
    ...(o.profile === undefined ? [] : ['--profile', o.profile]),
    'message',
    'send',
    '--channel',
    o.channel,
    ...(o.account === undefined ? [] : ['--account', o.account]),
    '--target',
    o.target,
    '--message',
    o.text,
    '--json',
    ...(o.dryRun === true ? ['--dry-run'] : []),
  ];
}

export interface OpenClawNotifier extends Notifier {
  /** What `openclaw message send` printed the last time, which for a dry run is the exact payload. */
  lastOutput(): string | undefined;
}

/** Sends through `openclaw message send --channel <channel> --target <owner> --message <text> --json`. */
export function createOpenClawNotifier(opts: OpenClawNotifierOptions): OpenClawNotifier {
  const exec = opts.exec ?? execCapture;
  let owner: string | undefined;
  let last: string | undefined;
  return {
    id: 'openclaw',
    lastOutput: () => last,
    async send(text: string): Promise<void> {
      owner ??= await opts.owner();
      if (owner === undefined) throw new Error(`No address for you on ${opts.channel}: OpenClaw's ${opts.channel} allowlist has no entry for you, so MIND does not know where to send.`);
      const r = await exec('openclaw', sendArgs({ profile: opts.profile, channel: opts.channel, account: opts.account, target: ownerTarget(opts.channel, owner), text, dryRun: opts.dryRun }));
      last = r.stdout.trim();
      if (r.status === 'missing') throw new Error('The openclaw command is not on the PATH.');
      if (r.status !== 0) throw new Error(`openclaw message send failed (${r.status}): ${(r.stderr || r.stdout).trim().split('\n').slice(-3).join(' ')}`);
      try {
        const out = JSON.parse(r.stdout.slice(Math.max(0, r.stdout.indexOf('{')))) as { ok?: unknown; error?: { message?: unknown } };
        if (out.ok === false) throw new Error(String(out.error?.message ?? 'OpenClaw reported a failure'));
      } catch (e) {
        if (!(e instanceof SyntaxError)) throw e;
      }
    },
  };
}
