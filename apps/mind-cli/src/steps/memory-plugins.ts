import type { SetupAnswers } from '@openclaw-mind/contracts';
import type { Step } from '../step.js';
import { HELPER_MODEL } from './orchestrator-delegation.js';
import { applySettings, type Setting, undoSettings, unmet } from './settings.js';

const RECORD = 'memory-plugins';
/** Which of these plugins MIND turned on, so undo turns off only those. */
const ENABLED_RECORD = 'memory-plugins-enabled';

/** OpenClaw's bundled memory plugins MIND turns on. Both ship with OpenClaw, so a missing one means an older install. */
const PLUGINS = ['active-memory', 'memory-wiki'] as const;

/**
 * - Active memory: before an orchestrator replies to a private message that reaches back in time, a recall helper on
 *   the helper model searches its memory and past private conversations. `escalate` runs it only when the cheap recall
 *   lane found nothing strong. 45 seconds because a Claude Code login starts slower than an API key.
 * - Memory wiki: compiles what the agents remember (MEMORY.md, daily notes, dream reports) into a vault Obsidian can
 *   open, read-only for the user's other notes. It does not use the Obsidian CLI, so Obsidian need not be installed.
 */
export function memorySettings(answers: SetupAnswers): Setting[] {
  return [
    {
      path: 'plugins.entries.active-memory.config',
      value: {
        agents: answers.orchestrators.map((o) => o.id),
        mode: 'escalate',
        queryMode: 'recent',
        promptStyle: 'balanced',
        model: HELPER_MODEL,
        timeoutMs: 45000,
        maxSummaryChars: 220,
      },
    },
    {
      path: 'plugins.entries.memory-wiki.config',
      value: {
        vaultMode: 'bridge',
        vault: { renderMode: 'obsidian' },
        obsidian: { enabled: true, useOfficialCli: false, vaultName: 'MIND memory', openAfterWrites: false },
        bridge: { enabled: true, readMemoryArtifacts: true, indexDreamReports: true, indexDailyNotes: true, indexMemoryRoot: true, followMemoryEvents: true },
      },
    },
  ];
}

/**
 * On means enabled in OpenClaw's config. `plugins inspect` also reports a bundled plugin as enabled when another plugin
 * pulls it in, but `plugins doctor` then warns that its config is present while it is disabled.
 */
const isOn = async (ctx: Parameters<Step['check']>[0], id: string): Promise<boolean> =>
  (await ctx.openclaw.plugin(id))?.enabled === true && (await ctx.openclaw.getConfig(`plugins.entries.${id}.enabled`)) === true;

export const memoryPlugins: Step = {
  id: 'memory-plugins',
  needs: ['orchestrator-delegation'],
  title: 'Active memory and the memory wiki',
  async check(ctx) {
    const off: string[] = [];
    for (const id of PLUGINS) {
      const p = await ctx.openclaw.plugin(id);
      if (!p) return { kind: 'blocked', reason: `OpenClaw has no ${id} plugin`, fix: 'Upgrade OpenClaw, then run `mind setup` again.' };
      if (!(await isOn(ctx, id))) off.push(id);
    }
    const missing = (await unmet(ctx.openclaw, memorySettings(ctx.answers))).map((s) => s.path);
    const todo = [...off.map((id) => `${id} is off`), ...missing.map((p) => `${p} is not set`)];
    return todo.length === 0 ? { kind: 'satisfied' } : { kind: 'needed', reason: todo.join(', ') };
  },
  async apply(ctx) {
    await applySettings(ctx.openclaw, memorySettings(ctx.answers), ctx.restore, RECORD);
    const enabled = new Set<string>(ctx.restore[ENABLED_RECORD] ? (JSON.parse(ctx.restore[ENABLED_RECORD]) as string[]) : []);
    for (const id of PLUGINS) {
      if (await isOn(ctx, id)) continue;
      await ctx.openclaw.enablePlugin(id);
      enabled.add(id);
    }
    ctx.restore[ENABLED_RECORD] = JSON.stringify([...enabled].sort());
  },
  async undo(ctx) {
    const enabled = ctx.restore[ENABLED_RECORD] ? (JSON.parse(ctx.restore[ENABLED_RECORD]) as string[]) : [];
    for (const id of enabled) await ctx.openclaw.setConfig([{ path: `plugins.entries.${id}.enabled`, value: false }]);
    ctx.restore[ENABLED_RECORD] = '';
    await undoSettings(ctx.openclaw, ctx.restore, RECORD);
  },
};
