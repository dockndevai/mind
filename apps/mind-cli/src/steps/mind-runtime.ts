import { installRuntime, removeRuntime, runtimeDrift, type RuntimeFiles } from '../runtime.js';
import type { Step, StepContext } from '../step.js';

async function build(ctx: StepContext): Promise<{ files: RuntimeFiles } | { error: string }> {
  try {
    return { files: await ctx.buildRuntime() };
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
}

/**
 * Installs a self-contained copy of the `mind` CLI into MIND home and keeps it current. The extensions spawn it to run
 * jobs. A checkout under ~/Documents is out of reach of the launchd Gateway, a copy in MIND home is not.
 */
export const mindRuntime: Step = {
  id: 'mind-runtime',
  title: 'MIND runtime in MIND home',
  async check(ctx) {
    const built = await build(ctx);
    if ('error' in built) {
      return { kind: 'blocked', reason: `cannot build the runtime: ${built.error}`, fix: 'Run `pnpm build` in the MIND repository, then `mind setup` again.' };
    }
    const drift = await runtimeDrift(ctx.answers.mindHome, built.files);
    return drift.length === 0 ? { kind: 'satisfied' } : { kind: 'needed', reason: drift.includes('main.js') ? 'the runtime is missing or out of date' : `the runtime lacks ${drift.join(', ')}` };
  },
  async apply(ctx) {
    await installRuntime(ctx.answers.mindHome, await ctx.buildRuntime());
  },
  async undo(ctx) {
    await removeRuntime(ctx.answers.mindHome);
  },
};
