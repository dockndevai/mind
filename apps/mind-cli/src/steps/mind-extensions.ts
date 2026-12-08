import { isDeepStrictEqual } from 'node:util';
import { expectedVersion, type MindExtension } from '../extensions.js';
import { declaredTools } from './persona-tools.js';
import type { PluginInfo } from '../openclaw/port.js';
import type { Step, StepContext } from '../step.js';

const RECORD = 'mind-extensions';

/** Names of the extensions MIND installed, so a plugin the user installed under another source is never replaced or removed. */
function ours(ctx: StepContext): Set<string> {
  const r = ctx.restore[RECORD];
  return new Set(r ? (JSON.parse(r) as string[]) : []);
}

/** What is wrong with one extension's install. Empty when it is installed, enabled and configured for this MIND home. */
function problems(ext: MindExtension, ctx: StepContext, want: string, have: PluginInfo | null): string[] {
  if (!have) return [`${ext.name} is not installed`];
  return [
    ...(have.version === want ? [] : [`${ext.name} is ${have.version ?? 'of unknown version'}, expected ${want}`]),
    ...(have.enabled ? [] : [`${ext.name} is disabled`]),
    ...(isDeepStrictEqual(have.config, ext.configFor(ctx.answers)) ? [] : [`${ext.name} is not configured for ${ctx.answers.mindHome}`]),
  ];
}

/**
 * What loading the plugin showed that is wrong. Empty when it loaded cleanly, registered every tool it declares,
 * and declares the same tools as the repository's copy (a changed extension whose version was not bumped).
 */
async function loadProblems(ext: MindExtension, { health }: PluginInfo): Promise<string[]> {
  const inRepo = await declaredTools([ext]);
  const stale = inRepo.filter((t) => !health.declaredTools.includes(t));
  return [
    ...(stale.length > 0 ? [`${ext.name} in OpenClaw is older than the repository's copy (missing ${stale.join(', ')})`] : []),
    ...(health.loaded ? [] : [`${ext.name} did not load`]),
    ...health.errors.map((e) => `${ext.name}: ${e}`),
    ...health.declaredTools.filter((t) => !health.registeredTools.includes(t)).map((t) => `${ext.name} did not register its tool ${t}`),
  ];
}

/** Installs, enables and configures every MIND extension in the registry (`extensions.ts`). */
export const mindExtensions: Step = {
  id: 'mind-extensions',
  needs: ['openclaw-agent'],
  title: 'MIND extensions in OpenClaw',
  async check(ctx) {
    const mine = ours(ctx);
    const found: string[] = [];
    const failing: string[] = [];
    for (const ext of ctx.extensions) {
      const have = await ctx.openclaw.plugin(ext.name);
      const wrong = problems(ext, ctx, await expectedVersion(ext), have);
      if (wrong.length > 0 && have && !mine.has(ext.name)) {
        return {
          kind: 'blocked',
          reason: `OpenClaw already has a plugin "${ext.name}" that MIND did not install (${wrong.join('; ')})`,
          fix: `Remove it with \`openclaw plugins uninstall ${ext.name}\`, then run \`mind setup\` again.`,
        };
      }
      const issues = wrong.length > 0 || !have ? wrong : await loadProblems(ext, have);
      if (issues.length > 0) failing.push(ext.name);
      found.push(...issues);
    }
    return found.length === 0
      ? { kind: 'satisfied' }
      : {
          kind: 'needed',
          reason: found.join('; '),
          fix: `run \`mind setup\` to reinstall it. If it still fails, run \`pnpm build\` in the MIND repository, then \`openclaw plugins inspect ${failing[0]} --runtime\` to see the error.`,
        };
  },
  async apply(ctx) {
    for (const ext of ctx.extensions) {
      const want = await expectedVersion(ext);
      let have = await ctx.openclaw.plugin(ext.name);
      const loadsBadly = have !== null && problems(ext, ctx, want, have).length === 0 && (await loadProblems(ext, have)).length > 0;
      if (have?.version !== want || loadsBadly) {
        ctx.progress?.(`      installing ${ext.name}`);
        await ctx.openclaw.installPlugin(ext.path);
        ctx.restore[RECORD] = JSON.stringify([...ours(ctx).add(ext.name)].sort());
        have = await ctx.openclaw.plugin(ext.name);
      }
      const config = ext.configFor(ctx.answers);
      if (!isDeepStrictEqual(have?.config, config)) await ctx.openclaw.setPluginConfig(ext.name, config);
      if (!have?.enabled) await ctx.openclaw.enablePlugin(ext.name);
    }
  },
  async undo(ctx) {
    for (const name of ours(ctx)) {
      if (await ctx.openclaw.plugin(name)) await ctx.openclaw.uninstallPlugin(name);
    }
    ctx.restore[RECORD] = '';
  },
};
