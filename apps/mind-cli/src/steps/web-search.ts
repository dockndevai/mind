import type { Step } from '../step.js';
import { applySettings, type Setting, undoSettings, unmet } from './settings.js';

const RECORD = 'web-search';
/** Set when MIND installed the plugin, so uninstall removes only a plugin it added. */
const INSTALLED_RECORD = 'web-search-installed';

export const PARALLEL_PLUGIN = { id: 'parallel', spec: '@openclaw/parallel-plugin' } as const;

/**
 * Parallel's free search needs no key, so it has no quota to run out. A keyed provider such as Gemini fails with
 * HTTP 429 once its free tier is spent, and OpenClaw does not fall back from a provider that is set explicitly.
 */
const SETTINGS: Setting[] = [{ path: 'tools.web.search', value: { enabled: true, provider: 'parallel-free' } }];

export const webSearch: Step = {
  id: 'web-search',
  needs: ['orchestrator-delegation'],
  title: 'Free web search for the orchestrators',
  async check(ctx) {
    const todo: string[] = [];
    if ((await ctx.openclaw.plugin(PARALLEL_PLUGIN.id)) === null) todo.push('the Parallel search plugin is not installed');
    if ((await unmet(ctx.openclaw, SETTINGS)).length > 0) todo.push('web search does not use parallel-free');
    return todo.length === 0 ? { kind: 'satisfied' } : { kind: 'needed', reason: todo.join(', ') };
  },
  async apply(ctx) {
    if ((await ctx.openclaw.plugin(PARALLEL_PLUGIN.id)) === null) {
      ctx.progress?.(`      installing ${PARALLEL_PLUGIN.spec}`);
      await ctx.openclaw.installPackage(PARALLEL_PLUGIN.spec);
      ctx.restore[INSTALLED_RECORD] = 'true';
    }
    await applySettings(ctx.openclaw, SETTINGS, ctx.restore, RECORD);
  },
  /** Puts back the provider the user had, then removes the plugin if MIND installed it. */
  async undo(ctx) {
    await undoSettings(ctx.openclaw, ctx.restore, RECORD);
    if (ctx.restore[INSTALLED_RECORD] === 'true') await ctx.openclaw.uninstallPlugin(PARALLEL_PLUGIN.id);
    ctx.restore[INSTALLED_RECORD] = '';
  },
};
