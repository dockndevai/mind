import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { extractOpenClawVersion } from '@openclaw-mind/contracts';
import { execCapture, type ExecResult } from '../exec.js';
import type { AgentInfo, AgentModel, Binding, ChannelStatus, ConfigOp, ExecPolicy, OpenClaw, PluginInfo, SessionInfo } from './port.js';

const agentsSchema = z.array(
  z.object({ id: z.string(), name: z.string().optional(), identityName: z.string().optional(), workspace: z.string() }),
);

const sessionsSchema = z.object({
  sessions: z.array(z.object({ key: z.string(), agentId: z.string(), status: z.string().optional(), updatedAt: z.number() })),
});

/** The sessions inside `openclaw sessions --json`, reduced to what MIND reads. */
export function parseSessions(json: unknown): SessionInfo[] {
  return sessionsSchema.parse(json).sessions.map((s) => ({ key: s.key, agentId: s.agentId, status: s.status, updatedAt: s.updatedAt }));
}

const scope = z.object({
  agentId: z.string(),
  security: z.object({ effective: z.string() }),
  ask: z.object({ effective: z.string() }),
  askFallback: z.object({ effective: z.string() }),
});
const approvalsSchema = z.object({
  file: z.object({ agents: z.record(z.string(), z.object({ allowlist: z.array(z.object({ pattern: z.string() })).default([]) })) }),
  effectivePolicy: z.object({ scopes: z.array(scope) }),
});

const allBindingsSchema = z.array(
  z.object({ agentId: z.string(), match: z.object({ channel: z.string(), accountId: z.string().optional() }) }),
);
const channelsSchema = z.object({ chat: z.record(z.string(), z.object({ accounts: z.array(z.string()).default([]) })).default({}) });
const channelStatusSchema = z.object({
  channels: z
    .record(
      z.string(),
      z.object({
        configured: z.boolean().optional(),
        linked: z.boolean().optional(),
        running: z.boolean().optional(),
        connected: z.boolean().optional(),
        healthState: z.string().optional(),
        lastError: z.unknown().optional(),
      }),
    )
    .default({}),
});
const bindingsSchema = z.array(z.object({ match: z.object({ channel: z.string(), accountId: z.string().optional() }) }));
const agentEntrySchema = z.object({
  model: z.string().optional(),
  models: z.record(z.string(), z.object({ agentRuntime: z.object({ id: z.string() }).optional() })).optional(),
});
const gatewaySchema = z.object({ rpc: z.object({ ok: z.boolean() }) });

/** `plugins inspect <id> --json`. Only the fields MIND reads. */
const inspectSchema = z.object({
  plugin: z.object({
    id: z.string(),
    packageVersion: z.string().optional(),
    version: z.string().optional(),
    enabled: z.boolean(),
    status: z.string(),
    error: z.string().optional(),
    contracts: z.object({ tools: z.array(z.string()).optional() }).optional(),
  }),
  tools: z.array(z.object({ names: z.array(z.string()) })).default([]),
  diagnostics: z.array(z.object({ level: z.string(), message: z.string() })).default([]),
});
const pluginConfigSchema = z.record(z.string(), z.unknown());


export class OpenClawError extends Error {}

