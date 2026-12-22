import { notifyMode, NOTIFY_CHANNELS } from '@openclaw-mind/contracts';
import { allowlistPosition, noticeAccount } from '../notify/resolve.js';
import type { Step } from '../step.js';

const CHANNEL_SETTING: Record<string, string> = { whatsapp: 'channels.whatsapp.allowFrom', telegram: 'channels.telegram.allowFrom', msteams: 'channels.msteams.allowFrom' };

/**
 * Checks that MIND knows where to send the user's notices: `notifyTarget` in the answers, or else the first entry of
 * the channel's `allowFrom` in OpenClaw, which for WhatsApp in self-chat mode is the user's own number and for Teams their Entra object id. Nothing here
 * can be applied, because the address is the user's to give; a missing one is reported with how to set it.
 */
export const notifyTarget: Step = {
  id: 'notify-target',
  title: 'Where job notices are delivered',
  async check(ctx) {
    const target = ctx.answers.notifyTarget;
    const position = target === undefined ? 1 : allowlistPosition(target);
    if (notifyMode(ctx.answers) === 'none' || position === undefined) return { kind: 'satisfied' };
    for (const o of ctx.answers.orchestrators) {
      if (!(NOTIFY_CHANNELS as readonly string[]).includes(o.channel)) continue;
      if ((await ctx.openclaw.chatOwner(o.channel, noticeAccount(o) ?? 'default', position)) === undefined) {
        const setting = CHANNEL_SETTING[o.channel] ?? `channels.${o.channel}.allowFrom`;
        return {
          kind: 'blocked',
          reason: `MIND does not know where to send job notices for ${o.name}: ${setting} ${position === 1 ? 'is empty' : `has no entry ${position}`} in OpenClaw`,
          fix: `Add your own address to ${setting} in OpenClaw, or set "notifyTarget" in the setup answers, then run \`mind setup\` again. Or set "notify" to "none".`,
        };
      }
    }
    return { kind: 'satisfied' };
  },
  async apply() {
    throw new Error('the notice target is the user\'s to give; there is nothing for MIND to apply');
  },
};
