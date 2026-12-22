import { answersOf, NOTIFY_CHANNELS, type UserEvent } from '@openclaw-mind/contracts';
import { defaultRunners, openHarness, readHarnessConfig } from '@openclaw-mind/harness';
import { liveSnapshot, runMachineScan } from '@openclaw-mind/inventory';
import { createDispatcher, formatForUser, type Delivery } from '@openclaw-mind/notify';
import { applyFix, buildReport, opsTick, readHealth, runChecks, SAFE_FIXES, SAFE_FIX_IDS, type HealthFile, type OpsContext, type OpsProbes, type PluginState } from '@openclaw-mind/ops';
import { readConfig } from '../config-io.js';
import type { Deps } from '../deps.js';
import type { MindExtension } from '../extensions.js';
import { resolveNotifier, type NotifyDeps } from '../notify/resolve.js';
import { pidAlive } from '@openclaw-mind/harness';
import { rolesDir } from '../paths.js';

type Print = (line: string) => void;

const PLUGIN_PARALLELISM = 3;

export interface OpsOptions {
  home: string;
  action: string | undefined;
  args: string[];
  json?: boolean;
  /** `report`: send the report to the user as well as printing it. */
  send?: boolean;
  profile?: string | undefined;
  now?: () => Date;
}

const USAGE = `Usage:
  mind ops check [--json] [--home <dir>]   run every health check, print each, and exit 1 when one fails
  mind ops report [--send] [--home <dir>]   print the system report now; --send also tells you
  mind ops fix <fix-id> [--json]   apply one safe fix. Fixes: ${SAFE_FIX_IDS.join(', ')}
The watcher runs the checks every ops.checkEveryMinutes, applies the fixes ops.autoFix lists, and sends the report at ops.reportHour (harness.json).`;

/** The deps the steward needs: OpenClaw, and the extensions setup installs. Tests give fakes. */
export type OpsDeps = Pick<Deps, 'makeOpenClaw' | 'extensions' | 'env'>;

/**
 * What the checks ask the outside world, from this machine: the OpenClaw CLI for the Gateway, the channel and the
 * plugins, the live machine numbers, the harness's prune and the machine scan. Each is read-only except the two fixes
 * (`prune`, `rescan`), which the safe-fix registry alone calls.
 */
export async function makeOpsProbes(home: string, deps: OpsDeps, profileOverride?: string): Promise<OpsProbes> {
  const read = await readConfig(home);
  const answers = read.kind === 'ok' ? answersOf(read.config) : undefined;
  const openclaw = deps.makeOpenClaw(profileOverride ?? answers?.profile);
  const chat = answers?.orchestrators.find((o) => (NOTIFY_CHANNELS as readonly string[]).includes(o.channel));
  return {
    gatewayRunning: () => openclaw.gatewayRunning(),
    async channel() {
      if (chat === undefined) return null;
      const c = await openclaw.channelStatus(chat.channel);
      return { channel: chat.channel, configured: c?.configured ?? false, linked: c?.linked ?? false, running: c?.running ?? false, connected: c?.connected ?? false, health: c?.health, lastError: c?.lastError };
    },
    async plugins() {
      // Loading a plugin to inspect it takes seconds, so a few at a time: all nine at once would be a spike.
      const out: PluginState[] = new Array<PluginState>(deps.extensions.length);
      let next = 0;
      const worker = async (): Promise<void> => {
        for (let i = next++; i < deps.extensions.length; i = next++) {
          const ext = deps.extensions[i] as MindExtension;
          const info = await openclaw.plugin(ext.name);
          out[i] = {
            id: ext.name,
            installed: info !== null,
            enabled: info?.enabled ?? false,
            loaded: info?.health.loaded ?? false,
            declaredTools: info?.health.declaredTools ?? [],
            registeredTools: info?.health.registeredTools ?? [],
            errors: info?.health.errors ?? [],
          };
        }
      };
      await Promise.all(Array.from({ length: PLUGIN_PARALLELISM }, worker));
      return out;
    },
    live: () => liveSnapshot({ sections: ['disks', 'memory', 'battery'] }),
    prune: (o) => openHarness({ home, runners: defaultRunners(), rolesDir }).prune(o),
    rescan: () => runMachineScan({ home }),
  };
}