/** `--json` output can follow log lines. Parse from the first line where valid JSON begins. */
export function parseJsonOutput(stdout: string): unknown {
  const lines = stdout.split('\n');
  for (let i = 0; i < lines.length; i++) {
    if (!/^[[{]/.test(lines[i] ?? '')) continue;
    try {
      return JSON.parse(lines.slice(i).join('\n'));
    } catch {
      // a log line that merely starts with a bracket
    }
  }
  throw new OpenClawError(`Expected JSON from openclaw, got: ${stdout.slice(0, 200)}`);
}

export class OpenClawCli implements OpenClaw {
  constructor(private readonly profile?: string | undefined) {}

  private exec(args: string[]): Promise<ExecResult> {
    return execCapture('openclaw', this.profile ? ['--profile', this.profile, ...args] : args);
  }

  private async run(args: string[], secrets: string[] = []): Promise<string> {
    const full = this.profile ? ['--profile', this.profile, ...args] : args;
    const r = await execCapture('openclaw', full);
    if (r.status !== 0) {
      const redact = (s: string) => secrets.reduce((acc, secret) => acc.split(secret).join('<redacted>'), s);
      // OpenClaw may print a warning on stderr and the reason it failed on stdout, so show the end of both.
      const detail = redact([r.stderr, r.stdout].map((s) => s.trim()).filter(Boolean).join('\n').split('\n').slice(-6).join('\n'));
      throw new OpenClawError(`openclaw ${redact(full.join(' '))} failed (${r.status}): ${detail}`);
    }
    return r.stdout;
  }

  async version(): Promise<string | null> {
    const r = await execCapture('openclaw', ['--version']);
    if (r.status === 'missing') return null;
    return extractOpenClawVersion(r.stdout);
  }

  async gatewayRunning(): Promise<boolean> {
    try {
      return gatewaySchema.parse(parseJsonOutput(await this.run(['gateway', 'status', '--json']))).rpc.ok;
    } catch {
      return false;
    }
  }

  async listAgents(): Promise<AgentInfo[]> {
    const list = agentsSchema.parse(parseJsonOutput(await this.run(['agents', 'list', '--json'])));
    return list.map((a) => ({ id: a.id, name: a.identityName ?? a.name, workspace: a.workspace }));
  }

  async listSessions(activeMinutes: number): Promise<SessionInfo[]> {
    return parseSessions(parseJsonOutput(await this.run(['sessions', '--all-agents', '--active', String(activeMinutes), '--limit', 'all', '--json'])));
  }

  async addAgent(id: string, workspace: string): Promise<void> {
    await this.run(['agents', 'add', id, '--workspace', workspace, '--non-interactive', '--json']);
  }

  async setAgentName(id: string, name: string): Promise<void> {
    await this.run(['agents', 'set-identity', '--agent', id, '--name', name, '--json']);
  }

  async deleteAgent(id: string): Promise<void> {
    await this.run(['agents', 'delete', id, '--force', '--json']);
  }

  async agentModel(id: string): Promise<AgentModel | null> {
    if (!(await this.listAgents()).some((a) => a.id === id)) return null;
    let entry: z.infer<typeof agentEntrySchema>;
    try {
      entry = agentEntrySchema.parse(parseJsonOutput(await this.run(['config', 'get', `agents.entries.${id}`])));
    } catch {
      return { model: undefined, runtime: undefined };
    }
    return { model: entry.model, runtime: entry.model ? entry.models?.[entry.model]?.agentRuntime?.id : undefined };
  }

  /** Scoped under agents.entries.<id>. `models auth login --method cli` would change every agent, so it is not used. */
  async routeAgentThroughClaudeCode(id: string, model: string): Promise<void> {
    await this.run(['config', 'set', `agents.entries.${id}.model`, model]);
    await this.run(['config', 'set', `agents.entries.${id}.models["${model}"].agentRuntime.id`, 'claude-cli']);
  }

  async clearAgentModel(id: string, model: string): Promise<void> {
    await this.run(['config', 'unset', `agents.entries.${id}.models["${model}"]`]);
    await this.run(['config', 'unset', `agents.entries.${id}.model`]);
  }

  private async approvals() {
    return approvalsSchema.parse(parseJsonOutput(await this.run(['approvals', 'get', '--json'])));
  }

  async execPolicy(agentId: string): Promise<ExecPolicy | null> {
    const s = (await this.approvals()).effectivePolicy.scopes.find((x) => x.agentId === agentId);
    return s ? { security: s.security.effective, ask: s.ask.effective, askFallback: s.askFallback.effective } : null;
  }

  async setAgentExec(agentId: string, policy: { security: 'allowlist'; ask: 'on-miss' }): Promise<void> {
    const base = `agents.entries.${agentId}.tools.exec`;
    await this.run(['config', 'set', `${base}.security`, policy.security]);
    await this.run(['config', 'set', `${base}.ask`, policy.ask]);
  }

  async clearAgentExec(agentId: string): Promise<void> {
    await this.run(['config', 'unset', `agents.entries.${agentId}.tools.exec`]);
  }

  async allowlist(agentId: string): Promise<string[]> {
    return ((await this.approvals()).file.agents[agentId]?.allowlist ?? []).map((e) => e.pattern);
  }

  async allowCommand(agentId: string, pattern: string): Promise<void> {
    await this.run(['approvals', 'allowlist', 'add', '--agent', agentId, pattern, '--json']);
  }

  async disallowCommand(agentId: string, pattern: string): Promise<void> {
    await this.run(['approvals', 'allowlist', 'remove', '--agent', agentId, pattern, '--json']);
  }

  async bindings(agentId: string): Promise<Binding[]> {
    const list = bindingsSchema.parse(parseJsonOutput(await this.run(['agents', 'bindings', '--agent', agentId, '--json'])));
    return list.map((b) => ({ channel: b.match.channel, accountId: b.match.accountId }));
  }

  async allBindings(): Promise<Array<Binding & { agentId: string }>> {
    const list = allBindingsSchema.parse(parseJsonOutput(await this.run(['agents', 'bindings', '--json'])));
    return list.map((b) => ({ agentId: b.agentId, channel: b.match.channel, accountId: b.match.accountId }));
  }

  async channelStatus(channel: string): Promise<ChannelStatus | null> {
    const c = channelStatusSchema.parse(parseJsonOutput(await this.run(['channels', 'status', '--json']))).channels[channel];
    if (c === undefined) return null;
    const err = c.lastError;
    const lastError = typeof err === 'string' ? err : typeof err === 'object' && err !== null && 'message' in err && typeof err.message === 'string' ? err.message : undefined;
    return { configured: c.configured ?? false, linked: c.linked ?? false, running: c.running ?? false, connected: c.connected ?? false, health: c.healthState, lastError };
  }

  async chatAccounts(channel: string): Promise<string[]> {
    const parsed = channelsSchema.parse(parseJsonOutput(await this.run(['channels', 'list', '--json'])));
    return parsed.chat[channel]?.accounts ?? [];
  }

  async chatOwner(channel: string, accountId: string, position = 1): Promise<string | undefined> {
    for (const path of [`channels.${channel}.accounts.${accountId}.allowFrom`, `channels.${channel}.allowFrom`]) {
      try {
        const entries = z.array(z.union([z.string(), z.number()])).parse(parseJsonOutput(await this.run(['config', 'get', path])));
        const people = entries.map((e) => String(e).trim()).filter((e) => e !== '' && e !== '*');
        if (people.length > 0) return people[position - 1];
      } catch {
        // unset at this level: try the next
      }
    }
    return undefined;
  }

  async mcpServers(): Promise<Record<string, Record<string, unknown>>> {
    try {
      const out = parseJsonOutput(await this.run(['config', 'get', 'mcp.servers']));
      return z.record(z.string(), z.record(z.string(), z.unknown())).parse(out);
    } catch {
      return {};
    }
  }

  async toolDeny(agentId: string): Promise<string[]> {
    try {
      return z.array(z.string()).parse(parseJsonOutput(await this.run(['config', 'get', `agents.entries.${agentId}.tools.deny`])));
    } catch {
      return [];
    }
  }

  async toolAllow(agentId: string): Promise<{ allow: string[] | undefined; alsoAllow: string[] | undefined }> {
    try {
      const tools = z
        .object({ allow: z.array(z.string()).optional(), alsoAllow: z.array(z.string()).optional() })
        .passthrough()
        .parse(parseJsonOutput(await this.run(['config', 'get', `agents.entries.${agentId}.tools`])));
      return { allow: tools.allow, alsoAllow: tools.alsoAllow };
    } catch {
      return { allow: undefined, alsoAllow: undefined };
    }
  }

  async getConfig(path: string): Promise<unknown> {
    let out: string;
    try {
      out = await this.run(['config', 'get', path, '--json']);
    } catch {
      return undefined;
    }
    try {
      return JSON.parse(out) as unknown;
    } catch {
      return parseJsonOutput(out);
    }
  }

  async setConfig(ops: ConfigOp[]): Promise<void> {
    if (ops.length === 0) return;
    const file = join(tmpdir(), `mind-config-${randomUUID()}.json`);
    await writeFile(file, JSON.stringify(ops), { mode: 0o600 });
    try {
      await this.run(['config', 'set', '--batch-file', file]);
    } finally {
      await rm(file, { force: true });
    }
  }

  async unsetConfig(path: string): Promise<void> {
    await this.run(['config', 'unset', path]);
  }

  async addTelegramAccount(input: { accountId: string; agentId: string; token: string }): Promise<void> {
    await this.run(
      ['channels', 'add', '--channel', 'telegram', '--account', input.accountId, '--token', input.token, '--agent', input.agentId],
      [input.token],
    );
  }

  async removeTelegramAccount(accountId: string): Promise<void> {
    await this.run(['channels', 'remove', '--channel', 'telegram', '--account', accountId, '--delete']);
  }

  async bind(agentId: string, channel: string, accountId: string): Promise<void> {
    await this.run(['agents', 'bind', '--agent', agentId, '--bind', `${channel}:${accountId}`, '--json']);
  }

  async unbind(agentId: string, channel: string, accountId: string): Promise<void> {
    await this.run(['agents', 'unbind', '--agent', agentId, '--bind', `${channel}:${accountId}`, '--json']);
  }

  /** Runs `plugins inspect <id> --runtime --json`. null when OpenClaw reports the plugin as not found. */
  private async inspect(id: string): Promise<z.infer<typeof inspectSchema> | null> {
    const r = await this.exec(['plugins', 'inspect', id, '--runtime', '--json']);
    if (r.status !== 0) {
      if (/Plugin not found/.test(r.stdout + r.stderr)) return null;
      throw new OpenClawError(`openclaw plugins inspect ${id} failed (${r.status}): ${(r.stderr || r.stdout).trim().split('\n').slice(-4).join('\n')}`);
    }
    return inspectSchema.parse(parseJsonOutput(r.stdout));
  }

  /** `inspect --runtime` loads the plugin in this process, so one call gives both its install state and how it loads. */
  async plugin(id: string): Promise<PluginInfo | null> {
    const found = await this.inspect(id);
    if (!found) return null;
    let config: PluginInfo['config'];
    try {
      config = pluginConfigSchema.parse(parseJsonOutput(await this.run(['config', 'get', `plugins.entries.${id}.config`])));
    } catch {
      config = undefined;
    }
    const { plugin } = found;
    const errors = found.diagnostics.filter((d) => d.level === 'error').map((d) => d.message);
    if (errors.length === 0 && plugin.error) errors.push(plugin.error);
    return {
      id: plugin.id,
      version: plugin.packageVersion ?? plugin.version,
      enabled: plugin.enabled,
      config,
      health: {
        loaded: plugin.status === 'loaded',
        declaredTools: plugin.contracts?.tools ?? [],
        registeredTools: found.tools.flatMap((t) => t.names),
        errors,
      },
    };
  }

  /**
   * `plugins pack` writes a clean archive of the built plugin: compiled code and manifest, dependencies bundled in.
   * Installing from a path would copy the whole directory, including pnpm's node_modules.
   */
  async installPlugin(dir: string): Promise<void> {
    if (!(await stat(join(dir, 'dist', 'index.js')).then(() => true, () => false))) {
      throw new OpenClawError(`${dir} is not built. Run \`pnpm build\` in the MIND repository, then \`mind setup\` again.`);
    }
    const work = await mkdtemp(join(tmpdir(), 'mind-plugin-'));
    try {
      const archive = join(work, 'plugin.tgz');
      await this.run(['plugins', 'pack', '--root', dir, '--out', archive]);
      await this.run(['plugins', 'install', `npm-pack:${archive}`, '--force', '--accept-capabilities']);
    } finally {
      await rm(work, { recursive: true, force: true });
    }
  }

  async installPackage(spec: string): Promise<void> {
    await this.run(['plugins', 'install', spec, '--accept-capabilities']);
  }

  async setPluginConfig(id: string, config: Record<string, unknown>): Promise<void> {
    await this.setConfig([{ path: `plugins.entries.${id}.config`, value: config }]);
  }

  async enablePlugin(id: string): Promise<void> {
    await this.run(['plugins', 'enable', id, '--accept-capabilities']);
  }

  async uninstallPlugin(id: string): Promise<void> {
    await this.run(['plugins', 'uninstall', id, '--force']);
  }
}
