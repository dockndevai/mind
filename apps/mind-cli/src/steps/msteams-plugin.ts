import type { OrchestratorStep } from '../step.js';

export const MSTEAMS_PLUGIN = { id: 'msteams', spec: '@openclaw/msteams' } as const;

/**
 * Installs OpenClaw's Microsoft Teams plugin, which is published on npm rather than bundled. Uninstall leaves it: the
 * Teams app settings under `channels.msteams` are the user's, and OpenClaw rejects them once the plugin is gone.
 */
export const msteamsPlugin: OrchestratorStep = {
  id: 'msteams-plugin',
  needs: [],
  title: 'Microsoft Teams plugin in OpenClaw',
  async check(ctx) {
    return (await ctx.openclaw.plugin(MSTEAMS_PLUGIN.id)) === null ? { kind: 'needed', reason: 'the Teams plugin is not installed' } : { kind: 'satisfied' };
  },
  async apply(ctx) {
    ctx.progress?.(`      installing ${MSTEAMS_PLUGIN.spec}`);
    await ctx.openclaw.installPackage(MSTEAMS_PLUGIN.spec);
  },
  async undo() {},
};