export async function makeOpsContext(home: string, deps: OpsDeps, opts: { now?: Date; profile?: string | undefined; probes?: OpsProbes; isAlive?: (pid: number) => boolean } = {}): Promise<OpsContext> {
  return {
    home,
    now: opts.now ?? new Date(),
    config: await readHarnessConfig(home),
    probes: opts.probes ?? (await makeOpsProbes(home, deps, opts.profile)),
    isAlive: opts.isAlive ?? pidAlive,
  };
}

/** What the watcher calls after each sweep. */
export async function runOpsTick(home: string, deps: OpsDeps, now: Date, send: ((event: UserEvent) => Promise<Delivery>) | undefined): Promise<void> {
  await opsTick(await makeOpsContext(home, deps, { now }), send);
}

const MARK = { ok: 'ok   ', warn: 'warn ', fail: 'FAIL ' } as const;

/** One check as lines a person reads: its status and what it found, then how to fix it or where to see more. */
export function checkLines(c: HealthFile['checks'][number]): string[] {
  const how = c.fixId !== undefined ? `Fix: mind ops fix ${c.fixId}` : c.command !== undefined ? `Fix: ${c.command}` : c.look !== undefined ? `See: ${c.look}` : undefined;
  return [`${MARK[c.status]} ${c.title}: ${c.detail}`, ...(c.status === 'ok' || how === undefined ? [] : [`      ${how}`])];
}

/** `mind ops check|report|fix`. `ctx` is replaced in tests. */
export async function runOps(opts: OpsOptions, deps: OpsDeps, print: Print, ctx?: OpsContext): Promise<number> {
  const now = opts.now?.() ?? new Date();
  const context = async (): Promise<OpsContext> => ctx ?? makeOpsContext(opts.home, deps, { now, profile: opts.profile });
  switch (opts.action) {
    case 'check': {
      const health = await runChecks(await context(), { force: true, autoFix: false });
      if (opts.json === true) print(JSON.stringify(health, null, 2));
      else for (const c of health.checks) for (const line of checkLines(c)) print(line);
      return health.checks.some((c) => c.status === 'fail') ? 1 : 0;
    }
    case 'report': {
      const event = await buildReport(opts.home, now, await readHealth(opts.home));
      print(formatForUser(event));
      if (opts.send !== true) return 0;
      const notifier = await resolveNotifier(opts.home, deps as NotifyDeps);
      if (notifier === undefined) {
        print('Not sent: MIND is not set up to message you.');
        return 1;
      }
      const r = await createDispatcher({ home: opts.home, notifier, now: () => now }).notify(event);
      print(r.delivery === 'sent' ? 'Sent.' : r.delivery === 'duplicate' ? 'Not sent again: this report already went out today.' : `Not sent (${r.delivery})${r.error === undefined ? '' : `: ${r.error}`}.`);
      return r.delivery === 'failed' ? 1 : 0;
    }
    case 'fix': {
      const [id] = opts.args;
      if (id === undefined || !SAFE_FIX_IDS.includes(id)) {
        print(id === undefined ? 'Say which fix to apply.' : `"${id}" is not a safe fix.`);
        for (const f of SAFE_FIXES) print(`  ${f.id}: ${f.description}`);
        return 2;
      }
      const r = await applyFix(await context(), id, 'user');
      print(opts.json === true ? JSON.stringify(r) : r.detail);
      return r.ok ? 0 : 1;
    }
    default:
      print(USAGE);
      return opts.action === undefined ? 0 : 2;
  }
}
